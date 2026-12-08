import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import Editor, { type OnMount } from "@monaco-editor/react";
import {
  getAuth,
  onAuthStateChanged,
  signOut,
  type User,
} from "firebase/auth";
import { initializeApp } from "firebase/app";
import config from "../config.json";
import {
  type IdeFile,
  type RecentProject,
  getDesktop,
  tryDesktop,
  loadRecents,
  pushRecent,
  langFromName,
  LANG_LABEL,
  type TextMatch,
} from "./bridge";
import { CommandPalette, type PaletteCommand, type PalettePick } from "./CommandPalette";
import {
  IconFolder, IconGlobe, IconMonitor, IconGithub, IconPlay, IconSave,
  IconPlus, IconTerminal, IconSend, IconX,
} from "./icons";
import { FileTree } from "./ExplorerTree";
import { TerminalPane } from "./TerminalPane";
import { LoginModal } from "./LoginModal";
import { defineTataiTheme } from "./editorTheme";
import { registerInlineCompletions, type CompletionSettings } from "./inlineComplete";
import { DiffReview, type PendingEdit } from "./DiffReview";
import { AccountPanel, FREE_LIMIT as ACCOUNT_FREE_LIMIT, type UserProfile as AccountUserProfile } from "./AccountPanel";
import {
  createThread,
  deleteThread,
  listThreads,
  loadOrCreateActive,
  saveThreadMessages,
  setActiveThreadId,
  type AgentThread,
} from "./chatHistory";
import { analyzeWorkspace, ChatMarkdown, type ChatActions } from "./chatFormat";

type MonacoEditor = Parameters<OnMount>[0];
type MonacoApi = Parameters<OnMount>[1];
type ChatContext = { id: string; label: string; path: string; startLine: number; endLine: number; code: string };
type GitInfo = { isRepo: boolean; branch?: string; ahead?: number; behind?: number; changed?: number };

const firebaseApp = initializeApp({
  apiKey: config.apiKey,
  authDomain: config.authDomain,
  projectId: config.projectId,
  storageBucket: config.storageBucket,
  messagingSenderId: config.messagingSenderId,
  appId: config.appId,
});
const auth = getAuth(firebaseApp);

/** Plain-language text for the error codes the agent and server return. */
function agentErrorText(code?: string): string {
  switch (code) {
    case "login_required":
    case "auth_failed":
    case "unauthorized":
      return "Your sign-in could not be confirmed. Sign in again to use tatAI Brain.";
    case "service_unavailable":
      return "The tatAI server is having trouble right now. Try again in a moment.";
    case "model_error":
    case "empty_model_response":
      return "The model did not answer. Try again.";
    case "rate_limited":
      return "Too many requests. Wait a minute, then try again.";
    case "network_error":
      return "Could not reach the tatAI server. Check your internet connection.";
    case "max_steps_reached":
      return "Stopped after many steps without finishing. Send “continue” to keep going.";
    case "invalid_messages":
    case "payload_too_large":
      return "This conversation has grown too large. Start a new chat and describe what is left.";
    default:
      return code ? code.replace(/_/g, " ") : "";
  }
}

const MODELS = [
  { id: "gpt-4o-mini", label: "Flash", pro: false },
  { id: "gpt-4o", label: "Nova", pro: false },
  { id: "o4-mini", label: "Orion", pro: true },
];

const FREE_LOCAL_FALLBACK = [
  { id: "qwen2.5-coder:7b", label: "Qwen Coder 7B", size: "~4.7 GB", coding: true, recommended: true, installed: false },
  { id: "glm4:9b", label: "GLM-4 9B", size: "~5.5 GB", coding: true, installed: false },
  { id: "glm-4.7-flash", label: "GLM-4.7 Flash", size: "~19 GB", coding: true, installed: false },
  { id: "llama3.2:3b", label: "Llama 3.2 3B", size: "~2 GB", coding: false, installed: false },
  { id: "codellama:7b", label: "Code Llama 7B", size: "~3.8 GB", coding: true, installed: false },
  { id: "deepseek-coder-v2:16b", label: "DeepSeek Coder V2", size: "~8.9 GB", coding: true, installed: false },
  { id: "mistral:7b", label: "Mistral 7B", size: "~4.1 GB", coding: false, installed: false },
  { id: "phi3:mini", label: "Phi-3 Mini", size: "~2.3 GB", coding: false, installed: false },
  { id: "gemma2:9b", label: "Gemma 2 9B", size: "~5.4 GB", coding: false, installed: false },
  { id: "qwen2.5:7b", label: "Qwen 2.5 7B", size: "~4.7 GB", coding: false, installed: false },
];

const FREE_LIMIT = ACCOUNT_FREE_LIMIT;

type ChatImage = { dataUrl: string; mimeType: string; name?: string };
type ChatKind = "normal" | "notice" | "limit" | "error";
type ChatMsg = {
  role: "user" | "assistant";
  content: string;
  images?: ChatImage[];
  kind?: ChatKind;
  context?: string[];
};
type ModalKind = null | "clone" | "ssh" | "login";
type AgentProvider = "openai" | "tatai-brain" | "ollama";
type LocalModelInfo = {
  id: string;
  label: string;
  size: string;
  coding?: boolean;
  recommended?: boolean;
  installed?: boolean;
};

function sanitizeUiLabel(raw: string) {
  return raw
    .replace(/composer[\s_-]*2(?:\.5)?(?:-fast)?/gi, "tatAI Brain")
    .replace(/\bcomposer\b/gi, "tatAI Brain")
    .replace(/tatAI Max/gi, "tatAI Brain")
    .replace(/\bcursor\b/gi, "tatAI");
}

function classifyAssistantMsg(content: string): ChatKind {
  const t = content.toLowerCase();
  if (t.includes("free limit") || t.includes("upgrade")) return "limit";
  if (t.startsWith("agent stopped") || t.startsWith("agent error") || t === "stopped.") return "error";
  return "normal";
}

function pushChatUnique(prev: ChatMsg[], next: ChatMsg): ChatMsg[] {
  const last = prev[prev.length - 1];
  if (
    last &&
    last.role === next.role &&
    last.content === next.content &&
    (last.kind || "normal") === (next.kind || "normal")
  ) {
    return prev;
  }
  return [...prev, next];
}

async function fileToChatImage(file: File): Promise<ChatImage | null> {
  if (!file.type.startsWith("image/")) return null;
  if (file.size > 8_000_000) return null;
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("read_failed"));
    reader.readAsDataURL(file);
  });
  return { dataUrl, mimeType: file.type || "image/png", name: file.name };
}
type UserProfile = AccountUserProfile;

function SearchHitText({ text, col, len }: { text: string; col: number; len: number }) {
  const start = Math.max(0, col - 1);
  const lead = Math.max(0, start - 24);
  const pre = text.slice(lead, start).replace(/^\s+/, "");
  return (
    <span className="search-hit-text">
      {lead > 0 && "…"}
      {pre}
      <mark>{text.slice(start, start + len)}</mark>
      {text.slice(start + len)}
    </span>
  );
}

const SHORTCUTS: [string, string][] = [
  ["Go to file", "⌘P"],
  ["Command palette", "⇧⌘P"],
  ["Search in files", "⇧⌘F"],
  ["Add selection to agent", "⌘L"],
  ["Ask the agent", "⌘I"],
  ["Toggle terminal", "⌘J"],
  ["Run file", "⌘R"],
];

export function App() {
  const [user, setUser] = useState<User | null>(null);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [workspaceOpen, setWorkspaceOpen] = useState(false);
  const [workspaceName, setWorkspaceName] = useState("");
  const [desktopRoot, setDesktopRoot] = useState<string | null>(null);
  const [files, setFiles] = useState<IdeFile[]>([]);
  const [activePath, setActivePath] = useState("");
  const [openTabs, setOpenTabs] = useState<string[]>([]);
  const [recents, setRecents] = useState<RecentProject[]>([]);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const [modal, setModal] = useState<ModalKind>(null);
  const [cloneUrl, setCloneUrl] = useState("");
  const [sshTarget, setSshTarget] = useState("");
  const [sshPort, setSshPort] = useState("22");
  const [chatOpen, setChatOpen] = useState(true);
  const [termOpen, setTermOpen] = useState(true);
  // Terminal tabs. Each tab is its own shell; `termId` is the session of the tab on screen.
  const [termTabs, setTermTabs] = useState<{ key: number; n: number; id: number | null; title?: string; adopted?: boolean }[]>([{ key: 0, n: 1, id: null }]);
  const [activeTermKey, setActiveTermKey] = useState(0);
  const termSeqRef = useRef(1);
  const activeTermKeyRef = useRef(0);
  activeTermKeyRef.current = activeTermKey;
  const termId = termTabs.find((t) => t.key === activeTermKey)?.id ?? null;
  /** Set the session of one tab (default: the tab on screen). With no tabs left, open one for it. */
  const setTermId = useCallback((id: number | null, key?: number) => {
    setTermTabs((tabs) => {
      const target = key ?? activeTermKeyRef.current;
      if (tabs.some((t) => t.key === target)) return tabs.map((t) => (t.key === target ? { ...t, id } : t));
      if (id == null) return tabs;
      const fresh = { key: termSeqRef.current, n: termSeqRef.current + 1, id };
      termSeqRef.current += 1;
      setActiveTermKey(fresh.key);
      return [...tabs, fresh];
    });
  }, []);
  const addTerminalTab = useCallback(() => {
    const key = termSeqRef.current;
    termSeqRef.current += 1;
    setTermTabs((tabs) => [...tabs, { key, n: key + 1, id: null }]);
    setActiveTermKey(key);
  }, []);
  /** Show a session that is already running (started by the agent) in a new tab. */
  const adoptTerminalSession = useCallback((id: number, title: string) => {
    const key = termSeqRef.current;
    termSeqRef.current += 1;
    setTermTabs((tabs) => [...tabs, { key, n: key + 1, id, title, adopted: true }]);
    setActiveTermKey(key);
    setTermOpen(true);
  }, []);
  const closeTerminalTab = useCallback((key: number) => {
    setTermTabs((tabs) => {
      const tab = tabs.find((t) => t.key === key);
      if (tab?.id != null) void getDesktop().termKill({ id: tab.id }).catch(() => {});
      const rest = tabs.filter((t) => t.key !== key);
      if (key === activeTermKeyRef.current) {
        const at = tabs.findIndex((t) => t.key === key);
        const next = rest[Math.min(at, rest.length - 1)];
        if (next) setActiveTermKey(next.key);
      }
      if (rest.length === 0) setTermOpen(false);
      return rest;
    });
  }, []);
  /** New project: end every shell and start over with one fresh tab. */
  const resetTerminals = useCallback(() => {
    setTermTabs((tabs) => {
      for (const t of tabs) if (t.id != null) void getDesktop().termKill({ id: t.id }).catch(() => {});
      const key = termSeqRef.current;
      termSeqRef.current += 1;
      setActiveTermKey(key);
      return [{ key, n: 1, id: null }];
    });
  }, []);
  const [sidebarTab, setSidebarTab] = useState<"files" | "search">("files");
  const [searchQ, setSearchQ] = useState("");
  const [model, setModel] = useState("gpt-4o");
  const [localModel, setLocalModel] = useState("qwen2.5-coder:7b");
  const [provider, setProvider] = useState<AgentProvider>("ollama");
  const [ollamaRunning, setOllamaRunning] = useState(false);
  const [localCatalog, setLocalCatalog] = useState<LocalModelInfo[]>(FREE_LOCAL_FALLBACK);
  const [ollamaPulling, setOllamaPulling] = useState<string | null>(null);
  const [ollamaPullStatus, setOllamaPullStatus] = useState("");
  const [chat, setChat] = useState<ChatMsg[]>([]);
  const [threadId, setThreadId] = useState<string | null>(null);
  const [threads, setThreads] = useState<AgentThread[]>([]);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [input, setInput] = useState("");
  const [chatImages, setChatImages] = useState<ChatImage[]>([]);
  const [dragOverChat, setDragOverChat] = useState(false);
  const [sending, setSending] = useState(false);
  const [agentRunning, setAgentRunning] = useState(false);
  const [agentSteps, setAgentSteps] = useState<{ label: string; phase: string }[]>([]);
  // A shell command the agent wants to run and is waiting for the user to allow.
  const [approval, setApproval] = useState<{ id: string; command: string } | null>(null);
  const [agentSummary, setAgentSummary] = useState("");
  const [pendingEdits, setPendingEdits] = useState<PendingEdit[]>([]);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [reviewPath, setReviewPath] = useState<string | null>(null);
  const [reviewBusy, setReviewBusy] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const [msgFeedback, setMsgFeedback] = useState<Record<number, "up" | "down">>({});
  const [copiedIdx, setCopiedIdx] = useState<number | null>(null);
  const [queue, setQueue] = useState<
    { id: string; text: string; task: string; labels: string[]; images: ChatImage[] }[]
  >([]);
  const [statusOpen, setStatusOpen] = useState({ term: true, queue: true, files: true });
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [paletteQuery, setPaletteQuery] = useState("");
  const [palettePicks, setPalettePicks] = useState<{ title: string; items: PalettePick[] } | null>(null);
  const navBackRef = useRef<{ path: string; line: number; column: number }[]>([]);
  const navFwdRef = useRef<{ path: string; line: number; column: number }[]>([]);
  const goToSymbolRef = useRef<(name: string, hint?: string) => void>(() => {});
  const findRefsRef = useRef<(name: string) => void>(() => {});
  const editorCmdRef = useRef<(id: string) => void>(() => {});
  const [savedContent, setSavedContent] = useState<Record<string, string>>({});
  const [cursor, setCursor] = useState({ line: 1, col: 1, selected: 0 });
  const [gitInfo, setGitInfo] = useState<GitInfo | null>(null);
  const [recentFiles, setRecentFiles] = useState<string[]>([]);
  const [chatContext, setChatContext] = useState<ChatContext[]>([]);
  const [includeActiveFile, setIncludeActiveFile] = useState(true);
  const [sidebarHidden, setSidebarHidden] = useState(false);
  const [searchMode, setSearchMode] = useState<"text" | "names">("text");
  const [searchCase, setSearchCase] = useState(false);
  const [searchResults, setSearchResults] = useState<{ matches: TextMatch[]; truncated: boolean; query: string } | null>(null);
  const [searching, setSearching] = useState(false);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const editorRef = useRef<MonacoEditor | null>(null);
  const monacoRef = useRef<MonacoApi | null>(null);
  const pendingRevealRef = useRef<{ path: string; line: number; column?: number } | null>(null);
  const pendingTermCmdRef = useRef<string | null>(null);
  const menuCmdRef = useRef<(id: string) => void>(() => {});
  const openFilePathRef = useRef<(p: string, line?: number) => Promise<void>>(async () => {});
  const insertRef = useRef<(code: string) => void>(() => {});
  const runCmdRef = useRef<(cmd: string) => void>(() => {});

  const openRef = useRef<() => Promise<void>>(async () => {});
  const saveRef = useRef<() => Promise<void>>(async () => {});
  const runRef = useRef<() => Promise<void>>(async () => {});
  const termRef = useRef<() => Promise<void>>(async () => {});
  const chatEnd = useRef<HTMLDivElement>(null);
  const agentBusyRef = useRef(false);
  // Inline autocomplete: on unless the user turned it off.
  const [autocomplete, setAutocomplete] = useState(() => localStorage.getItem("tatai.autocomplete") !== "off");
  const completionSettingsRef = useRef<CompletionSettings>({ enabled: false, backend: null, getToken: async () => undefined });
  const completionRegisteredRef = useRef(false);
  const refreshWorkspaceRef = useRef<(ws: { name?: string; files?: IdeFile[] }) => Promise<void>>(async () => {});
  const queueRef = useRef(queue);
  queueRef.current = queue;
  const chatRef = useRef(chat);
  chatRef.current = chat;

  const active = useMemo(
    () => files.find((f) => f.path === activePath) ?? files[0],
    [files, activePath]
  );

  const workspaceCard = useMemo(
    () => analyzeWorkspace(files, workspaceName),
    [files, workspaceName],
  );

  const filePaths = useMemo(() => files.map((f) => f.path), [files]);

  // Local models complete on this Mac when Free · Local is selected and Ollama is
  // running; otherwise a signed-in user gets cloud completions.
  const completionBackend: CompletionSettings["backend"] =
    provider === "ollama" && ollamaRunning ? "ollama" : user ? "cloud" : null;
  completionSettingsRef.current = {
    enabled: autocomplete,
    backend: completionBackend,
    model: completionBackend === "ollama" ? localModel : undefined,
    getToken: async () => {
      try { return await auth.currentUser?.getIdToken(); } catch { return undefined; }
    },
    onProblem: (reason) => setStatus(reason),
  };

  function toggleAutocomplete() {
    setAutocomplete((on) => {
      localStorage.setItem("tatai.autocomplete", on ? "off" : "on");
      setStatus(on ? "Autocomplete off" : "Autocomplete on: Tab accepts a suggestion, Esc dismisses it");
      return !on;
    });
  }

  // The file list from disk carries names only (content is loaded when a file is
  // opened). Swapping it in as-is used to blank every open tab and mark it
  // unsaved, so one Save would have emptied the real file. Instead: keep what is
  // loaded, then re-read from disk the open files that have no unsaved edits.
  refreshWorkspaceRef.current = async (ws) => {
    if (!ws.files) return;
    const before = new Map(files.map((f) => [f.path, f]));
    const onDisk = new Set(ws.files.map((f) => f.path));
    const loaded = Object.keys(savedContent).filter((p) => before.has(p) && onDisk.has(p));
    const keep = new Set(loaded);
    setFiles(ws.files.map((f) => (keep.has(f.path) ? { ...f, content: before.get(f.path)!.content } : f)));
    setStatus(`${ws.name || workspaceName} · ${ws.files.length} files (refreshed)`);

    const root = desktopRoot;
    if (!root) return;
    const clean = loaded.filter((p) => before.get(p)!.content === savedContent[p]);
    const fresh: Record<string, string> = {};
    await Promise.all(
      clean.map(async (p) => {
        try {
          const r = await getDesktop().readFile({ root, relativePath: p });
          if (r.ok && r.content != null && r.content !== savedContent[p]) fresh[p] = r.content;
        } catch { /* keep what we have */ }
      }),
    );
    if (Object.keys(fresh).length) {
      setFiles((prev) => prev.map((f) => (fresh[f.path] !== undefined ? { ...f, content: fresh[f.path] } : f)));
      setSavedContent((prev) => ({ ...prev, ...fresh }));
    }
  };

  const isDirty = useCallback(
    (path: string) => {
      const saved = savedContent[path];
      if (saved === undefined) return false;
      const f = files.find((x) => x.path === path);
      return !!f && f.content !== saved;
    },
    [files, savedContent],
  );
  const dirtyCount = useMemo(
    () => openTabs.filter((p) => isDirty(p)).length,
    [openTabs, isDirty],
  );

  const refreshGit = useCallback(async (root?: string | null) => {
    const r = root ?? desktopRoot;
    const desktop = tryDesktop();
    if (!r || !desktop?.gitInfo) return;
    try {
      const g = await desktop.gitInfo({ root: r });
      setGitInfo(g.ok ? { isRepo: !!g.isRepo, branch: g.branch, ahead: g.ahead, behind: g.behind, changed: g.changed } : null);
    } catch {
      setGitInfo(null);
    }
  }, [desktopRoot]);

  useEffect(() => {
    if (!desktopRoot) return;
    void refreshGit(desktopRoot);
    const id = window.setInterval(() => void refreshGit(desktopRoot), 8000);
    return () => window.clearInterval(id);
  }, [desktopRoot, refreshGit]);

  const handleEditorMount = useCallback<OnMount>((ed, monaco) => {
    editorRef.current = ed;
    monacoRef.current = monaco;
    const desktopApi = tryDesktop();
    if (desktopApi && !completionRegisteredRef.current) {
      completionRegisteredRef.current = true;
      registerInlineCompletions(monaco, desktopApi, () => completionSettingsRef.current);
    }
    ed.onDidChangeCursorSelection((e) => {
      const sel = e.selection;
      const model = ed.getModel();
      const selected = model && !sel.isEmpty() ? model.getValueInRange(sel).length : 0;
      setCursor({ line: sel.positionLineNumber, col: sel.positionColumn, selected });
    });

    const wordAt = (pos?: { lineNumber: number; column: number } | null) => {
      const model = ed.getModel();
      const p = pos ?? ed.getPosition();
      if (!model || !p) return "";
      return model.getWordAtPosition(p)?.word ?? "";
    };
    const { KeyCode, KeyMod } = monaco;

    // ⌘-click jumps to the definition, like VS Code / Cursor.
    ed.onMouseDown((e) => {
      if (!e.event.metaKey || e.event.shiftKey || !e.target.position) return;
      const word = wordAt(e.target.position);
      if (word) {
        e.event.preventDefault();
        goToSymbolRef.current(word);
      }
    });

    const actions: { id: string; label: string; keys?: number[]; group: string; order: number; run: () => void }[] = [
      { id: "tatai.goToDef", label: "Go to Definition", keys: [KeyCode.F12], group: "navigation", order: 1, run: () => { const w = wordAt(); if (w) goToSymbolRef.current(w); } },
      { id: "tatai.findRefs", label: "Find All References", keys: [KeyMod.Shift | KeyCode.F12], group: "navigation", order: 2, run: () => { const w = wordAt(); if (w) findRefsRef.current(w); } },
      { id: "tatai.askSel", label: "tatAI: Add to Chat", group: "0_tatai", order: 1, run: () => editorCmdRef.current("addSelection") },
      { id: "tatai.explain", label: "tatAI: Explain This Code", group: "0_tatai", order: 2, run: () => editorCmdRef.current("explainSelection") },
      { id: "tatai.fix", label: "tatAI: Fix / Improve This Code", group: "0_tatai", order: 3, run: () => editorCmdRef.current("fixSelection") },
    ];
    for (const a of actions) {
      ed.addAction({
        id: a.id,
        label: a.label,
        keybindings: a.keys,
        contextMenuGroupId: a.group,
        contextMenuOrder: a.order,
        run: a.run,
      });
    }
  }, []);

  function currentLocation() {
    const pos = editorRef.current?.getPosition();
    return activePath ? { path: activePath, line: pos?.lineNumber ?? 1, column: pos?.column ?? 1 } : null;
  }

  function jumpTo(path: string, line: number, column = 1) {
    const here = currentLocation();
    if (here && !(here.path === path && here.line === line)) {
      navBackRef.current = [...navBackRef.current, here].slice(-50);
      navFwdRef.current = [];
    }
    void openFilePath(path, line, column);
  }

  function navigate(dir: "back" | "forward") {
    const from = dir === "back" ? navBackRef : navFwdRef;
    const to = dir === "back" ? navFwdRef : navBackRef;
    const target = from.current[from.current.length - 1];
    if (!target) {
      setStatus(dir === "back" ? "Nothing to go back to" : "Nothing to go forward to");
      return;
    }
    from.current = from.current.slice(0, -1);
    const here = currentLocation();
    if (here) to.current = [...to.current, here];
    void openFilePath(target.path, target.line, target.column);
  }

  async function goToSymbol(name: string, hint?: string) {
    const desktop = tryDesktop();
    if (!desktopRoot || !desktop?.findSymbol) return;
    setStatus(`Finding ${name}…`);
    try {
      const r = await desktop.findSymbol({ root: desktopRoot, name, hintFile: hint });
      const defs = r.defs || [];
      if (!defs.length) {
        if (r.refs > 0) {
          setStatus(`No definition found for ${name} — showing ${r.refs} references`);
          findReferences(name);
        } else {
          setStatus(`“${name}” isn’t defined in this project (it may come from a package)`);
        }
        return;
      }
      const best = defs.filter((d) => d.rank === defs[0].rank);
      const notHere = best.filter((d) => !(d.path === activePath && Math.abs(d.line - cursor.line) <= 1));
      const choices = notHere.length ? notHere : best;
      if (choices.length === 1) {
        jumpTo(choices[0].path, choices[0].line, choices[0].column);
        setStatus(`${name} → ${choices[0].path}:${choices[0].line}`);
        return;
      }
      setPalettePicks({
        title: `${choices.length} definitions of ${name} — pick one`,
        items: choices.map((d) => ({
          id: `${d.path}:${d.line}`,
          label: `${d.path.split("/").pop()}:${d.line}`,
          sub: d.path.split("/").slice(0, -1).join("/"),
          detail: d.text,
          run: () => jumpTo(d.path, d.line, d.column),
        })),
      });
      setPaletteQuery("");
      setPaletteOpen(true);
      setStatus("");
    } catch {
      setStatus(`Could not search for ${name}`);
    }
  }

  function findReferences(name: string) {
    setSidebarHidden(false);
    setSidebarTab("search");
    setSearchMode("text");
    setSearchCase(true);
    setSearchQ(name);
  }

  function askAboutSelection(prompt: string) {
    addSelectionToChat();
    setInput(prompt);
  }

  goToSymbolRef.current = (n, h) => void goToSymbol(n, h);
  findRefsRef.current = findReferences;
  editorCmdRef.current = (id) => {
    if (id === "addSelection") addSelectionToChat();
    else if (id === "explainSelection") askAboutSelection("Explain this code: what it does, and anything risky in it.");
    else if (id === "fixSelection") askAboutSelection("Fix bugs and improve this code. Keep behavior the same unless it is wrong.");
  };

  function revealLine(line: number, column = 1) {
    const ed = editorRef.current;
    if (!ed) return;
    const model = ed.getModel();
    const max = model?.getLineCount() ?? line;
    const ln = Math.max(1, Math.min(line, max));
    ed.setPosition({ lineNumber: ln, column });
    ed.revealLineInCenter(ln);
    ed.focus();
  }

  function addSelectionToChat() {
    const ed = editorRef.current;
    const model = ed?.getModel();
    if (!ed || !model || !active) {
      setChatOpen(true);
      setTimeout(() => composerRef.current?.focus(), 0);
      return;
    }
    const current = ed.getSelection();
    const ln = ed.getPosition()?.lineNumber ?? 1;
    const sel =
      current && !current.isEmpty()
        ? current
        : new (monacoRef.current!.Selection)(ln, 1, ln, model.getLineMaxColumn(ln));
    const code = model.getValueInRange(sel);
    if (!code.trim()) return;
    const startLine = sel.startLineNumber;
    const endLine = sel.endLineNumber;
    const label = `${active.name}${startLine === endLine ? `:${startLine}` : ` ${startLine}-${endLine}`}`;
    setChatContext((prev) => {
      if (prev.some((c) => c.path === active.path && c.startLine === startLine && c.endLine === endLine)) return prev;
      return [...prev, { id: `ctx-${Date.now()}`, label, path: active.path, startLine, endLine, code }].slice(-8);
    });
    setChatOpen(true);
    setTimeout(() => composerRef.current?.focus(), 0);
  }

  function insertCodeAtCursor(code: string) {
    const ed = editorRef.current;
    if (!ed || !active || !openTabs.includes(active.path)) {
      void navigator.clipboard.writeText(code);
      setStatus("No file open — code copied to clipboard");
      return;
    }
    const sel = ed.getSelection();
    if (!sel) return;
    ed.executeEdits("tatai-chat", [{ range: sel, text: code, forceMoveMarkers: true }]);
    ed.pushUndoStop();
    ed.focus();
    setStatus(`Inserted into ${active.path} — ⌘Z to undo, ⌘S to save`);
  }

  function runInTerminal(command: string) {
    const cmd = command
      .split("\n")
      .map((l) => l.replace(/^\s*[$%>]\s+/, ""))
      .join("\n")
      .trim();
    if (!cmd) return;
    setTermOpen(true);
    if (termId == null) {
      pendingTermCmdRef.current = cmd;
      setStatus("Starting terminal…");
      return;
    }
    void getDesktop().termWrite({ id: termId, data: `${cmd}\r` });
    setStatus("Sent to terminal");
  }

  useEffect(() => {
    if (termId == null || !pendingTermCmdRef.current) return;
    const cmd = pendingTermCmdRef.current;
    pendingTermCmdRef.current = null;
    const t = window.setTimeout(() => {
      void getDesktop().termWrite({ id: termId, data: `${cmd}\r` });
      setStatus("Sent to terminal");
    }, 600);
    return () => window.clearTimeout(t);
  }, [termId]);

  function openPalette(query = "") {
    setPalettePicks(null);
    setPaletteQuery(query);
    setPaletteOpen(true);
  }

  function focusSearch() {
    setSidebarHidden(false);
    setSidebarTab("search");
    setSearchMode("text");
    const sel = editorRef.current?.getModel()?.getValueInRange(editorRef.current.getSelection()!);
    if (sel && sel.length < 120 && !sel.includes("\n")) setSearchQ(sel);
    setTimeout(() => searchInputRef.current?.select(), 0);
  }

  useEffect(() => {
    if (sidebarTab !== "search" || searchMode !== "text" || !desktopRoot) return;
    const q = searchQ.trim();
    if (q.length < 2) {
      setSearchResults(null);
      return;
    }
    const desktop = tryDesktop();
    if (!desktop?.searchText) return;
    let alive = true;
    const t = window.setTimeout(async () => {
      setSearching(true);
      try {
        const r = await desktop.searchText!({ root: desktopRoot, query: q, caseSensitive: searchCase });
        if (alive) setSearchResults({ matches: r.matches || [], truncated: !!r.truncated, query: q });
      } finally {
        if (alive) setSearching(false);
      }
    }, 250);
    return () => {
      alive = false;
      window.clearTimeout(t);
    };
  }, [searchQ, searchCase, searchMode, sidebarTab, desktopRoot]);

  const groupedMatches = useMemo(() => {
    const groups: { path: string; items: TextMatch[] }[] = [];
    for (const m of searchResults?.matches || []) {
      const g = groups[groups.length - 1];
      if (g && g.path === m.path) g.items.push(m);
      else groups.push({ path: m.path, items: [m] });
    }
    return groups;
  }, [searchResults]);

  async function copyMessage(text: string, idx: number) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedIdx(idx);
      setTimeout(() => setCopiedIdx((c) => (c === idx ? null : c)), 1400);
      setStatus("Copied");
    } catch {
      setStatus("Copy failed");
    }
  }

  async function shareMessage(text: string, idx: number) {
    const payload = `tatAI Brain\n\n${text}`;
    try {
      if (navigator.share) {
        await navigator.share({ title: "tatAI Brain", text: payload });
        return;
      }
    } catch {
      /* fall through to clipboard */
    }
    await copyMessage(payload, idx);
    setStatus("Share text copied");
  }

  function applySuggestion(prompt: string) {
    setInput(prompt);
    if (!user) setModal("login");
  }

  const refreshProfile = useCallback(async (u: User) => {
    try {
      const token = await u.getIdToken();
      // Through the app when possible: a page cannot read another site's API
      // (the usage meter silently stayed at 0), and this uses the agent's server.
      const viaApp = await tryDesktop()?.userProfile?.({ token, email: u.email ?? "", name: u.displayName ?? "" });
      if (viaApp) {
        if (viaApp.ok && viaApp.profile) setProfile(viaApp.profile as UserProfile);
        return;
      }
      await fetch(`${config.apiBase}/api/user`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          email: u.email ?? "",
          name: u.displayName ?? "",
        }),
      });
      const res = await fetch(`${config.apiBase}/api/user`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.ok) {
        const data = (await res.json()) as UserProfile;
        setProfile(data);
      }
    } catch {
      /* offline / api */
    }
  }, []);

  useEffect(() => {
    document.title = "tatAI Code IDE";
    setRecents(loadRecents());
    const unsub = onAuthStateChanged(auth, (u) => {
      setUser(u);
      setAuthLoading(false);
      if (u) void refreshProfile(u);
      else setProfile(null);
    });
    return unsub;
  }, [refreshProfile]);

  useEffect(() => {
    void refreshOllama();
    const id = window.setInterval(() => void refreshOllama(), 15000);
    const desktop = tryDesktop();
    const offPull = desktop?.onOllamaPullProgress?.((p) => {
      if (p.status) {
        const pct =
          p.total && p.completed
            ? ` ${Math.round((p.completed / p.total) * 100)}%`
            : "";
        setOllamaPullStatus(`${p.status}${pct}`);
      }
    });
    return () => {
      window.clearInterval(id);
      offPull?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const isPro = profile?.plan === "pro";
  const usedToday = profile?.messages_today ?? 0;
  const usagePct = isPro ? 100 : Math.min(100, Math.round((usedToday / FREE_LIMIT) * 100));

  useEffect(() => {
    chatEnd.current?.scrollIntoView({ behavior: "smooth" });
  }, [chat, sending]);

  useEffect(() => {
    const desktop = tryDesktop();
    if (!desktop) return;
    const offAgent = desktop.onAgentProgress?.((p) => {
      const label = sanitizeUiLabel(p.label || "");
      // "Thinking" has its own live indicator; listing it between every action
      // buried the steps that matter (what was read, edited and run).
      if (p.phase !== "think" && p.phase !== "start") setAgentSteps((s) => {
        const last = s[s.length - 1];
        if (last && last.label === label) return s;
        return [...s, { label, phase: p.phase }].slice(-40);
      });
      if (p.phase === "completed" && p.summary) setAgentSummary(sanitizeUiLabel(p.summary));
      const edits = (p as { edits?: PendingEdit[] }).edits;
      if (Array.isArray(edits) && edits.length) {
        setPendingEdits(edits);
        setReviewPath((cur) => cur || edits[0]?.path || null);
      }
    });
    const offApproval = desktop.onAgentApproval?.((req) => {
      setChatOpen(true);
      setApproval(req);
    });
    const offAgentTerm = desktop.onAgentTerminal?.(({ id, title }) => adoptTerminalSession(id, title));
    const offWs = desktop.onWorkspaceRefresh?.((ws) => void refreshWorkspaceRef.current(ws));
    return () => {
      offAgent?.();
      offApproval?.();
      offAgentTerm?.();
      offWs?.();
    };
  }, [workspaceName]);

  const openFilePath = useCallback(async (filePath: string, line?: number, column?: number) => {
    const root = desktopRoot;
    if (!root) return;
    // Always keep existing tabs — open in a new tab (or focus if already open)
    setOpenTabs((tabs) => (tabs.includes(filePath) ? tabs : [...tabs, filePath]));
    setActivePath(filePath);
    setReviewOpen(false);
    setRecentFiles((r) => [filePath, ...r.filter((p) => p !== filePath)].slice(0, 30));
    pendingRevealRef.current = line ? { path: filePath, line, column } : null;
    const existing = files.find((f) => f.path === filePath);
    if (existing?.content) {
      if (line && filePath === activePath) revealLine(line, column);
      return;
    }
    try {
      const result = await getDesktop().readFile({ root, relativePath: filePath });
      if (!result.ok || result.content == null) {
        setStatus(`Could not read ${filePath}`);
        return;
      }
      setSavedContent((s) => ({ ...s, [filePath]: result.content! }));
      const name = filePath.split("/").pop() || filePath;
      setFiles((prev) => {
        const idx = prev.findIndex((f) => f.path === filePath);
        const next: IdeFile = {
          path: filePath,
          name,
          content: result.content!,
          language: langFromName(name),
        };
        if (idx >= 0) {
          const copy = [...prev];
          copy[idx] = next;
          return copy;
        }
        return [...prev, next];
      });
    } catch {
      setStatus(`Could not read ${filePath}`);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [desktopRoot, files, activePath]);

  useEffect(() => {
    const p = pendingRevealRef.current;
    if (!p || p.path !== activePath || !active?.content) return;
    const t = window.setTimeout(() => {
      if (editorRef.current?.getModel()?.uri.path.endsWith(p.path)) {
        pendingRevealRef.current = null;
        revealLine(p.line, p.column);
      }
    }, 30);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activePath, active?.content]);

  const closeTab = useCallback((filePath: string, e?: MouseEvent) => {
    e?.stopPropagation();
    const f = files.find((x) => x.path === filePath);
    const saved = savedContent[filePath];
    if (f && saved !== undefined && f.content !== saved) {
      if (!window.confirm(`${f.name} has unsaved changes. Close without saving?`)) return;
      setFiles((prev) => prev.map((x) => (x.path === filePath ? { ...x, content: saved } : x)));
    }
    setOpenTabs((tabs) => {
      const idx = tabs.indexOf(filePath);
      if (idx < 0) return tabs;
      const next = tabs.filter((t) => t !== filePath);
      setActivePath((cur) => {
        if (cur !== filePath) return cur;
        if (next.length === 0) return "";
        return next[Math.max(0, idx - 1)] || next[0];
      });
      return next;
    });
  }, [files, savedContent]);

  const selectTab = useCallback((filePath: string) => {
    setActivePath(filePath);
  }, []);

  const refreshThreadList = useCallback((root: string) => {
    setThreads(listThreads(root));
  }, []);

  const applyWorkspace = useCallback(async (root: string, name: string, loaded: IdeFile[]) => {
    setDesktopRoot(root);
    setWorkspaceName(name);
    setFiles(loaded);
    setWorkspaceOpen(true);
    setTermOpen(true);
    resetTerminals();
    setRecents(pushRecent({ root, name, openedAt: Date.now() }));
    setStatus(`${name} · ${loaded.length} files`);
    setQueue([]);
    setAgentSteps([]);
    setAgentSummary("");
    setPendingEdits([]);
    setHistoryOpen(false);
    setSavedContent({});
    setRecentFiles([]);
    setChatContext([]);
    setSearchResults(null);
    setGitInfo(null);
    const thread = loadOrCreateActive(root);
    setThreadId(thread.id);
    setChat(thread.messages as ChatMsg[]);
    if (thread.provider === "openai" || thread.provider === "tatai-brain" || thread.provider === "ollama") {
      setProvider(thread.provider as AgentProvider);
    }
    if (thread.provider === "ollama" && thread.model) setLocalModel(thread.model);
    refreshThreadList(root);
    const first = loaded[0]?.path;
    if (first) {
      setOpenTabs([first]);
      setActivePath(first);
      try {
        const result = await getDesktop().readFile({ root, relativePath: first });
        if (result.ok && result.content != null) {
          setSavedContent({ [first]: result.content });
          setFiles((prev) =>
            prev.map((f) =>
              f.path === first ? { ...f, content: result.content! } : f
            )
          );
        }
      } catch {
        /* ignore */
      }
    } else {
      setOpenTabs([]);
      setActivePath("");
    }
  }, [refreshThreadList]);

  useEffect(() => {
    if (!desktopRoot || !threadId || !chat.length) return;
    saveThreadMessages(threadId, chat, {
      provider,
      model: provider === "ollama" ? localModel : model,
    });
    refreshThreadList(desktopRoot);
  }, [chat, threadId, desktopRoot, provider, model, localModel, refreshThreadList]);

  function startNewChat() {
    if (!desktopRoot || agentRunning) return;
    const thread = createThread(desktopRoot);
    setThreadId(thread.id);
    setChat(thread.messages as ChatMsg[]);
    setAgentSteps([]);
    setAgentSummary("");
    setQueue([]);
    setHistoryOpen(false);
    refreshThreadList(desktopRoot);
    setStatus("New agent chat");
  }

  function openThread(id: string) {
    if (!desktopRoot || agentRunning) return;
    const all = listThreads(desktopRoot);
    const t = all.find((x) => x.id === id);
    if (!t) return;
    setActiveThreadId(desktopRoot, t.id);
    setThreadId(t.id);
    setChat(t.messages as ChatMsg[]);
    setAgentSteps([]);
    setAgentSummary("");
    setQueue([]);
    setHistoryOpen(false);
    if (t.provider === "openai" || t.provider === "tatai-brain" || t.provider === "ollama") {
      setProvider(t.provider as AgentProvider);
    }
    if (t.provider === "ollama" && t.model) setLocalModel(t.model);
    setStatus(`Opened: ${t.title}`);
  }

  function removeThread(id: string) {
    if (!desktopRoot || agentRunning) return;
    deleteThread(id, desktopRoot);
    if (threadId === id) {
      const next = loadOrCreateActive(desktopRoot);
      setThreadId(next.id);
      setChat(next.messages as ChatMsg[]);
    }
    refreshThreadList(desktopRoot);
  }

  const openFolder = useCallback(async () => {
    setBusy(true);
    try {
      const result = await getDesktop().openFolder();
      if (result.canceled || !result.root) return;
      applyWorkspace(result.root, result.name || "project", result.files || []);
    } catch {
      setStatus("Could not open folder.");
    } finally {
      setBusy(false);
    }
  }, [applyWorkspace]);

  const openRecent = useCallback(async (p: RecentProject) => {
    setBusy(true);
    try {
      const result = await getDesktop().openPath({ root: p.root });
      if (result.canceled || result.error || !result.root) {
        setStatus("Project not found — open it again.");
        return;
      }
      applyWorkspace(result.root, result.name || p.name, result.files || []);
    } finally {
      setBusy(false);
    }
  }, [applyWorkspace]);

  const saveActive = useCallback(async () => {
    if (!active || !desktopRoot) return;
    try {
      const result = await getDesktop().saveFile({
        root: desktopRoot,
        relativePath: active.path,
        content: active.content,
      });
      if (result.ok) {
        setSavedContent((s) => ({ ...s, [active.path]: active.content }));
        void refreshGit();
      }
      setStatus(result.ok ? `Saved ${active.path}` : "Save failed.");
    } catch {
      setStatus("Save failed.");
    }
  }, [active, desktopRoot, refreshGit]);

  const newFile = useCallback(async () => {
    if (!desktopRoot) return;
    const name = `untitled-${files.length + 1}.ts`;
    const content = "// new file\n";
    const result = await getDesktop().createFile({
      root: desktopRoot,
      relativePath: name,
      content,
    });
    if (result.ok && result.file) {
      setFiles((p) => [...p, result.file!]);
      setActivePath(result.file.path);
    } else {
      const f = { path: name, name, content, language: langFromName(name) };
      setFiles((p) => [...p, f]);
      setActivePath(name);
    }
  }, [desktopRoot, files.length]);

  // "New terminal": show the panel if it is hidden, otherwise open another tab.
  const startShell = useCallback(async () => {
    if (!termOpen && termTabs.length > 0) {
      setTermOpen(true);
      return;
    }
    setTermOpen(true);
    addTerminalTab();
  }, [termOpen, termTabs.length, addTerminalTab]);

  const runActive = useCallback(async () => {
    if (!desktopRoot) {
      setStatus("Open a project first.");
      return;
    }
    if (active) await saveActive();
    setTermOpen(true);
    // Kill idle shell so Run owns the PTY panel
    if (termId != null) {
      try { await getDesktop().termKill({ id: termId }); } catch { /* */ }
      setTermId(null);
    }
    const result = await getDesktop().runFile({
      root: desktopRoot,
      relativePath: active?.path || "package.json",
      cols: 100,
      rows: 24,
    });
    if (result.ok && result.id != null) {
      setTermId(result.id);
      setStatus(result.label || "Running…");
    } else {
      setStatus(result.error || "Run failed");
    }
  }, [active, desktopRoot, saveActive, termId]);

  const submitClone = useCallback(async () => {
    if (!cloneUrl.trim()) return;
    setBusy(true);
    try {
      const result = await getDesktop().cloneRepo({ url: cloneUrl.trim() });
      if (!result.ok || !result.root) {
        setStatus(result.error === "canceled" ? "" : `Clone failed: ${result.error}`);
        return;
      }
      setModal(null);
      setCloneUrl("");
      applyWorkspace(result.root, result.name || "repo", result.files || []);
    } finally {
      setBusy(false);
    }
  }, [applyWorkspace, cloneUrl]);

  const submitSsh = useCallback(async () => {
    if (!sshTarget.trim()) return;
    setModal(null);
    setWorkspaceOpen(true);
    setTermOpen(true);
    setChatOpen(true);
    if (termId != null) {
      try { await getDesktop().termKill({ id: termId }); } catch { /* */ }
    }
    const result = await getDesktop().startSsh({
      target: sshTarget.trim(),
      port: sshPort !== "22" ? sshPort : undefined,
      cols: 100,
      rows: 28,
    });
    if (result.ok && result.id != null) {
      setTermId(result.id);
      setStatus(`SSH → ${sshTarget.trim()}`);
    } else {
      setStatus(result.error || "SSH failed");
    }
  }, [sshPort, sshTarget, termId]);

  const connectGithub = useCallback(async () => {
    await getDesktop().openExternal({ url: "https://github.com/login" });
    setStatus("Sign in on GitHub, then Clone repo with your URL.");
  }, []);

  openRef.current = openFolder;
  openFilePathRef.current = async (p, line) => {
    if (line) jumpTo(p, line);
    else await openFilePath(p);
  };
  insertRef.current = insertCodeAtCursor;
  runCmdRef.current = runInTerminal;
  saveRef.current = saveActive;
  runRef.current = runActive;
  termRef.current = startShell;

  useEffect(() => {
    const desktop = tryDesktop();
    if (!desktop) return;
    const offs = [
      desktop.onMenuOpenFolder?.(() => void openRef.current()),
      desktop.onMenuSave?.(() => void saveRef.current()),
      desktop.onMenuRun?.(() => void runRef.current()),
      desktop.onMenuTerminal?.(() => void termRef.current()),
      desktop.onMenuCommand?.((id) => menuCmdRef.current(id)),
    ];
    return () => offs.forEach((o) => o?.());
  }, []);

  const paletteCommands: PaletteCommand[] = [
    { id: "save", label: "File: Save", keys: "⌘S", run: () => void saveActive() },
    { id: "saveAll", label: "File: Save All", run: () => void saveAll() },
    { id: "new", label: "File: New File", run: () => void newFile() },
    { id: "open", label: "File: Open Folder…", keys: "⌘O", run: () => void openFolder() },
    { id: "closeTab", label: "File: Close Tab", keys: "⌘W", run: () => activePath && closeTab(activePath) },
    { id: "run", label: "Run: Run Active File", keys: "⌘R", run: () => void runActive() },
    { id: "term", label: "Terminal: New Terminal", keys: "⌃`", run: () => void startShell() },
    { id: "toggleTerm", label: "View: Toggle Terminal", keys: "⌘J", run: () => setTermOpen((v) => !v) },
    { id: "toggleSidebar", label: "View: Toggle Sidebar", keys: "⌘B", run: () => setSidebarHidden((v) => !v) },
    { id: "toggleAgent", label: "View: Toggle Agent", keys: "⌥⌘B", run: () => setChatOpen((v) => !v) },
    { id: "search", label: "Search: Find in Files", keys: "⇧⌘F", run: () => focusSearch() },
    { id: "goto", label: "Go to Line…", hint: "type :42", run: () => openPalette(":") },
    { id: "def", label: "Go to Definition", hint: "or ⌘-click a name", keys: "F12", run: () => editorRef.current?.trigger("palette", "tatai.goToDef", null) },
    { id: "refs", label: "Find All References", keys: "⇧F12", run: () => editorRef.current?.trigger("palette", "tatai.findRefs", null) },
    { id: "back", label: "Go Back", keys: "⌃-", run: () => navigate("back") },
    { id: "fwd", label: "Go Forward", keys: "⌃⇧-", run: () => navigate("forward") },
    { id: "explainSel", label: "Agent: Explain Selected Code", run: () => editorCmdRef.current("explainSelection") },
    { id: "fixSel", label: "Agent: Fix Selected Code", run: () => editorCmdRef.current("fixSelection") },
    { id: "addSel", label: "Agent: Add Selection to Chat", keys: "⌘L", run: () => addSelectionToChat() },
    { id: "focusAgent", label: "Agent: Focus Input", keys: "⌘I", run: () => focusAgent() },
    { id: "newChat", label: "Agent: New Chat", keys: "⇧⌘L", run: () => startNewChat() },
    { id: "history", label: "Agent: Show Chat History", run: () => { setChatOpen(true); setHistoryOpen(true); } },
    { id: "review", label: "Agent: Review Changes", keys: "⇧⌘E", run: () => pendingEdits.length && setReviewOpen(true) },
    { id: "acceptAll", label: "Agent: Accept All Changes", run: () => void acceptAll() },
    { id: "rejectAll", label: "Agent: Reject All Changes", run: () => void rejectAll() },
    { id: "undoRun", label: "Agent: Undo Last Accepted Run", hint: "puts the files back", run: () => void undoLastRun() },
    { id: "autocomplete", label: autocomplete ? "Editor: Turn Autocomplete Off" : "Editor: Turn Autocomplete On", hint: "Tab accepts", run: () => toggleAutocomplete() },
    { id: "explain", label: "Agent: Explain This File", run: () => askAboutActive("Explain what this file does and how it fits into the project.") },
    { id: "fixFile", label: "Agent: Find Bugs in This File", run: () => askAboutActive("Review this file for bugs and fix the real ones. Explain each fix.") },
    { id: "tests", label: "Agent: Write Tests for This File", run: () => askAboutActive("Write tests for this file using the project's existing test setup.") },
    { id: "clone", label: "Git: Clone Repository…", run: () => setModal("clone") },
    { id: "ssh", label: "Remote: Connect via SSH…", run: () => setModal("ssh") },
    { id: "pro", label: "Account: Plan & Usage", run: () => (user ? setAccountOpen(true) : setModal("login")) },
    { id: "home", label: "Workspace: Back to Home", run: () => setWorkspaceOpen(false) },
  ];

  function focusAgent() {
    setChatOpen(true);
    setHistoryOpen(false);
    setTimeout(() => composerRef.current?.focus(), 0);
  }

  function askAboutActive(prompt: string) {
    setIncludeActiveFile(true);
    setInput(prompt);
    focusAgent();
  }

  async function saveAll() {
    if (!desktopRoot) return;
    const dirty = files.filter((f) => isDirty(f.path));
    for (const f of dirty) {
      const r = await getDesktop().saveFile({ root: desktopRoot, relativePath: f.path, content: f.content });
      if (r.ok) setSavedContent((s) => ({ ...s, [f.path]: f.content }));
    }
    setStatus(dirty.length ? `Saved ${dirty.length} file${dirty.length === 1 ? "" : "s"}` : "Nothing to save");
    void refreshGit();
  }

  menuCmdRef.current = (id: string) => {
    if (!workspaceOpen && id !== "commandPalette") return;
    switch (id) {
      case "quickOpen": openPalette(""); break;
      case "commandPalette": openPalette(">"); break;
      case "searchFiles": focusSearch(); break;
      case "closeTab": if (activePath) closeTab(activePath); break;
      case "toggleSidebar": setSidebarHidden((v) => !v); break;
      case "toggleTerminal": setTermOpen((v) => !v); break;
      case "toggleAgent": setChatOpen((v) => !v); break;
      case "addSelection": addSelectionToChat(); break;
      case "focusAgent": focusAgent(); break;
      case "newChat": startNewChat(); break;
      case "review": if (pendingEdits.length) setReviewOpen(true); break;
      case "goBack": navigate("back"); break;
      case "goForward": navigate("forward"); break;
      case "goToDef": editorRef.current?.trigger("menu", "tatai.goToDef", null); break;
      case "findRefs": editorRef.current?.trigger("menu", "tatai.findRefs", null); break;
    }
  };

  const chatActions: ChatActions = useMemo(
    () => ({
      filePaths,
      onOpenFile: (p, line) => void openFilePathRef.current(p, line),
      onOpenSymbol: (name, hint) => goToSymbolRef.current(name, hint),
      onOpenUrl: (url) => void tryDesktop()?.openExternal({ url }),
      onInsertCode: (code) => insertRef.current(code),
      onRunInTerminal: (cmd) => runCmdRef.current(cmd),
    }),
    [filePaths],
  );

  async function addImageFiles(fileList: FileList | File[]) {
    const files = [...fileList];
    const next: ChatImage[] = [];
    for (const f of files) {
      try {
        const img = await fileToChatImage(f);
        if (img) next.push(img);
      } catch { /* skip */ }
    }
    if (!next.length) return;
    setChatImages((prev) => [...prev, ...next].slice(0, 6));
  }

  async function refreshOllama() {
    const desktop = tryDesktop();
    if (!desktop?.ollamaStatus) return;
    try {
      const st = await desktop.ollamaStatus();
      setOllamaRunning(!!st.running);
      if (st.catalog?.length) setLocalCatalog(st.catalog as LocalModelInfo[]);
      if (st.defaultModel && !localModel) setLocalModel(st.defaultModel);
    } catch {
      setOllamaRunning(false);
    }
  }

  async function pullLocalModel(id: string) {
    const desktop = tryDesktop();
    if (!desktop?.ollamaPull) return;
    if (!ollamaRunning) {
      setStatus("Install Ollama from ollama.com, then retry Pull");
      void getDesktop().openExternal({ url: "https://ollama.com/download" });
      return;
    }
    setOllamaPulling(id);
    setOllamaPullStatus("Starting download…");
    try {
      const res = await desktop.ollamaPull({ model: id });
      if (res.ok) {
        setStatus(`Installed ${id}`);
        setLocalModel(id);
        await refreshOllama();
      } else {
        setStatus(res.message || res.error || "Pull failed");
      }
    } catch (e: unknown) {
      setStatus((e as Error)?.message || "Pull failed");
    } finally {
      setOllamaPulling(null);
      setOllamaPullStatus("");
    }
  }

  async function executeAgentTask(text: string, images: ChatImage[]) {
    if (!desktopRoot) return;
    if (provider !== "ollama" && !user) {
      setModal("login");
      return;
    }
    agentBusyRef.current = true;
    setAgentRunning(true);
    setSending(true);
    setAgentSteps([{
      label:
        provider === "tatai-brain"
          ? "tatAI Brain…"
          : provider === "ollama"
            ? `Local · ${localModel}`
            : "Starting agent…",
      phase: "start",
    }]);
    setAgentSummary("");
    setPendingEdits([]);
    setReviewOpen(false);
    try {
      const token = user ? await user.getIdToken() : undefined;
      // Earlier turns of this chat (not notices or errors, and not the message being sent now).
      const turns = chatRef.current.filter((m) => (!m.kind || m.kind === "normal") && m.content.trim());
      if (turns[turns.length - 1]?.role === "user") turns.pop();
      const history = turns.slice(-12).map((m) => ({ role: m.role, content: m.content.slice(0, 3000) }));
      const result = await getDesktop().agentRun({
        root: desktopRoot,
        task: text,
        history,
        token,
        model:
          provider === "tatai-brain"
            ? "tatai-brain"
            : provider === "ollama"
              ? localModel
              : model,
        provider:
          provider === "tatai-brain"
            ? "tatai-brain"
            : provider === "ollama"
              ? "ollama"
              : "openai",
        images: images.map((img) => ({
          data: img.dataUrl.replace(/^data:[^;]+;base64,/, ""),
          mimeType: img.mimeType,
          name: img.name,
        })),
      });
      if (result.ok) {
        const edits = result.edits || [];
        setPendingEdits(edits);
        const summary = sanitizeUiLabel(result.summary || "Done.");
        setAgentSummary(summary);
        setChat((c) => [
          ...c,
          {
            role: "assistant",
            content: edits.length
              ? `${summary}\n\n${edits.length} file${edits.length === 1 ? "" : "s"} ready to Accept / Reject.`
              : summary,
          },
        ]);
        if (edits.length) {
          setReviewPath(edits[0].path);
          setStatus(`Review ${edits.length} change${edits.length === 1 ? "" : "s"} — Accept or Reject`);
        } else {
          setStatus("Agent completed — no file changes to review.");
        }
      } else if (result.error === "cancelled") {
        setChat((c) => pushChatUnique(c, { role: "assistant", content: "Stopped.", kind: "notice" }));
        setStatus("Agent stopped");
        if (result.edits?.length) {
          setPendingEdits(result.edits);
          setReviewPath(result.edits[0].path);
        }
      } else {
        const isLimit =
          result.error === "free_limit_reached" || result.error === "upgrade_required";
        const needPull = result.error === "model_not_installed";
        const err = sanitizeUiLabel(result.message || agentErrorText(result.error) || "Agent failed");
        setChat((c) =>
          pushChatUnique(c, {
            role: "assistant",
            content: isLimit
              ? `You have used your ${FREE_LIMIT} free tasks for now.${
                  result.resetAt
                    ? ` They come back at ${new Date(result.resetAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}.`
                    : " They come back within 5 hours."
                } Upgrade for unlimited use, or switch to Free · Local.`
              : needPull
                ? `${err} Use Pull next to the model name.`
                : err,
            kind: isLimit ? "limit" : "error",
          }),
        );
        setStatus(isLimit ? "Free limit reached" : `Agent: ${err}`);
        if (result.error === "login_required" || result.error === "auth_failed") setModal("login");
        if (needPull) void pullLocalModel(localModel);
        if (result.edits?.length) {
          setPendingEdits(result.edits);
          setReviewPath(result.edits[0].path);
        }
      }
    } catch (e: unknown) {
      setChat((c) =>
        pushChatUnique(c, {
          role: "assistant",
          content: (e as Error)?.message || "Something went wrong",
          kind: "error",
        }),
      );
    } finally {
      agentBusyRef.current = false;
      setAgentRunning(false);
      setSending(false);
      if (user) void refreshProfile(user);
      // drain queue
      const next = queueRef.current[0];
      if (next) {
        setQueue((q) => q.slice(1));
        setChat((c) => [
          ...c,
          {
            role: "user",
            content: next.text || (next.images.length ? "Attached image — implement this." : ""),
            images: next.images,
            context: next.labels.length ? next.labels : undefined,
          },
        ]);
        void executeAgentTask(next.task, next.images);
      }
    }
  }

  function submitAgentInput() {
    const text = input.trim();
    if ((!text && !chatImages.length)) return;
    if (!desktopRoot) {
      setStatus("Open a project first.");
      return;
    }
    if (provider !== "ollama" && !user) {
      setModal("login");
      return;
    }
    if (provider === "ollama" && !ollamaRunning) {
      setStatus("Install Ollama (free) to use local models");
      void getDesktop().openExternal({ url: "https://ollama.com/download" });
      return;
    }
    const images = [...chatImages];
    const { task, labels } = buildAgentTask(text);
    setInput("");
    setChatImages([]);
    setChatContext([]);

    if (agentBusyRef.current || agentRunning) {
      const item = {
        id: `q-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        text,
        task,
        labels,
        images,
      };
      setQueue((q) => [...q, item]);
      setStatus(`Queued · ${queue.length + 1} waiting`);
      return;
    }

    setChat((c) => [
      ...c,
      {
        role: "user",
        content: text || (images.length ? "Attached image — implement this." : ""),
        images,
        context: labels.length ? labels : undefined,
      },
    ]);
    void executeAgentTask(task, images);
  }

  /** Appends what the developer is looking at so the agent doesn't have to guess. */
  function buildAgentTask(text: string) {
    const labels: string[] = [];
    const parts: string[] = [];
    const activeOpen = active && openTabs.includes(active.path) ? active : null;
    if (includeActiveFile && activeOpen) {
      labels.push(activeOpen.name);
      parts.push(
        `Active file: ${activeOpen.path} (cursor at line ${cursor.line}${
          isDirty(activeOpen.path) ? ", has unsaved edits shown below" : ""
        })`,
      );
      if (isDirty(activeOpen.path) && activeOpen.content.length < 60_000) {
        parts.push("```" + activeOpen.language + " " + activeOpen.path + "\n" + activeOpen.content + "\n```");
      }
    }
    for (const c of chatContext) {
      labels.push(c.label);
      const lang = langFromName(c.path);
      parts.push(`Selected code from ${c.path} lines ${c.startLine}-${c.endLine}:\n\`\`\`${lang}\n${c.code}\n\`\`\``);
    }
    if (!parts.length) return { task: text, labels };
    return {
      task: `${text || "Implement this."}\n\n---\nEditor context:\n${parts.join("\n\n")}`,
      labels,
    };
  }

  async function answerApproval(decision: "once" | "always" | "deny") {
    const req = approval;
    if (!req) return;
    setApproval(null);
    try {
      await getDesktop().agentApprove?.({ id: req.id, decision });
    } catch { /* the run already ended */ }
  }

  async function stopAgent() {
    try {
      setApproval(null);
      await getDesktop().agentCancel();
      setStatus("Stopping…");
    } catch { /* */ }
  }

  /** Run a waiting message next: move it to the front and stop the current run. */
  function sendQueuedNow(id: string) {
    setQueue((q) => {
      const item = q.find((x) => x.id === id);
      return item ? [item, ...q.filter((x) => x.id !== id)] : q;
    });
    setStatus("Stopping the current task to send this now…");
    void stopAgent();
  }

  /** Take a waiting message back into the composer to change it. */
  function editQueued(id: string) {
    const item = queue.find((x) => x.id === id);
    if (!item) return;
    setQueue((q) => q.filter((x) => x.id !== id));
    setInput(item.text);
    setChatImages(item.images);
    composerRef.current?.focus();
  }

  function clearQueue() {
    setQueue([]);
  }

  async function applyEditsState(edits?: PendingEdit[]) {
    const next = edits || [];
    setPendingEdits(next);
    if (!next.length) {
      setReviewOpen(false);
      setReviewPath(null);
      setStatus("All changes reviewed.");
      return;
    }
    setReviewPath((cur) => (cur && next.some((e) => e.path === cur) ? cur : next[0].path));
  }

  async function acceptOne(path: string) {
    if (!desktopRoot) return;
    setReviewBusy(true);
    try {
      const r = await getDesktop().acceptEdit({ root: desktopRoot, path });
      await applyEditsState(r.edits);
      // refresh open file content from after-state (kept on disk)
      const edit = pendingEdits.find((e) => e.path === path);
      void refreshGit();
      if (edit && edit.kind !== "delete") {
        setSavedContent((s) => ({ ...s, [path]: edit.after }));
        setFiles((prev) => {
          const exists = prev.some((f) => f.path === path);
          if (exists) {
            return prev.map((f) =>
              f.path === path ? { ...f, content: edit.after, language: langFromName(path) } : f
            );
          }
          return [
            ...prev,
            {
              path,
              name: path.split("/").pop() || path,
              content: edit.after,
              language: langFromName(path),
            },
          ];
        });
        setOpenTabs((tabs) => (tabs.includes(path) ? tabs : [...tabs, path]));
        setActivePath(path);
      }
      setStatus(`Accepted ${path}`);
    } finally {
      setReviewBusy(false);
    }
  }

  async function rejectOne(path: string) {
    if (!desktopRoot) return;
    setReviewBusy(true);
    try {
      const edit = pendingEdits.find((e) => e.path === path);
      const r = await getDesktop().rejectEdit({ root: desktopRoot, path });
      await applyEditsState(r.edits);
      if (edit?.kind === "create") {
        setFiles((prev) => prev.filter((f) => f.path !== path));
        setOpenTabs((tabs) => tabs.filter((t) => t !== path));
        if (activePath === path) setActivePath("");
      } else if (edit) {
        setSavedContent((s) => ({ ...s, [path]: edit.before }));
        setFiles((prev) =>
          prev.map((f) =>
            f.path === path ? { ...f, content: edit.before } : f
          )
        );
      }
      setStatus(`Rejected ${path}`);
    } finally {
      setReviewBusy(false);
    }
  }

  function syncFilesFromEdits(edits: PendingEdit[], side: "before" | "after") {
    const removed = new Set(
      edits
        .filter((e) => (side === "after" ? e.kind === "delete" : e.kind === "create"))
        .map((e) => e.path),
    );
    const content = new Map(
      edits.filter((e) => !removed.has(e.path)).map((e) => [e.path, side === "after" ? e.after : e.before]),
    );
    setFiles((prev) => {
      const next = prev
        .filter((f) => !removed.has(f.path))
        .map((f) => (content.has(f.path) ? { ...f, content: content.get(f.path)! } : f));
      for (const [path, c] of content) {
        if (!next.some((f) => f.path === path)) {
          next.push({ path, name: path.split("/").pop() || path, content: c, language: langFromName(path) });
        }
      }
      return next;
    });
    setSavedContent((s) => {
      const n = { ...s };
      for (const [p, c] of content) n[p] = c;
      for (const p of removed) delete n[p];
      return n;
    });
    if (removed.size) {
      setOpenTabs((tabs) => tabs.filter((t) => !removed.has(t)));
      if (removed.has(activePath)) setActivePath("");
    }
  }

  async function acceptAll() {
    if (!desktopRoot) return;
    setReviewBusy(true);
    try {
      const before = pendingEdits;
      const r = await getDesktop().acceptAllEdits({ root: desktopRoot });
      syncFilesFromEdits(before, "after");
      await applyEditsState(r.edits);
      void refreshGit();
      setStatus(`Accepted ${r.count ?? 0} file(s)`);
    } finally {
      setReviewBusy(false);
    }
  }

  async function rejectAll() {
    if (!desktopRoot) return;
    setReviewBusy(true);
    try {
      const before = pendingEdits;
      const r = await getDesktop().rejectAllEdits({ root: desktopRoot });
      syncFilesFromEdits(before, "before");
      await applyEditsState(r.edits);
      setStatus(`Rejected ${r.count ?? 0} file(s)`);
    } finally {
      setReviewBusy(false);
    }
  }

  async function undoLastRun() {
    if (!desktopRoot) return;
    const r = await getDesktop().undoLastRun?.({ root: desktopRoot });
    if (!r) return;
    if (!r.ok) {
      setStatus("Nothing to undo: no accepted agent changes in this session");
      return;
    }
    const restored = r.restored?.length ?? 0;
    const skipped = r.skipped?.length ?? 0;
    setStatus(
      skipped
        ? `Undid ${restored} file(s). Left ${skipped} alone because they changed since: ${r.skipped!.join(", ")}`
        : `Undid the last agent run (${restored} file${restored === 1 ? "" : "s"})`
    );
  }

  if (!workspaceOpen) {
    return (
      <div className="welcome">
        <div className="welcome-header drag">
          <span>tatAI Code IDE</span>
          <div className="grow" />
          {user ? (
            <div className="no-drag account-chip" title={user.email || ""}>
              <span className={`plan ${isPro ? "pro" : ""}`}>{isPro ? "Pro" : "Free"}</span>
              <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {user.displayName || user.email}
              </span>
              <button type="button" onClick={() => void signOut(auth)} style={{ color: "rgba(255,255,255,0.45)" }}>
                Out
              </button>
            </div>
          ) : (
            <button className="no-drag btn-sky" onClick={() => setModal("login")}>
              {authLoading ? "…" : "Sign in"}
            </button>
          )}
        </div>
        <div className="welcome-body">
          <img className="brand-icon" src="./logo.png" alt="tatAI Code IDE" />
          <h1 className="brand-title">tatAI Code IDE</h1>
          <div className="brand-sub">The AI code editor for Mac</div>

          <div className="tiles">
            <button className="tile" onClick={() => void openFolder()}><IconFolder /><span>Open project</span></button>
            <button className="tile" onClick={() => setModal("clone")}><IconGlobe /><span>Clone repo</span></button>
            <button className="tile" onClick={() => setModal("ssh")}><IconMonitor /><span>Connect via SSH</span></button>
            <button className="tile" onClick={() => void connectGithub()}><IconGithub /><span>Connect GitHub</span></button>
          </div>

          <div className="recents">
            <div className="recents-head">
              <span>Recent projects</span>
              {recents.length > 0 && <span>View all ({recents.length})</span>}
            </div>
            <div className="recents-list">
              {recents.length === 0 ? (
                <div className="empty">No recent projects yet</div>
              ) : (
                recents.slice(0, 6).map((p) => (
                  <button key={p.root} className="recent-item" onClick={() => void openRecent(p)}>
                    <IconFolder style={{ width: 14, height: 14, opacity: 0.5 }} />
                    {p.name}
                  </button>
                ))
              )}
            </div>
          </div>
        </div>
        {modalEl()}
        <LoginModal
          auth={auth}
          open={modal === "login"}
          onClose={() => setModal(null)}
          onSuccess={() => {
            if (auth.currentUser) void refreshProfile(auth.currentUser);
            setStatus("Signed in — Agent & models unlocked");
          }}
        />
        {busy && <div className="busy"><div className="spinner" /></div>}
      </div>
    );
  }

  return (
    <div className="app">
      <div className="topbar drag">
        <button className="tool no-drag" onClick={() => { setWorkspaceOpen(false); setStatus(""); }} title="Home">
          <img src="./logo.png" alt="" width={18} height={18} style={{ borderRadius: 5 }} />
          <span>{workspaceName || "tatAI Code IDE"}</span>
        </button>
        <button className="tool no-drag" onClick={() => void openFolder()}><IconFolder style={{ width: 14, height: 14 }} /> Open</button>
        <button className="tool no-drag" onClick={() => void newFile()}><IconPlus style={{ width: 14, height: 14 }} /> New</button>
        <button className="tool no-drag" onClick={() => void saveActive()}><IconSave style={{ width: 14, height: 14 }} /> Save</button>
        <button className="tool run no-drag" onClick={() => void runActive()}><IconPlay style={{ width: 14, height: 14 }} /> Run</button>
        <button className="tool no-drag" onClick={() => void startShell()}><IconTerminal style={{ width: 14, height: 14 }} /> Term</button>
        <button className="tool no-drag" onClick={() => setModal("clone")}><IconGlobe style={{ width: 14, height: 14 }} /> Clone</button>
        <button className="tool no-drag" onClick={() => setModal("ssh")}><IconMonitor style={{ width: 14, height: 14 }} /> SSH</button>
        <div className="grow" />
        {provider === "openai" ? (
          <select
            className="select no-drag"
            value={model}
            onChange={(e) => {
              const next = e.target.value;
              const meta = MODELS.find((m) => m.id === next);
              if (meta?.pro && !isPro) {
                setStatus("Orion is Pro — upgrade at tatai.cloud/upgrade");
                void getDesktop().openExternal({ url: `${config.apiBase}/upgrade` });
                return;
              }
              setModel(next);
            }}
          >
            {MODELS.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}{m.pro ? " (Pro)" : ""}
              </option>
            ))}
          </select>
        ) : (
          <span className="select no-drag" title="tatAI Brain">tatAI Brain</span>
        )}
        {user ? (
          <div className="no-drag" style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <button
              type="button"
              className="usage-bar clickable"
              title="Plan & Usage"
              onClick={() => setAccountOpen(true)}
            >
              <span>{isPro ? "∞ Pro" : `${usedToday}/${FREE_LIMIT}`}</span>
              {!isPro && (
                <div className="usage-track">
                  <div className="usage-fill" style={{ width: `${usagePct}%` }} />
                </div>
              )}
            </button>
            <button
              type="button"
              className="account-chip clickable"
              onClick={() => setAccountOpen(true)}
              title="Account · edit profile & usage"
            >
              <span className={`plan ${isPro ? "pro" : ""}`}>{isPro ? "Pro" : "Free"}</span>
              <span style={{ maxWidth: 110, overflow: "hidden", textOverflow: "ellipsis" }}>
                {user.displayName || profile?.name || user.email}
              </span>
            </button>
          </div>
        ) : (
          <button className="no-drag btn-sky" onClick={() => setModal("login")}>
            Sign in
          </button>
        )}
      </div>

      {status && (
        <div className="status">
          <span>{status}</span>
          <button onClick={() => setStatus("")}><IconX style={{ width: 12, height: 12 }} /></button>
        </div>
      )}

      <div className="workspace">
        <nav className="activity">
          <button
            type="button"
            className={sidebarTab === "files" && !sidebarHidden ? "active" : ""}
            title="Explorer (⌘B)"
            onClick={() => {
              if (sidebarTab === "files") setSidebarHidden((v) => !v);
              else setSidebarHidden(false);
              setSidebarTab("files");
            }}
          >
            <IconFolder style={{ width: 18, height: 18 }} />
          </button>
          <button
            type="button"
            className={sidebarTab === "search" && !sidebarHidden ? "active" : ""}
            title="Search in files (⇧⌘F)"
            onClick={() => focusSearch()}
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3-3"/></svg>
          </button>
          <button
            type="button"
            className={termOpen ? "active" : ""}
            title="Terminal"
            onClick={() => void startShell()}
          >
            <IconTerminal style={{ width: 18, height: 18 }} />
          </button>
          <button
            type="button"
            className={chatOpen ? "active" : ""}
            title="Agent"
            onClick={() => setChatOpen(true)}
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7"><path d="M12 3l2.2 6.6L21 12l-6.8 2.4L12 21l-2.2-6.6L3 12l6.8-2.4L12 3z"/></svg>
          </button>
        </nav>

        {!sidebarHidden && (
        <aside className="sidebar">
          {sidebarTab === "files" ? (
            <>
              <h3>Explorer</h3>
              <div className="sidebar-meta">{workspaceName} · {files.length} files</div>
              <button type="button" className="quick-open-btn" onClick={() => openPalette("")}>
                <span>Go to file…</span>
                <kbd>⌘P</kbd>
              </button>
              <FileTree
                paths={filePaths}
                activePath={activePath}
                rootName={workspaceName}
                onOpenFile={(p) => void openFilePath(p)}
              />
            </>
          ) : (
            <>
              <h3>Search</h3>
              <div className="search-box">
                <input
                  ref={searchInputRef}
                  className="search-input"
                  value={searchQ}
                  onChange={(e) => setSearchQ(e.target.value)}
                  placeholder={searchMode === "text" ? "Search in files…" : "Search file names…"}
                  spellCheck={false}
                />
                {searchMode === "text" && (
                  <button
                    type="button"
                    className={`search-toggle ${searchCase ? "on" : ""}`}
                    title="Match case"
                    onClick={() => setSearchCase((v) => !v)}
                  >
                    Aa
                  </button>
                )}
              </div>
              <div className="search-modes">
                <button type="button" className={searchMode === "text" ? "on" : ""} onClick={() => setSearchMode("text")}>
                  Contents
                </button>
                <button type="button" className={searchMode === "names" ? "on" : ""} onClick={() => setSearchMode("names")}>
                  File names
                </button>
                {searchMode === "text" && searchResults && (
                  <span className="search-count">
                    {searching ? "…" : `${searchResults.matches.length}${searchResults.truncated ? "+" : ""} in ${groupedMatches.length} files`}
                  </span>
                )}
              </div>
              <div className="file-tree">
                {searchMode === "names" ? (
                  files
                    .filter((f) => !searchQ || f.path.toLowerCase().includes(searchQ.toLowerCase()))
                    .slice(0, 120)
                    .map((f) => (
                      <button
                        key={f.path}
                        type="button"
                        className={`tree-row ${f.path === activePath ? "active" : ""}`}
                        onClick={() => void openFilePath(f.path)}
                      >
                        <span className="tree-label">{f.path}</span>
                      </button>
                    ))
                ) : searchQ.trim().length < 2 ? (
                  <div className="search-hint">Type at least 2 characters. Select text in the editor and press ⇧⌘F to search for it.</div>
                ) : groupedMatches.length === 0 && !searching ? (
                  <div className="search-hint">No results for “{searchQ.trim()}”</div>
                ) : (
                  groupedMatches.map((g) => (
                    <div key={g.path} className="search-group">
                      <div className="search-file" title={g.path}>
                        <span className="search-file-name">{g.path.split("/").pop()}</span>
                        <span className="search-file-dir">{g.path.split("/").slice(0, -1).join("/")}</span>
                        <span className="search-file-count">{g.items.length}</span>
                      </div>
                      {g.items.slice(0, 50).map((m) => (
                        <button
                          key={`${m.line}:${m.column}`}
                          type="button"
                          className="search-hit"
                          onClick={() => jumpTo(m.path, m.line, m.column)}
                        >
                          <span className="search-hit-ln">{m.line}</span>
                          <SearchHitText text={m.text} col={m.column} len={searchResults?.query.length ?? 0} />
                        </button>
                      ))}
                    </div>
                  ))
                )}
              </div>
            </>
          )}
        </aside>
        )}

        <main className="editor-col">
          <div className="tabbar">
            <div className="tabs-scroll">
              {openTabs.length === 0 ? (
                <span className="editor-tab muted">No file open</span>
              ) : (
                openTabs.map((tabPath) => {
                  const tabFile = files.find((f) => f.path === tabPath);
                  const name = tabFile?.name || tabPath.split("/").pop() || tabPath;
                  const isActive = tabPath === activePath;
                  return (
                    <button
                      key={tabPath}
                      type="button"
                      className={`editor-tab ${isActive ? "active" : ""}`}
                      onClick={() => selectTab(tabPath)}
                      title={tabPath}
                    >
                      <span className="tab-name">
                        {pendingEdits.some((e) => e.path === tabPath) && <span className="tab-agent-dot" title="Agent change pending" />}
                        {name}
                      </span>
                      <span
                        className={`tab-close ${isDirty(tabPath) ? "dirty" : ""}`}
                        role="button"
                        tabIndex={0}
                        title="Close"
                        onClick={(e) => closeTab(tabPath, e)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") closeTab(tabPath);
                        }}
                      >
                        <span className="x">×</span>
                        <span className="dot" />
                      </span>
                    </button>
                  );
                })
              )}
            </div>
            {pendingEdits.length > 0 && (
              <button
                type="button"
                className={`tool review-tab-btn ${reviewOpen ? "active" : ""}`}
                onClick={() => setReviewOpen((v) => !v)}
                title="Review agent edits"
              >
                Review {pendingEdits.length}
              </button>
            )}
            <button type="button" className="tool" onClick={() => setTermOpen((v) => !v)} title="Toggle terminal">
              <IconTerminal style={{ width: 13, height: 13 }} />
            </button>
          </div>
          {active && openTabs.includes(active.path) && !(reviewOpen && pendingEdits.length > 0) && (
            <div className="breadcrumbs">
              <button type="button" className="crumb-nav" title="Go back (⌃-)" onClick={() => navigate("back")}>‹</button>
              <button type="button" className="crumb-nav" title="Go forward (⌃⇧-)" onClick={() => navigate("forward")}>›</button>
              {active.path.split("/").map((seg, i, all) => {
                const last = i === all.length - 1;
                const folder = all.slice(0, i + 1).join("/");
                return (
                  <span key={folder} className="crumb-wrap">
                    {i > 0 && <span className="crumb-sep">›</span>}
                    <button
                      type="button"
                      className={`crumb ${last ? "last" : ""}`}
                      title={last ? active.path : `Files in ${folder}/`}
                      onClick={() => (last ? openPalette(":") : openPalette(`${folder}/`))}
                    >
                      {seg}
                    </button>
                  </span>
                );
              })}
              <span className="crumb-hint">⌘-click a name to jump to it</span>
            </div>
          )}
          <div className="editor-wrap">
            {reviewOpen && pendingEdits.length > 0 ? (
              <DiffReview
                edits={pendingEdits}
                activePath={reviewPath}
                onSelect={setReviewPath}
                onAccept={(p) => void acceptOne(p)}
                onReject={(p) => void rejectOne(p)}
                onAcceptAll={() => void acceptAll()}
                onRejectAll={() => void rejectAll()}
                onClose={() => setReviewOpen(false)}
                busy={reviewBusy}
              />
            ) : active && openTabs.includes(active.path) ? (
              <Editor
                height="100%"
                theme="tatai"
                beforeMount={defineTataiTheme}
                path={active.path}
                language={langFromName(active.name || active.path)}
                value={active.content}
                onMount={handleEditorMount}
                onChange={(v) => {
                  const content = v ?? "";
                  setFiles((prev) => prev.map((f) => (f.path === activePath ? { ...f, content } : f)));
                }}
                options={{
                  inlineSuggest: { enabled: true },
                  fontSize: 13,
                  fontFamily: 'Menlo, Monaco, "SF Mono", Consolas, monospace',
                  minimap: { enabled: false },
                  padding: { top: 12 },
                  scrollBeyondLastLine: false,
                  automaticLayout: true,
                  tabSize: 2,
                  renderLineHighlight: "line",
                  cursorBlinking: "smooth",
                  cursorSmoothCaretAnimation: "on",
                  smoothScrolling: true,
                  bracketPairColorization: { enabled: true },
                  guides: { bracketPairs: "active", indentation: true },
                  stickyScroll: { enabled: true },
                  fontLigatures: true,
                  wordWrap: "off",
                  linkedEditing: true,
                  formatOnPaste: false,
                }}
              />
            ) : (
              <div className="editor-empty">
                <img src="./logo.png" alt="" width={56} height={56} />
                <div className="editor-empty-keys">
                  {SHORTCUTS.map(([label, keys]) => (
                    <div key={label} className="editor-empty-row">
                      <span>{label}</span>
                      <kbd>{keys}</kbd>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Kept mounted while hidden, so shells and their output survive closing the panel. */}
          <div className="panel-term" style={termOpen ? undefined : { display: "none" }}>
            <div className="panel-tabs" role="tablist" aria-label="Terminals">
              {termTabs.map((t) => (
                <div key={t.key} className={`panel-tab ${t.key === activeTermKey ? "active" : ""}`}>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={t.key === activeTermKey}
                    className="panel-tab-name"
                    title={t.title ? `Started by the agent: ${t.title}` : undefined}
                    onClick={() => setActiveTermKey(t.key)}
                  >
                    {t.title ? t.title.slice(0, 28) : `Terminal${termTabs.length > 1 || t.n > 1 ? ` ${t.n}` : ""}`}
                  </button>
                  <button
                    type="button"
                    className="panel-tab-close"
                    title="Close this terminal"
                    aria-label={`Close terminal ${t.n}`}
                    onClick={() => closeTerminalTab(t.key)}
                  >
                    ×
                  </button>
                </div>
              ))}
              <button type="button" className="panel-icon-btn" title="New terminal (⌃`)" aria-label="New terminal" onClick={addTerminalTab}>+</button>
              <div className="grow" />
              <button type="button" className="panel-icon-btn" title="Hide the terminal panel (⌘J)" aria-label="Hide terminal panel" onClick={() => setTermOpen(false)}>×</button>
            </div>
            {termTabs.map((t) => (
              <TerminalPane
                key={t.key}
                cwd={desktopRoot}
                active={termOpen && t.key === activeTermKey}
                sessionId={t.id}
                onSessionId={(id) => setTermId(id, t.key)}
                autoStart={t.id == null}
                showBacklog={t.adopted}
              />
            ))}
          </div>
        </main>

        {chatOpen ? (
          <aside className="chat">
            <div className="chat-head">
              <span>Agent</span>
              <div className="grow" />
              <button
                type="button"
                className={`history-chip ${historyOpen ? "active" : ""}`}
                disabled={agentRunning}
                onClick={() => setHistoryOpen((v) => !v)}
                title="Chat history"
              >
                History
              </button>
              <button
                type="button"
                className="history-chip"
                disabled={agentRunning || !desktopRoot}
                onClick={() => startNewChat()}
                title="New chat"
              >
                New
              </button>
              {pendingEdits.length > 0 && (
                <button
                  type="button"
                  className="review-chip"
                  onClick={() => setReviewOpen(true)}
                  title="Review agent edits"
                >
                  Review {pendingEdits.length}
                </button>
              )}
              <span className="agent-mode">
                {provider === "tatai-brain"
                  ? "tatAI Brain"
                  : provider === "ollama"
                    ? "Free · Local"
                    : "OpenAI"}
              </span>
              <button onClick={() => setChatOpen(false)}><IconX style={{ width: 14, height: 14 }} /></button>
            </div>
            {historyOpen ? (
              <div className="chat-history">
                <div className="chat-history-head">
                  <strong>Agent history</strong>
                  <span>{threads.length} chats</span>
                </div>
                <div className="chat-history-list">
                  {threads.length === 0 && (
                    <div className="chat-history-empty">No chats yet for this project.</div>
                  )}
                  {threads.map((t) => (
                    <div
                      key={t.id}
                      className={`chat-history-item ${t.id === threadId ? "active" : ""}`}
                    >
                      <button
                        type="button"
                        className="chat-history-main"
                        disabled={agentRunning}
                        onClick={() => openThread(t.id)}
                      >
                        <span className="chat-history-title">{t.title}</span>
                        <span className="chat-history-meta">
                          {new Date(t.updatedAt).toLocaleString(undefined, {
                            month: "short",
                            day: "numeric",
                            hour: "2-digit",
                            minute: "2-digit",
                          })}
                          {" · "}
                          {t.messages.filter((m) => m.role === "user").length} msgs
                        </span>
                      </button>
                      <button
                        type="button"
                        className="chat-history-del"
                        disabled={agentRunning}
                        title="Delete chat"
                        onClick={() => removeThread(t.id)}
                      >
                        ×
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            ) : (
            <div className="chat-body">
              {chat.length === 0 && !agentRunning && (
                <div className="chat-welcome">
                  <div className="chat-thought">
                    <span className="chat-thought-ico" aria-hidden />
                    Thought · workspace
                  </div>
                  <h3>Hi — I&apos;m tatAI Brain</h3>
                  <p>
                    {desktopRoot
                      ? `I can see your workspace${workspaceName ? ` “${workspaceName}”` : ""}. Here’s what’s interesting:`
                      : "Open a project and I’ll map the workspace for you."}
                  </p>
                  {desktopRoot && (
                    <ul className="chat-insights">
                      {workspaceCard.insights.map((ins) => (
                        <li key={ins.title}>
                          <code>{ins.title}</code>
                          <span>{ins.detail.replace(/`([^`]+)`/g, "$1")}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                  <p className="chat-welcome-ask">What would you like to work on today?</p>
                  <div className="chat-suggestions">
                    {workspaceCard.suggestions.map((s) => (
                      <button
                        key={s.label}
                        type="button"
                        className="chat-suggestion"
                        onClick={() => applySuggestion(s.prompt)}
                      >
                        {s.label}
                      </button>
                    ))}
                  </div>
                  <p className="chat-welcome-hint">
                    Brain edits files — you Accept or Reject every change. Select code and press{" "}
                    <kbd>⌘L</kbd> to ask about it.
                  </p>
                </div>
              )}
              {chat.map((m, i) => {
                const kind =
                  m.kind ||
                  (m.role === "assistant" ? classifyAssistantMsg(m.content) : "normal");
                if (m.role === "assistant" && kind !== "normal") {
                  return (
                    <div key={i} className={`chat-notice ${kind}`}>
                      <p>{m.content}</p>
                      {kind === "limit" && (
                        <button
                          type="button"
                          className="chat-notice-cta"
                          onClick={() =>
                            void getDesktop().openExternal({ url: `${config.apiBase}/upgrade` })
                          }
                        >
                          Upgrade
                        </button>
                      )}
                      {(kind === "error" || kind === "limit") && !user && (
                        <button
                          type="button"
                          className="chat-notice-cta secondary"
                          onClick={() => setModal("login")}
                        >
                          Sign in
                        </button>
                      )}
                    </div>
                  );
                }
                const fb = msgFeedback[i];
                return (
                  <div key={i} className={`msg ${m.role}`}>
                    <div className={`bubble ${m.role}`}>
                      {m.images && m.images.length > 0 && (
                        <div className="chat-thumbs">
                          {m.images.map((img, j) => (
                            <img key={j} src={img.dataUrl} alt={img.name || "attachment"} />
                          ))}
                        </div>
                      )}
                      {m.role === "assistant" ? (
                        <div className="bubble-body">
                          <ChatMarkdown text={m.content} actions={chatActions} />
                        </div>
                      ) : (
                        <div className="bubble-body user-text">{m.content}</div>
                      )}
                      {m.context && m.context.length > 0 && (
                        <div className="msg-context">
                          {m.context.map((c) => (
                            <span key={c} className="ctx-chip static">{c}</span>
                          ))}
                        </div>
                      )}
                    </div>
                    {m.role === "assistant" && kind === "normal" && chat.some((c) => c.role === "user") && (
                      <div className="msg-actions">
                        <button
                          type="button"
                          title="Copy"
                          onClick={() => void copyMessage(m.content, i)}
                        >
                          {copiedIdx === i ? "Copied" : "Copy"}
                        </button>
                        <button
                          type="button"
                          title="Good response"
                          className={fb === "up" ? "on" : ""}
                          onClick={() =>
                            setMsgFeedback((prev) => {
                              const next = { ...prev };
                              if (next[i] === "up") delete next[i];
                              else next[i] = "up";
                              return next;
                            })
                          }
                        >
                          ▲
                        </button>
                        <button
                          type="button"
                          title="Bad response"
                          className={fb === "down" ? "on" : ""}
                          onClick={() =>
                            setMsgFeedback((prev) => {
                              const next = { ...prev };
                              if (next[i] === "down") delete next[i];
                              else next[i] = "down";
                              return next;
                            })
                          }
                        >
                          ▼
                        </button>
                        <button
                          type="button"
                          title="Share"
                          onClick={() => void shareMessage(m.content, i)}
                        >
                          Share
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
              {agentSteps.length > 0 && (
                <div className="agent-steps">
                  {agentSteps.map((s, i) => (
                    <div key={`${s.label}-${i}`} className={`agent-step ${s.phase}`}>
                      <span className="dot" />
                      {sanitizeUiLabel(s.label)}
                    </div>
                  ))}
                </div>
              )}
              {approval && (
                <div className="agent-approval" role="alertdialog" aria-label="The agent wants to run a command">
                  <p className="agent-approval-title">Run this command?</p>
                  <pre className="agent-approval-cmd">{approval.command}</pre>
                  <p className="agent-approval-note">It runs in your project folder with your permissions.</p>
                  <div className="agent-approval-actions">
                    <button className="approve" autoFocus onClick={() => void answerApproval("once")}>Run</button>
                    <button onClick={() => void answerApproval("always")}>Always run this</button>
                    <button className="deny" onClick={() => void answerApproval("deny")}>Don&apos;t run</button>
                  </div>
                </div>
              )}
              {agentRunning && !approval && (
                <div className="chat-thinking">
                  <span className="chat-thinking-dots" aria-hidden />
                  Thought · working…
                </div>
              )}
              <div ref={chatEnd} />
            </div>
            )}
            <div
              className={`chat-foot ${dragOverChat ? "drag-over" : ""}`}
              onDragOver={(e) => {
                e.preventDefault();
                setDragOverChat(true);
              }}
              onDragLeave={() => setDragOverChat(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragOverChat(false);
                if (e.dataTransfer.files?.length) void addImageFiles(e.dataTransfer.files);
              }}
            >
              {!user && !authLoading && provider !== "ollama" && (
                <div className="chat-gate">
                  <span>Sign in for Brain / OpenAI — or use Free · Local</span>
                  <button type="button" onClick={() => setModal("login")}>Sign in</button>
                </div>
              )}
              {provider === "ollama" && !ollamaRunning && (
                <div className="chat-gate local">
                  <span>Install Ollama to use free local models</span>
                  <button
                    type="button"
                    onClick={() => void getDesktop().openExternal({ url: "https://ollama.com/download" })}
                  >
                    Get Ollama
                  </button>
                </div>
              )}
              {provider === "ollama" && ollamaPulling && (
                <div className="chat-gate local">
                  <span>Downloading {ollamaPulling}… {ollamaPullStatus}</span>
                </div>
              )}
              {(agentRunning || queue.length > 0 || pendingEdits.length > 0) && (
                <div className="agent-status-panel">
                  {queue.length > 0 && (
                    <div className="agent-status-row-wrap">
                      <button
                        type="button"
                        className="agent-status-row"
                        onClick={() => setStatusOpen((s) => ({ ...s, queue: !s.queue }))}
                      >
                        <span className="chev">{statusOpen.queue ? "▾" : "▸"}</span>
                        <span>{queue.length} waiting · runs after the current task</span>
                      </button>
                      {statusOpen.queue && (
                        <div className="agent-queue-list">
                          {queue.map((q, i) => (
                            <div key={q.id} className="agent-queue-item">
                              <span title={q.text}>{i + 1}. {q.text || "Image task"}{q.labels.length ? ` · ${q.labels.join(", ")}` : ""}</span>
                              <button
                                type="button"
                                className="queue-now"
                                title="Stop the current task and run this one now"
                                onClick={() => sendQueuedNow(q.id)}
                              >
                                Send now
                              </button>
                              <button type="button" title="Edit this message" onClick={() => editQueued(q.id)}>Edit</button>
                              <button
                                type="button"
                                title="Remove from the queue"
                                aria-label="Remove from the queue"
                                onClick={() => setQueue((prev) => prev.filter((x) => x.id !== q.id))}
                              >
                                ×
                              </button>
                            </div>
                          ))}
                          <button type="button" className="linkish" onClick={clearQueue}>Clear queue</button>
                        </div>
                      )}
                    </div>
                  )}
                  <div className="files-row">
                    <button
                      type="button"
                      className="agent-status-row"
                      onClick={() => {
                        setStatusOpen((s) => ({ ...s, files: !s.files }));
                        if (pendingEdits.length) setReviewOpen(true);
                      }}
                    >
                      <span className="chev">{statusOpen.files ? "▾" : "▸"}</span>
                      <span>
                        {pendingEdits.length || (agentRunning ? "…" : 0)} File
                        {(pendingEdits.length || 0) === 1 ? "" : "s"}
                      </span>
                    </button>
                    <div className="files-row-actions">
                      {agentRunning && (
                        <button type="button" className="stop-link" onClick={() => void stopAgent()} title="Stop">
                          Stop ⌃C
                        </button>
                      )}
                      {pendingEdits.length > 0 && (
                        <button
                          type="button"
                          className="review-btn"
                          onClick={() => setReviewOpen(true)}
                        >
                          Review
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              )}

              {chatImages.length > 0 && (
                <div className="chat-attach-row">
                  {chatImages.map((img, i) => (
                    <div key={i} className="chat-attach">
                      <img src={img.dataUrl} alt="" />
                      <button
                        type="button"
                        onClick={() => setChatImages((prev) => prev.filter((_, j) => j !== i))}
                      >
                        ×
                      </button>
                    </div>
                  ))}
                </div>
              )}
              <input
                ref={imageInputRef}
                type="file"
                accept="image/*"
                multiple
                hidden
                onChange={(e) => {
                  if (e.target.files?.length) void addImageFiles(e.target.files);
                  e.target.value = "";
                }}
              />

              <div className="composer-box">
                {((active && openTabs.includes(active.path)) || chatContext.length > 0) && (
                  <div className="composer-context">
                    {active && openTabs.includes(active.path) && (
                      <button
                        type="button"
                        className={`ctx-chip ${includeActiveFile ? "" : "off"}`}
                        title={includeActiveFile ? "Active file is sent as context — click to exclude" : "Click to include the active file"}
                        onClick={() => setIncludeActiveFile((v) => !v)}
                      >
                        <span className="ctx-at">@</span>
                        {active.name}
                        {!includeActiveFile && <span className="ctx-off-label">off</span>}
                      </button>
                    )}
                    {chatContext.map((c) => (
                      <span key={c.id} className="ctx-chip sel" title={c.code.slice(0, 400)}>
                        <button type="button" className="ctx-open" onClick={() => void openFilePath(c.path, c.startLine)}>
                          {c.label}
                        </button>
                        <button
                          type="button"
                          className="ctx-x"
                          title="Remove"
                          onClick={() => setChatContext((prev) => prev.filter((x) => x.id !== c.id))}
                        >
                          ×
                        </button>
                      </span>
                    ))}
                    {chatContext.length === 0 && <span className="ctx-hint">⌘L adds selected code</span>}
                  </div>
                )}
                <textarea
                  ref={composerRef}
                  rows={2}
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  onPaste={(e) => {
                    const items = e.clipboardData?.items;
                    if (!items) return;
                    const files: File[] = [];
                    for (const item of items) {
                      if (item.type.startsWith("image/")) {
                        const f = item.getAsFile();
                        if (f) files.push(f);
                      }
                    }
                    if (files.length) {
                      e.preventDefault();
                      void addImageFiles(files);
                    }
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      submitAgentInput();
                    } else if (e.key === "Escape") {
                      composerRef.current?.blur();
                      editorRef.current?.focus();
                    } else if (e.key === "Backspace" && !input && chatContext.length) {
                      setChatContext((prev) => prev.slice(0, -1));
                    }
                  }}
                  placeholder={
                    provider === "ollama"
                      ? agentRunning
                        ? "Add a follow-up…"
                        : "Free local agent — no login needed…"
                      : !user
                        ? "Plan, build, ask…"
                        : agentRunning
                          ? "Add a follow-up…"
                          : "Plan, build, ask — drop or paste an image…"
                  }
                  disabled={provider !== "ollama" && !user && !authLoading}
                />
                <div className="composer-toolbar">
                  <div className="composer-left">
                    <select
                      className="composer-pill"
                      value={provider}
                      disabled={agentRunning}
                      onChange={(e) => {
                        const next = e.target.value as AgentProvider;
                        setProvider(next);
                        if (next === "ollama") void refreshOllama();
                      }}
                      title="Agent mode"
                    >
                      <option value="ollama">Free · Local</option>
                      <option value="tatai-brain">∞ Agent · Brain</option>
                      <option value="openai">∞ Agent · OpenAI</option>
                    </select>
                    {provider === "openai" ? (
                      <select
                        className="composer-pill muted"
                        value={model}
                        disabled={agentRunning}
                        onChange={(e) => {
                          const next = e.target.value;
                          const meta = MODELS.find((m) => m.id === next);
                          if (meta?.pro && !isPro) {
                            setStatus("Orion is Pro — upgrade at tatai.cloud/upgrade");
                            void getDesktop().openExternal({ url: `${config.apiBase}/upgrade` });
                            return;
                          }
                          setModel(next);
                        }}
                      >
                        {MODELS.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.label}{m.pro ? " · Pro" : ""}
                          </option>
                        ))}
                      </select>
                    ) : provider === "ollama" ? (
                      <>
                        <select
                          className="composer-pill muted"
                          value={localModel}
                          disabled={agentRunning || !!ollamaPulling}
                          onChange={(e) => setLocalModel(e.target.value)}
                          title="Free local model"
                        >
                          {localCatalog.map((m) => (
                            <option key={m.id} value={m.id}>
                              {m.recommended ? "★ " : ""}
                              {m.label}
                              {m.installed ? "" : " · not installed"}
                              {m.coding ? " · code" : ""}
                            </option>
                          ))}
                        </select>
                        <button
                          type="button"
                          className="composer-pill pull-btn"
                          disabled={!!ollamaPulling || agentRunning}
                          title="Download this free model via Ollama"
                          onClick={() => void pullLocalModel(localModel)}
                        >
                          {ollamaPulling === localModel ? "…" : localCatalog.find((m) => m.id === localModel)?.installed ? "Re-pull" : "Pull"}
                        </button>
                      </>
                    ) : (
                      <span className="composer-pill muted">Auto</span>
                    )}
                  </div>
                  <div className="composer-right">
                    {agentRunning && <span className="composer-spinner" aria-hidden />}
                    <button
                      type="button"
                      className="composer-icon"
                      onClick={() => imageInputRef.current?.click()}
                      title="Attach image"
                    >
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
                        <path d="M21.4 11.6l-8.5 8.5a5 5 0 01-7.1-7.1l9.2-9.2a3.2 3.2 0 014.5 4.5l-9.2 9.2a1.4 1.4 0 01-2-2l8.1-8.1" />
                      </svg>
                    </button>
                    {agentRunning ? (
                      <button
                        type="button"
                        className="composer-stop"
                        onClick={() => void stopAgent()}
                        title="Stop"
                      >
                        <span />
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="send"
                        disabled={sending || (!input.trim() && !chatImages.length)}
                        onClick={() => submitAgentInput()}
                        title="Send"
                      >
                        <IconSend style={{ width: 15, height: 15 }} />
                      </button>
                    )}
                  </div>
                </div>
              </div>
            </div>
          </aside>
        ) : null}
      </div>

      <div className="footer">
        {gitInfo?.isRepo ? (
          <span className="footer-item" title={`${gitInfo.changed ?? 0} changed files`}>
            <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" style={{ marginRight: 4 }}>
              <circle cx="6" cy="5" r="2.2" /><circle cx="6" cy="19" r="2.2" /><circle cx="18" cy="8" r="2.2" />
              <path d="M6 7.2v9.6M18 10.2c0 4-6 3.5-11 7" />
            </svg>
            {gitInfo.branch}
            {gitInfo.changed ? "*" : ""}
            {gitInfo.ahead ? ` ↑${gitInfo.ahead}` : ""}
            {gitInfo.behind ? ` ↓${gitInfo.behind}` : ""}
          </span>
        ) : (
          <span className="footer-item muted">No git</span>
        )}
        {gitInfo?.isRepo && (gitInfo.changed ?? 0) > 0 && (
          <span className="footer-item muted">{gitInfo.changed} changed</span>
        )}
        {dirtyCount > 0 && (
          <button type="button" className="footer-item unsaved" onClick={() => void saveAll()} title="Save all">
            {dirtyCount} unsaved
          </button>
        )}
        <div className="grow" />
        {active && openTabs.includes(active.path) && (
          <button type="button" className="footer-item" onClick={() => openPalette(":")} title="Go to line">
            Ln {cursor.line}, Col {cursor.col}
            {cursor.selected ? ` (${cursor.selected} selected)` : ""}
          </button>
        )}
        <span className="footer-item">
          {LANG_LABEL[langFromName(active?.name || "")] || langFromName(active?.name || "")}
        </span>
        <span className="footer-item">UTF-8</span>
        <button
          type="button"
          className={`footer-item ${autocomplete && completionBackend ? "" : "muted"}`}
          onClick={toggleAutocomplete}
          title={
            !autocomplete
              ? "Autocomplete is off. Click to turn it on."
              : completionBackend === "ollama"
                ? `Autocomplete runs on this Mac (${localModel}). Tab accepts. Click to turn off.`
                : completionBackend === "cloud"
                  ? "Autocomplete is on. Tab accepts a suggestion. Click to turn off."
                  : "Autocomplete needs you to sign in, or Ollama running with Free · Local selected."
          }
        >
          {!autocomplete ? "Autocomplete off" : completionBackend ? "Autocomplete" : "Autocomplete: sign in"}
        </button>
        <button type="button" className="footer-item" onClick={() => openPalette(">")} title="Command palette (⇧⌘P)">
          ⇧⌘P
        </button>
        {pendingEdits.length > 0 ? (
          <button
            type="button"
            className="footer-item review-link"
            onClick={() => setReviewOpen(true)}
          >
            {pendingEdits.length} pending · Review
          </button>
        ) : (
          <span className="footer-item" style={{ color: "#7dd3fc" }}>
            {provider === "ollama" ? `Local · ${localModel}` : provider === "openai" ? MODELS.find((m) => m.id === model)?.label || "OpenAI" : "tatAI Brain"}
          </span>
        )}
      </div>

      <CommandPalette
        open={paletteOpen}
        picks={palettePicks}
        initialQuery={paletteQuery}
        files={filePaths}
        recentFiles={recentFiles}
        commands={paletteCommands}
        onOpenFile={(p) => void openFilePath(p)}
        onGoToLine={(ln) => {
          const here = currentLocation();
          if (here) navBackRef.current = [...navBackRef.current, here].slice(-50);
          revealLine(ln);
        }}
        onClose={() => {
          setPaletteOpen(false);
          setPalettePicks(null);
        }}
      />
      {modalEl()}
      <LoginModal
        auth={auth}
        open={modal === "login"}
        onClose={() => setModal(null)}
        onSuccess={() => {
          if (auth.currentUser) void refreshProfile(auth.currentUser);
          setStatus("Signed in — Agent & models unlocked");
        }}
      />
      {user && (
        <AccountPanel
          open={accountOpen}
          user={user}
          profile={profile}
          onClose={() => setAccountOpen(false)}
          onRefresh={async () => {
            if (auth.currentUser) await refreshProfile(auth.currentUser);
          }}
          onOpenExternal={(url) => {
            void getDesktop().openExternal({ url });
          }}
          onSignOut={() => {
            setAccountOpen(false);
            void signOut(auth);
          }}
        />
      )}
      {busy && <div className="busy"><div className="spinner" /></div>}
    </div>
  );

  function modalEl() {
    if (!modal || modal === "login") return null;
    return (
      <div className="modal-backdrop" onClick={() => setModal(null)}>
        <div className="modal" onClick={(e) => e.stopPropagation()}>
          {modal === "clone" && (
            <>
              <h2>Clone repository</h2>
              <p>Paste a Git HTTPS or SSH URL.</p>
              <input autoFocus value={cloneUrl} onChange={(e) => setCloneUrl(e.target.value)} placeholder="https://github.com/org/repo.git" onKeyDown={(e) => e.key === "Enter" && void submitClone()} />
              <div className="modal-actions">
                <button className="cancel" onClick={() => setModal(null)}>Cancel</button>
                <button className="btn-sky" disabled={busy || !cloneUrl.trim()} onClick={() => void submitClone()}>{busy ? "Cloning…" : "Clone"}</button>
              </div>
            </>
          )}
          {modal === "ssh" && (
            <>
              <h2>Connect via SSH</h2>
              <p>Uses your local SSH keys — user@host</p>
              <input autoFocus value={sshTarget} onChange={(e) => setSshTarget(e.target.value)} placeholder="user@example.com" />
              <input value={sshPort} onChange={(e) => setSshPort(e.target.value)} placeholder="Port" style={{ width: 100 }} />
              <div className="modal-actions">
                <button className="cancel" onClick={() => setModal(null)}>Cancel</button>
                <button className="btn-sky" disabled={!sshTarget.trim()} onClick={() => void submitSsh()}>Connect</button>
              </div>
            </>
          )}
        </div>
      </div>
    );
  }
}

