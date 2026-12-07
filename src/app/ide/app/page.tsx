"use client";

import {
  useCallback, useEffect, useMemo, useRef, useState,
  type ComponentType, type ReactNode,
} from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import Image from "next/image";
import {
  FolderOpen, FileCode2, Plus, Save, Send, LogIn, Crown,
  ChevronRight, Sparkles, X, Loader2, PanelLeft, Play, Terminal,
  Globe, Monitor,
} from "lucide-react";

function GitHubGlyph({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden>
      <path d="M12 2C6.477 2 2 6.584 2 12.253c0 4.53 2.865 8.37 6.839 9.723.5.094.682-.222.682-.482 0-.237-.009-.866-.014-1.7-2.782.62-3.369-1.38-3.369-1.38-.454-1.18-1.11-1.495-1.11-1.495-.908-.636.069-.623.069-.623 1.004.072 1.532 1.057 1.532 1.057.892 1.566 2.341 1.114 2.91.852.092-.662.35-1.114.636-1.37-2.22-.259-4.555-1.142-4.555-5.084 0-1.122.39-2.04 1.029-2.76-.103-.26-.446-1.302.098-2.714 0 0 .84-.276 2.75 1.051A9.35 9.35 0 0 1 12 6.84c.85.004 1.705.118 2.504.346 1.909-1.327 2.747-1.051 2.747-1.051.546 1.412.203 2.454.1 2.714.64.72 1.028 1.638 1.028 2.76 0 3.952-2.339 4.822-4.566 5.076.359.317.679.943.679 1.902 0 1.372-.012 2.477-.012 2.814 0 .263.18.58.688.481A10.02 10.02 0 0 0 22 12.253C22 6.584 17.523 2 12 2Z" />
    </svg>
  );
}
import { useAuth } from "@/context/AuthContext";
import { WelcomeScreen } from "@/components/ide/WelcomeScreen";
import {
  type IdeFile,
  type ChatMsg,
  type RecentProject,
  getDesktop,
  langFromName,
  loadRecents,
  pushRecent,
} from "@/components/ide/types";

const Monaco = dynamic(() => import("@monaco-editor/react"), {
  ssr: false,
  loading: () => (
    <div className="h-full flex items-center justify-center text-white/30 text-sm">Loading editor…</div>
  ),
});

const MODELS = [
  { id: "gpt-4o-mini", label: "Flash", pro: false },
  { id: "gpt-4o", label: "Nova", pro: false },
  { id: "o4-mini", label: "Orion", pro: true },
];

type ModalKind = null | "clone" | "ssh";

export default function IdeAppPage() {
  const { user, setShowLogin, loading: authLoading } = useAuth();
  const [workspaceOpen, setWorkspaceOpen] = useState(false);
  const [workspaceName, setWorkspaceName] = useState("");
  const [files, setFiles] = useState<IdeFile[]>([]);
  const [activePath, setActivePath] = useState("");
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [chatOpen, setChatOpen] = useState(true);
  const [termOpen, setTermOpen] = useState(false);
  const [termOut, setTermOut] = useState("");
  const [termId, setTermId] = useState<number | null>(null);
  const [termInput, setTermInput] = useState("");
  const [model, setModel] = useState("gpt-4o");
  const [chat, setChat] = useState<ChatMsg[]>([
    { role: "assistant", content: "I'm tatAI in your IDE. Open a project and ask me to explain, refactor, or fix code." },
  ]);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [status, setStatus] = useState("");
  const [desktopRoot, setDesktopRoot] = useState<string | null>(null);
  const [recents, setRecents] = useState<RecentProject[]>([]);
  const [modal, setModal] = useState<ModalKind>(null);
  const [cloneUrl, setCloneUrl] = useState("");
  const [sshTarget, setSshTarget] = useState("");
  const [sshPort, setSshPort] = useState("22");
  const [busy, setBusy] = useState(false);
  const dirHandleRef = useRef<FileSystemDirectoryHandle | null>(null);
  const chatEndRef = useRef<HTMLDivElement>(null);
  const termEndRef = useRef<HTMLDivElement>(null);
  const openFolderRef = useRef<() => Promise<void>>(async () => {});
  const saveActiveRef = useRef<() => Promise<void>>(async () => {});
  const runActiveRef = useRef<() => Promise<void>>(async () => {});
  const startTermRef = useRef<() => Promise<void>>(async () => {});

  const isDesktop = !!getDesktop();
  const active = useMemo(
    () => files.find((f) => f.path === activePath) ?? files[0],
    [files, activePath]
  );

  useEffect(() => {
    setRecents(loadRecents());
  }, []);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [chat, sending]);

  useEffect(() => {
    termEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [termOut]);

  useEffect(() => {
    const desktop = getDesktop();
    if (!desktop) return;
    const offData = desktop.onTermData?.(({ data }) => {
      setTermOut((t) => t + data);
    });
    const offExit = desktop.onTermExit?.(({ code }) => {
      setTermOut((t) => t + `\n[exit ${code}]\n`);
      setTermId(null);
    });
    return () => {
      offData?.();
      offExit?.();
    };
  }, []);

  const rememberWorkspace = useCallback((root: string, name: string) => {
    setRecents(pushRecent({ root, name, openedAt: Date.now() }));
  }, []);

  const applyWorkspace = useCallback(
    (root: string | null, name: string, loaded: IdeFile[]) => {
      setDesktopRoot(root);
      setWorkspaceName(name);
      setFiles(loaded);
      setActivePath(loaded[0]?.path ?? "");
      setWorkspaceOpen(true);
      setTermOpen(false);
      setTermOut("");
      if (root) rememberWorkspace(root, name);
      setStatus(`${name} · ${loaded.length} files`);
    },
    [rememberWorkspace]
  );

  const updateActiveContent = useCallback((content: string) => {
    setFiles((prev) =>
      prev.map((f) => (f.path === activePath ? { ...f, content } : f))
    );
  }, [activePath]);

  const openFolder = useCallback(async () => {
    const desktop = getDesktop();
    if (desktop) {
      try {
        setBusy(true);
        const result = await desktop.openFolder();
        if (result.canceled) return;
        const loaded = result.files ?? [];
        if (loaded.length === 0) {
          setStatus("No readable source files found.");
          return;
        }
        dirHandleRef.current = null;
        applyWorkspace(result.root ?? null, result.name ?? "project", loaded);
      } catch {
        setStatus("Could not open folder.");
      } finally {
        setBusy(false);
      }
      return;
    }

    // @ts-expect-error File System Access API
    if (!window.showDirectoryPicker) {
      setStatus("Use Chrome, Edge, or the Mac app to open folders.");
      return;
    }
    try {
      // @ts-expect-error experimental
      const dir: FileSystemDirectoryHandle = await window.showDirectoryPicker();
      dirHandleRef.current = dir;
      const loaded: IdeFile[] = [];
      async function walk(handle: FileSystemDirectoryHandle, prefix = "") {
        // @ts-expect-error async iterator
        for await (const [name, entry] of handle.entries()) {
          if (name.startsWith(".") || name === "node_modules" || name === "dist" || name === ".git") continue;
          const path = prefix ? `${prefix}/${name}` : name;
          if (entry.kind === "file") {
            if (loaded.length >= 120) continue;
            const file = await entry.getFile();
            if (file.size > 400_000) continue;
            loaded.push({ path, name, content: await file.text(), language: langFromName(name) });
          } else if (entry.kind === "directory") {
            await walk(entry, path);
          }
        }
      }
      await walk(dir);
      if (!loaded.length) {
        setStatus("No readable source files found.");
        return;
      }
      applyWorkspace(null, dir.name, loaded);
    } catch (e: unknown) {
      if ((e as { name?: string })?.name !== "AbortError") setStatus("Could not open folder.");
    }
  }, [applyWorkspace]);

  const openRecent = useCallback(async (p: RecentProject) => {
    const desktop = getDesktop();
    if (!desktop) {
      setStatus("Re-open recent projects from the Mac app.");
      return;
    }
    setBusy(true);
    try {
      const result = await desktop.openPath({ root: p.root });
      if (result.canceled || result.error) {
        setStatus("Project not found — pick it again with Open project.");
        return;
      }
      applyWorkspace(result.root ?? p.root, result.name ?? p.name, result.files ?? []);
    } finally {
      setBusy(false);
    }
  }, [applyWorkspace]);

  const saveActive = useCallback(async () => {
    if (!active) return;
    const desktop = getDesktop();
    if (desktop && desktopRoot) {
      try {
        const result = await desktop.saveFile({
          root: desktopRoot,
          relativePath: active.path,
          content: active.content,
        });
        setStatus(result.ok ? `Saved ${active.path}` : "Save failed.");
      } catch {
        setStatus("Save failed.");
      }
      return;
    }
    if (!dirHandleRef.current) {
      const blob = new Blob([active.content], { type: "text/plain" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = active.name;
      a.click();
      URL.revokeObjectURL(url);
      setStatus("Downloaded file (open a folder for in-place save).");
      return;
    }
    try {
      const parts = active.path.split("/");
      let dir = dirHandleRef.current;
      for (let i = 0; i < parts.length - 1; i++) {
        dir = await dir.getDirectoryHandle(parts[i]);
      }
      const fh = await dir.getFileHandle(parts[parts.length - 1], { create: true });
      const writable = await fh.createWritable();
      await writable.write(active.content);
      await writable.close();
      setStatus(`Saved ${active.path}`);
    } catch {
      setStatus("Save failed.");
    }
  }, [active, desktopRoot]);

  const newUntitled = useCallback(async () => {
    const name = `untitled-${files.length + 1}.ts`;
    const f: IdeFile = { path: name, name, language: "typescript", content: "// new file\n" };
    const desktop = getDesktop();
    if (desktop && desktopRoot) {
      try {
        const result = await desktop.createFile({
          root: desktopRoot,
          relativePath: name,
          content: f.content,
        });
        if (result.ok && result.file) {
          setFiles((p) => [...p, result.file!]);
          setActivePath(result.file.path);
          return;
        }
      } catch {
        /* fallthrough */
      }
    }
    setFiles((p) => [...p, f]);
    setActivePath(name);
  }, [desktopRoot, files.length]);

  const startShell = useCallback(async () => {
    const desktop = getDesktop();
    if (!desktop) {
      setStatus("Terminal requires the Mac app.");
      return;
    }
    setTermOpen(true);
    setTermOut((t) => t + (t ? "\n" : "") + "$ zsh\n");
    const result = await desktop.startShell({ cwd: desktopRoot ?? undefined });
    if (result.ok && result.id != null) setTermId(result.id);
  }, [desktopRoot]);

  const runActive = useCallback(async () => {
    if (!active) return;
    const desktop = getDesktop();
    if (!desktop || !desktopRoot) {
      setStatus("Run requires the Mac app with an opened folder.");
      return;
    }
    await saveActive();
    setTermOpen(true);
    setTermOut((t) => t + (t ? "\n" : "") + `$ run ${active.path}\n`);
    const result = await desktop.runFile({
      root: desktopRoot,
      relativePath: active.path,
    });
    if (result.ok && result.id != null) setTermId(result.id);
    else setTermOut((t) => t + (result.error || "Run failed") + "\n");
  }, [active, desktopRoot, saveActive]);

  const submitClone = useCallback(async () => {
    const desktop = getDesktop();
    if (!desktop) {
      setStatus("Clone requires the Mac app.");
      setModal(null);
      return;
    }
    if (!cloneUrl.trim()) return;
    setBusy(true);
    try {
      const result = await desktop.cloneRepo({ url: cloneUrl.trim() });
      if (!result.ok) {
        setStatus(result.error === "canceled" ? "" : `Clone failed: ${result.error}`);
        return;
      }
      setModal(null);
      setCloneUrl("");
      applyWorkspace(result.root ?? null, result.name ?? "repo", result.files ?? []);
    } finally {
      setBusy(false);
    }
  }, [applyWorkspace, cloneUrl]);

  const submitSsh = useCallback(async () => {
    const desktop = getDesktop();
    if (!desktop) {
      setStatus("SSH requires the Mac app.");
      setModal(null);
      return;
    }
    if (!sshTarget.trim()) return;
    setModal(null);
    setWorkspaceOpen(true);
    setTermOpen(true);
    setChatOpen(false);
    setTermOut(`$ ssh ${sshTarget.trim()}\n`);
    const result = await desktop.startSsh({
      target: sshTarget.trim(),
      port: sshPort !== "22" ? sshPort : undefined,
    });
    if (result.ok && result.id != null) {
      setTermId(result.id);
      setStatus(`SSH → ${sshTarget.trim()}`);
    } else {
      setTermOut((t) => t + (result.error || "SSH failed") + "\n");
    }
  }, [sshPort, sshTarget]);

  const connectGithub = useCallback(async () => {
    const url = "https://github.com/login";
    const desktop = getDesktop();
    if (desktop) await desktop.openExternal({ url });
    else window.open(url, "_blank");
    setStatus("Sign in on GitHub, then use Clone repo with your repo URL.");
  }, []);

  const sendTermLine = useCallback(async () => {
    const desktop = getDesktop();
    if (!desktop || termId == null) return;
    const line = termInput.endsWith("\n") ? termInput : termInput + "\n";
    setTermOut((t) => t + termInput + "\n");
    setTermInput("");
    await desktop.termWrite({ id: termId, data: line });
  }, [termId, termInput]);

  openFolderRef.current = openFolder;
  saveActiveRef.current = saveActive;
  runActiveRef.current = runActive;
  startTermRef.current = startShell;

  useEffect(() => {
    const desktop = getDesktop();
    if (!desktop) return;
    const offs = [
      desktop.onMenuOpenFolder?.(() => void openFolderRef.current()),
      desktop.onMenuSave?.(() => void saveActiveRef.current()),
      desktop.onMenuRun?.(() => void runActiveRef.current()),
      desktop.onMenuTerminal?.(() => void startTermRef.current()),
    ];
    return () => offs.forEach((off) => off?.());
  }, []);

  async function sendChat() {
    const text = input.trim();
    if (!text || sending) return;
    if (!user) {
      setShowLogin(true);
      return;
    }
    const context = active
      ? `\n\n--- Current file: ${active.path} ---\n\`\`\`${active.language}\n${active.content.slice(0, 12000)}\n\`\`\``
      : "";
    const userMsg = text + context;
    setInput("");
    setChat((c) => [...c, { role: "user", content: text }]);
    setSending(true);
    try {
      const idToken = await user.getIdToken();
      const history = [
        ...chat.map((m) => ({ role: m.role, parts: [{ type: "text", text: m.content }] })),
        { role: "user", parts: [{ type: "text", text: userMsg }] },
      ];
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({ messages: history, model, textStream: true }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        if (err?.code === "free_limit_reached" || res.status === 429) {
          setChat((c) => [
            ...c,
            { role: "assistant", content: "Free limit reached. Upgrade to Pro for unlimited IDE help." },
          ]);
          return;
        }
        throw new Error("chat_failed");
      }
      const reader = res.body?.getReader();
      const decoder = new TextDecoder();
      let assistant = "";
      setChat((c) => [...c, { role: "assistant", content: "" }]);
      if (reader) {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          assistant += decoder.decode(value, { stream: true });
          const snapshot = assistant;
          setChat((c) => {
            const copy = [...c];
            copy[copy.length - 1] = { role: "assistant", content: snapshot };
            return copy;
          });
        }
      }
    } catch {
      setChat((c) => [
        ...c,
        { role: "assistant", content: "Something went wrong. Check your connection and try again." },
      ]);
    } finally {
      setSending(false);
    }
  }

  if (!workspaceOpen) {
    return (
      <>
        <WelcomeScreen
          isDesktop={isDesktop}
          userLabel={user?.email}
          recents={recents}
          onOpen={() => void openFolder()}
          onClone={() => setModal("clone")}
          onSsh={() => setModal("ssh")}
          onGithub={() => void connectGithub()}
          onOpenRecent={(p) => void openRecent(p)}
          onSignIn={() => setShowLogin(true)}
        />
        {modal && (
          <Modal
            title={modal === "clone" ? "Clone repository" : "Connect via SSH"}
            onClose={() => setModal(null)}
          >
            {modal === "clone" ? (
              <div className="space-y-3">
                <p className="text-[12px] text-white/45">Paste a Git URL (HTTPS or SSH).</p>
                <input
                  value={cloneUrl}
                  onChange={(e) => setCloneUrl(e.target.value)}
                  placeholder="https://github.com/org/repo.git"
                  className="w-full rounded-lg bg-white/[0.05] border border-white/10 px-3 py-2 text-sm text-white outline-none focus:border-sky-500/40"
                  autoFocus
                  onKeyDown={(e) => e.key === "Enter" && void submitClone()}
                />
                <div className="flex justify-end gap-2">
                  <button type="button" onClick={() => setModal(null)} className="px-3 py-1.5 text-xs text-white/50">Cancel</button>
                  <button
                    type="button"
                    disabled={busy || !cloneUrl.trim()}
                    onClick={() => void submitClone()}
                    className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-sky-600 hover:bg-sky-500 disabled:opacity-40"
                  >
                    {busy ? "Cloning…" : "Clone"}
                  </button>
                </div>
              </div>
            ) : (
              <div className="space-y-3">
                <p className="text-[12px] text-white/45">user@host — uses your local SSH keys.</p>
                <input
                  value={sshTarget}
                  onChange={(e) => setSshTarget(e.target.value)}
                  placeholder="user@example.com"
                  className="w-full rounded-lg bg-white/[0.05] border border-white/10 px-3 py-2 text-sm text-white outline-none focus:border-sky-500/40"
                  autoFocus
                />
                <input
                  value={sshPort}
                  onChange={(e) => setSshPort(e.target.value)}
                  placeholder="Port"
                  className="w-28 rounded-lg bg-white/[0.05] border border-white/10 px-3 py-2 text-sm text-white outline-none focus:border-sky-500/40"
                />
                <div className="flex justify-end gap-2">
                  <button type="button" onClick={() => setModal(null)} className="px-3 py-1.5 text-xs text-white/50">Cancel</button>
                  <button
                    type="button"
                    disabled={!sshTarget.trim()}
                    onClick={() => void submitSsh()}
                    className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-sky-600 hover:bg-sky-500 disabled:opacity-40"
                  >
                    Connect
                  </button>
                </div>
              </div>
            )}
          </Modal>
        )}
        {busy && (
          <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/40">
            <Loader2 className="w-6 h-6 animate-spin text-sky-400" />
          </div>
        )}
      </>
    );
  }

  return (
    <div className="h-[100dvh] bg-[#0b0f14] text-white flex flex-col overflow-hidden">
      <header className="h-11 shrink-0 border-b border-white/[0.06] bg-[#0e1218] flex items-center px-2.5 gap-1.5 pl-[76px]">
        <button
          onClick={() => setSidebarOpen((v) => !v)}
          className="p-1.5 rounded-md hover:bg-white/[0.06] text-white/45"
          title="Files"
          type="button"
        >
          <PanelLeft className="w-4 h-4" />
        </button>
        <button
          type="button"
          onClick={() => {
            setWorkspaceOpen(false);
            setStatus("");
          }}
          className="flex items-center gap-2 mr-1 px-1.5 py-1 rounded-md hover:bg-white/[0.04]"
        >
          <Image src="/ide-icon-512.png" alt="" width={18} height={18} className="rounded-[5px]" />
          <span className="text-[12px] font-medium text-white/70 hidden sm:inline truncate max-w-[120px]">
            {workspaceName || "tatAI Code"}
          </span>
        </button>

        <div className="flex items-center gap-0.5">
          <ToolBtn icon={FolderOpen} label="Open" onClick={() => void openFolder()} />
          <ToolBtn icon={Plus} label="New" onClick={() => void newUntitled()} />
          <ToolBtn icon={Save} label="Save" onClick={() => void saveActive()} />
          <ToolBtn icon={Play} label="Run" onClick={() => void runActive()} accent />
          <ToolBtn icon={Terminal} label="Term" onClick={() => void startShell()} />
          <ToolBtn icon={Globe} label="Clone" onClick={() => setModal("clone")} />
          <ToolBtn icon={Monitor} label="SSH" onClick={() => setModal("ssh")} />
          <ToolBtn icon={GitHubGlyph} label="GitHub" onClick={() => void connectGithub()} />
        </div>

        <div className="flex-1" />

        <select
          value={model}
          onChange={(e) => setModel(e.target.value)}
          className="bg-white/[0.04] border border-white/10 rounded-md text-[11px] px-2 py-1 text-white/75 outline-none"
        >
          {MODELS.map((m) => (
            <option key={m.id} value={m.id} className="bg-[#151518]">
              {m.label}{m.pro ? " (Pro)" : ""}
            </option>
          ))}
        </select>

        {authLoading ? (
          <div className="w-16 h-6 rounded-md bg-white/[0.06] animate-pulse" />
        ) : user ? (
          <div className="text-[11px] text-white/40 px-2 truncate max-w-[120px]">{user.email}</div>
        ) : (
          <button
            type="button"
            onClick={() => setShowLogin(true)}
            className="px-2.5 py-1 rounded-md text-[11px] font-semibold bg-sky-600 hover:bg-sky-500 flex items-center gap-1"
          >
            <LogIn className="w-3 h-3" /> Sign in
          </button>
        )}
        <Link href="/upgrade" className="p-1.5 rounded-md text-amber-400/70 hover:bg-white/[0.06]" title="Pro">
          <Crown className="w-3.5 h-3.5" />
        </Link>
      </header>

      {status && (
        <div className="px-3 py-1 text-[11px] text-sky-100/70 bg-sky-500/10 border-b border-sky-500/15 flex justify-between">
          <span>{status}</span>
          <button type="button" onClick={() => setStatus("")}><X className="w-3 h-3" /></button>
        </div>
      )}

      <div className="flex-1 flex min-h-0">
        {sidebarOpen && (
          <aside className="w-52 shrink-0 border-r border-white/[0.06] bg-[#0c1016] overflow-y-auto">
            <p className="px-3 py-2 text-[10px] uppercase tracking-wider text-white/25">Explorer</p>
            {files.map((f) => (
              <button
                key={f.path}
                type="button"
                onClick={() => setActivePath(f.path)}
                className={`w-full text-left px-3 py-1.5 text-[11px] font-mono truncate flex items-center gap-1.5 ${
                  f.path === activePath
                    ? "bg-sky-500/15 text-sky-100"
                    : "text-white/45 hover:bg-white/[0.03]"
                }`}
              >
                <FileCode2 className="w-3 h-3 shrink-0 opacity-50" />
                {f.path}
              </button>
            ))}
          </aside>
        )}

        <main className="flex-1 min-w-0 flex flex-col">
          <div className="h-8 border-b border-white/[0.05] flex items-center px-3 gap-2 text-[11px] text-white/35 bg-[#0e1218]">
            <ChevronRight className="w-3 h-3" />
            <span className="font-mono text-white/65">{active?.path || "—"}</span>
          </div>
          <div className="flex-1 min-h-0">
            {active ? (
              <Monaco
                height="100%"
                theme="vs-dark"
                language={active.language}
                value={active.content}
                onChange={(v) => updateActiveContent(v ?? "")}
                options={{
                  fontSize: 13,
                  fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
                  minimap: { enabled: false },
                  padding: { top: 12 },
                  scrollBeyondLastLine: false,
                  automaticLayout: true,
                  tabSize: 2,
                }}
              />
            ) : (
              <div className="h-full flex items-center justify-center text-white/25 text-sm">
                No file open — use Terminal / SSH or open a project
              </div>
            )}
          </div>

          {termOpen && (
            <div className="h-44 shrink-0 border-t border-white/[0.08] bg-[#080b10] flex flex-col">
              <div className="h-7 px-3 flex items-center justify-between border-b border-white/[0.05]">
                <span className="text-[10px] uppercase tracking-wider text-white/30 flex items-center gap-1.5">
                  <Terminal className="w-3 h-3" /> Terminal
                </span>
                <button type="button" onClick={() => setTermOpen(false)} className="text-white/30 hover:text-white/60">
                  <X className="w-3 h-3" />
                </button>
              </div>
              <div className="flex-1 overflow-y-auto px-3 py-2 font-mono text-[11px] text-emerald-100/80 whitespace-pre-wrap">
                {termOut || "Ready."}
                <div ref={termEndRef} />
              </div>
              <div className="flex border-t border-white/[0.05]">
                <span className="px-2 py-1.5 text-[11px] text-white/25 font-mono">$</span>
                <input
                  value={termInput}
                  onChange={(e) => setTermInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void sendTermLine();
                  }}
                  disabled={termId == null}
                  placeholder={termId == null ? "Session ended" : "Type command…"}
                  className="flex-1 bg-transparent text-[11px] font-mono text-white/80 outline-none py-1.5 pr-3 placeholder:text-white/20"
                />
              </div>
            </div>
          )}
        </main>

        {chatOpen ? (
          <aside className="w-80 shrink-0 border-l border-white/[0.06] bg-[#0c1016] flex flex-col">
            <div className="h-8 px-3 border-b border-white/[0.05] flex items-center justify-between">
              <span className="text-[11px] font-semibold text-sky-200/90 flex items-center gap-1.5">
                <Sparkles className="w-3.5 h-3.5" /> tatAI
              </span>
              <button type="button" onClick={() => setChatOpen(false)} className="text-white/30 hover:text-white/60">
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-3 space-y-2.5">
              {chat.map((m, i) => (
                <div
                  key={i}
                  className={`text-[12px] leading-relaxed rounded-lg px-3 py-2 whitespace-pre-wrap ${
                    m.role === "user"
                      ? "bg-sky-600/20 text-sky-50 ml-4"
                      : "bg-white/[0.03] text-white/65 mr-2"
                  }`}
                >
                  {m.content}
                </div>
              ))}
              {sending && (
                <div className="flex items-center gap-2 text-[11px] text-white/35 px-2">
                  <Loader2 className="w-3.5 h-3.5 animate-spin" /> Thinking…
                </div>
              )}
              <div ref={chatEndRef} />
            </div>
            <div className="p-3 border-t border-white/[0.05]">
              <div className="flex gap-2">
                <textarea
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey) {
                      e.preventDefault();
                      void sendChat();
                    }
                  }}
                  rows={2}
                  placeholder={user ? "Ask about this file…" : "Sign in to chat"}
                  className="flex-1 resize-none rounded-lg bg-white/[0.04] border border-white/10 px-3 py-2 text-[12px] text-white placeholder:text-white/25 outline-none focus:border-sky-500/40"
                />
                <button
                  type="button"
                  onClick={() => void sendChat()}
                  disabled={sending || !input.trim()}
                  className="self-end w-9 h-9 rounded-lg bg-sky-600 hover:bg-sky-500 disabled:opacity-40 flex items-center justify-center"
                >
                  <Send className="w-4 h-4" />
                </button>
              </div>
            </div>
          </aside>
        ) : (
          <button
            type="button"
            onClick={() => setChatOpen(true)}
            className="fixed right-3 bottom-3 w-11 h-11 rounded-full bg-sky-600 shadow-lg shadow-sky-900/40 flex items-center justify-center z-20"
            title="Open tatAI"
          >
            <Sparkles className="w-5 h-5" />
          </button>
        )}
      </div>

      <footer className="h-6 shrink-0 border-t border-white/[0.05] bg-[#0a0d12] flex items-center px-3 gap-3 text-[10px] text-white/30">
        <span>0</span>
        <span>0</span>
        <div className="flex-1" />
        <span>{isDesktop ? "Desktop" : "Web"}</span>
        <span className="text-sky-400/70">tatAI Code</span>
      </footer>

      {modal && (
        <Modal
          title={modal === "clone" ? "Clone repository" : "Connect via SSH"}
          onClose={() => setModal(null)}
        >
          {modal === "clone" ? (
            <div className="space-y-3">
              <input
                value={cloneUrl}
                onChange={(e) => setCloneUrl(e.target.value)}
                placeholder="https://github.com/org/repo.git"
                className="w-full rounded-lg bg-white/[0.05] border border-white/10 px-3 py-2 text-sm text-white outline-none focus:border-sky-500/40"
                autoFocus
                onKeyDown={(e) => e.key === "Enter" && void submitClone()}
              />
              <div className="flex justify-end gap-2">
                <button type="button" onClick={() => setModal(null)} className="px-3 py-1.5 text-xs text-white/50">Cancel</button>
                <button type="button" disabled={busy || !cloneUrl.trim()} onClick={() => void submitClone()} className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-sky-600 hover:bg-sky-500 disabled:opacity-40">
                  {busy ? "Cloning…" : "Clone"}
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              <input
                value={sshTarget}
                onChange={(e) => setSshTarget(e.target.value)}
                placeholder="user@example.com"
                className="w-full rounded-lg bg-white/[0.05] border border-white/10 px-3 py-2 text-sm text-white outline-none focus:border-sky-500/40"
                autoFocus
              />
              <div className="flex justify-end gap-2">
                <button type="button" onClick={() => setModal(null)} className="px-3 py-1.5 text-xs text-white/50">Cancel</button>
                <button type="button" disabled={!sshTarget.trim()} onClick={() => void submitSsh()} className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-sky-600 hover:bg-sky-500 disabled:opacity-40">
                  Connect
                </button>
              </div>
            </div>
          )}
        </Modal>
      )}
    </div>
  );
}

function ToolBtn({
  icon: Icon,
  label,
  onClick,
  accent,
}: {
  icon: ComponentType<{ className?: string }>;
  label: string;
  onClick: () => void;
  accent?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`px-2 py-1 rounded-md text-[11px] flex items-center gap-1 transition-colors ${
        accent
          ? "text-emerald-300/90 hover:bg-emerald-500/15"
          : "text-white/50 hover:bg-white/[0.06]"
      }`}
    >
      <Icon className="w-3.5 h-3.5" />
      <span className="hidden lg:inline">{label}</span>
    </button>
  );
}

function Modal({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 backdrop-blur-[2px] p-4">
      <div className="w-full max-w-md rounded-2xl border border-white/10 bg-[#12161e] shadow-2xl p-5">
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-sm font-semibold text-white/90">{title}</h2>
          <button type="button" onClick={onClose} className="text-white/35 hover:text-white/70">
            <X className="w-4 h-4" />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}
