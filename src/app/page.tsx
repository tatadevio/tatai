"use client";

import { useChat, Chat } from "@ai-sdk/react";
import { DefaultChatTransport, type UIMessage } from "ai";
import { memo, useRef, useEffect, useState, useCallback, useMemo, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import { getFirebaseAuth } from "@/lib/firebase";
import {
  Send, Plus, Code, FileText, Search, Zap, Crown,
  MessageSquare, Settings, Info, Shield, FileTerminal, Mail,
  PanelLeft, Copy, Check, User, ChevronUp, LogIn, LogOut,
  Paperclip, Image as ImageIcon, X as XIcon, File, ChevronDown,
  Sparkles, BrainCircuit, Mic, MicOff, Volume2, Video, VideoOff, PhoneOff,
  ThumbsUp, ThumbsDown, RefreshCw, Share2,
  MoreHorizontal, Pin, Pencil, Trash2, Link,
  FolderPlus, Folder, ChevronRight, SquarePen, Images, Puzzle, ChevronsUpDown, Download, ArrowUp, ArrowDown, Square } from "lucide-react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { TataILogo } from "@/components/Logo";
import { CodeBlock } from "@/components/CodeBlock";
import { QuestionCard } from "@/components/QuestionCard";
import { SharePageButton, signedInHeader } from "@/components/SharePageButton";
import { toast } from "@/components/Toast";
import { ImageCard, VideoCard, setMediaAuth, setMediaSignIn } from "@/components/MediaCard";
import { ProjectArtifact, extractProject, handEdits, openPanel, projectBases, setNewestProject, setProjectAsker, usePanel, type ProjectFile } from "@/components/ProjectArtifact";
import { setLibraryAuth } from "@/lib/library";
import { useAuth } from "@/context/AuthContext";
import { useTranslation } from "@/hooks/useTranslation";
import { DEFAULT_MODEL, MODELS, PLANS, type ModelId } from "@/lib/plans";

/** The two models, as the picker shows them. What each plan may use lives in @/lib/plans. */
const TATAI_MODELS = [
  { ...MODELS.brain, icon: Sparkles },
  { ...MODELS.max, icon: BrainCircuit },
] as const;
const MODEL_KEY = "tatai_model";


/** Requests sent when someone picks a starter in the Library. Short on purpose: the assistant asks for the details. */
const STARTER_PROMPTS: Record<string, string> = {
  website: "Build a website for me.",
  design: "Design the screens of an app for me.",
  logo: "Design a logo for me.",
  image: "Create an image for me.",
  slides: "Make a presentation for me.",
  document: "Write a document for me.",
};

const BOTTOM_LINK_DEFS = [
  { icon: Settings, key: "settings" as const, href: "/settings" },
  { icon: Info, key: "about" as const, href: "/about" },
  { icon: Mail, key: "contact" as const, href: "/contact" },
  { icon: Shield, key: "privacy" as const, href: "/privacy" },
  { icon: FileTerminal, key: "terms" as const, href: "/terms" },
];

interface Session { id: string; title: string; pinned?: boolean; projectId?: string; }
interface Project { id: string; name: string; icon: string; }

// ── One chat for the whole visit ────────────────────────────────────────────
// The chat lives outside the page component. Opening Library, Settings or any
// other page and coming back shows the same conversation, and a reply that was
// being written keeps being written (and is saved) while you are away. Before,
// leaving the page threw the reply away and left a card "writing" for ever.
const authTokenRef = { current: "" };
const requestBodyRef = { current: { model: DEFAULT_MODEL as string, language: "auto" } };
const live = {
  chat: null as Chat<UIMessage> | null,
  /** The conversation the chat's messages belong to. */
  sessionId: null as string | null,
  /** Whose conversation it is; null for a guest. */
  uid: null as string | null,
  title: "Chat",
  projectId: undefined as string | undefined,
  /** The open chat page's error handler; an error that arrives while no page is open waits in `missedError`. */
  onError: null as ((err: Error) => void) | null,
  missedError: null as Error | null,
};

/** What the assistant is doing right now ("Searching Gmail"), while no text is arriving. */
const activity = {
  label: "",
  listeners: new Set<() => void>(),
  set(label: string) {
    if (label === activity.label) return;
    activity.label = label;
    activity.listeners.forEach((fn) => fn());
  },
  subscribe(fn: () => void) {
    activity.listeners.add(fn);
    return () => { activity.listeners.delete(fn); };
  },
};

/** Messages a guest has sent in the current window; the count starts again when the window is over, as it does on the server. */
function guestCount(): number {
  try {
    const since = parseInt(localStorage.getItem("tatai_guest_since") ?? "0");
    if (Date.now() - since >= PLANS.guest.messages!.windowSec * 1000) {
      localStorage.removeItem("tatai_guest_msgs");
      localStorage.removeItem("tatai_guest_since");
      return 0;
    }
    return parseInt(localStorage.getItem("tatai_guest_msgs") ?? "0") || 0;
  } catch { return 0; }
}

const isBusy = (chat: Chat<UIMessage>) => chat.status === "streaming" || chat.status === "submitted";

/** Save the conversation in this browser and, for signed-in users, to their account. */
async function saveConversation(messages: UIMessage[]) {
  const { sessionId, uid, title, projectId } = live; // read now: they may change while the request is prepared
  if (!sessionId || !uid || messages.length === 0) return;
  // Only text is kept; inline pictures are far too large to store.
  const saveable = messages.map((m) => ({
    ...m,
    parts: m.parts.filter((p) => p.type === "text").map((p) => ({
      ...p,
      // Only the picture is left out; the words and files around it are kept, since later changes build on them.
      text: p.type === "text" ? p.text.replace(/!\[[^\]]*\]\(data:image\/[^)]+\)/g, "[Generated image — not saved]").replace(/data:image\/[\w.+-]+;base64,[A-Za-z0-9+/=]{20000,}/g, "data:image/removed") : (p as { text?: string }).text,
    })),
  }));
  try { localStorage.setItem(`tatai_msgs_${uid}_${sessionId}`, JSON.stringify(saveable)); } catch {}
  try {
    const user = getFirebaseAuth().currentUser;
    if (!user || user.uid !== uid) return;
    const token = await user.getIdToken();
    await fetch("/api/conversations", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ id: sessionId, title, messages: saveable, projectId }),
    });
  } catch {}
}

function makeChat() {
  return new Chat<UIMessage>({
    // The sign-in token, model and language are read at the moment each message is sent, never at page load.
    transport: new DefaultChatTransport({
      api: "/api/chat",
      headers: async (): Promise<Record<string, string>> => {
        try {
          const auth = getFirebaseAuth();
          await auth.authStateReady(); // a message sent right after the page opens still goes out signed in
          const token = (await auth.currentUser?.getIdToken()) ?? "";
          authTokenRef.current = token;
          return token ? { Authorization: `Bearer ${token}` } : {};
        } catch {
          return authTokenRef.current ? { Authorization: `Bearer ${authTokenRef.current}` } : {};
        }
      },
      // Files the person changed by hand on the canvas go along, so the assistant edits what is really there.
      body: () => {
        const replies = (live.chat?.messages ?? []).filter((m) => m.role === "assistant").map((m) => ({ id: m.id, text: m.parts.map((p) => (p.type === "text" ? p.text : "")).join("") }));
        const canvas = handEdits(replies).filter((f) => f.code.length <= 60_000).slice(0, 4);
        return canvas.length ? { ...requestBodyRef.current, canvas } : requestBodyRef.current;
      },
    }),
    onData: (part) => {
      const p = part as { type?: string; data?: { label?: unknown } };
      if (p.type === "data-status" && typeof p.data?.label === "string") activity.set(p.data.label.slice(0, 40));
    },
    onError: (err) => {
      activity.set("");
      if (live.onError) live.onError(err);
      else live.missedError = err;
    },
    // A reply that finishes while another page is open is still saved.
    // A reply that was stopped is saved by whoever stopped it, before the chat moves on.
    onFinish: ({ messages, isAbort }) => {
      if (!isAbort) void saveConversation(messages);
    },
  });
}

/** True when a reply ends inside a code block: it was cut off before it finished. */
function endsMidFile(text: string) {
  return (text.match(/^[ \t]*```/gm)?.length ?? 0) % 2 === 1;
}

const PROJECT_ICONS = ["📁","💼","📚","✍️","🏥","✈️","💰","🎯","🛠️","🎨","🔬","🎵"];



// Maps MIME type (and optional filename) → { label, color, bg, icon }
function fileTypeInfo(mime = "", fileName = "") {
  const ext = fileName.split(".").pop()?.toLowerCase() ?? "";
  if (mime.startsWith("image/")) return { label: "Image", color: "text-brand-600 dark:text-brand-400", bg: "bg-brand-50 dark:bg-brand-500/10", icon: "🖼️" };
  if (mime === "application/pdf" || ext === "pdf") return { label: "PDF", color: "text-red-600 dark:text-red-400", bg: "bg-red-50 dark:bg-red-500/10", icon: "📄" };
  if (mime.includes("word") || mime.includes("document") || ["doc","docx"].includes(ext)) return { label: "Word", color: "text-brand-700 dark:text-brand-400", bg: "bg-brand-50 dark:bg-brand-500/10", icon: "📝" };
  if (mime.includes("sheet") || mime.includes("excel") || ["xls","xlsx","csv"].includes(ext) || mime === "text/csv") return { label: "Spreadsheet", color: "text-green-600 dark:text-green-400", bg: "bg-green-50 dark:bg-green-500/10", icon: "📊" };
  if (mime.includes("presentation") || mime.includes("powerpoint") || ["ppt","pptx"].includes(ext)) return { label: "Slides", color: "text-orange-600 dark:text-orange-400", bg: "bg-orange-50 dark:bg-orange-500/10", icon: "📑" };
  if (mime === "text/html" || ext === "html" || ext === "htm") return { label: "HTML", color: "text-orange-600 dark:text-orange-400", bg: "bg-orange-50 dark:bg-orange-500/10", icon: "🌐" };
  if (mime === "text/css" || ext === "css") return { label: "CSS", color: "text-brand-500 dark:text-brand-400", bg: "bg-brand-50 dark:bg-brand-500/10", icon: "🎨" };
  if (mime.includes("javascript") || ["js","jsx","ts","tsx","mjs"].includes(ext)) return { label: ext.toUpperCase() || "JS", color: "text-yellow-600 dark:text-yellow-400", bg: "bg-yellow-50 dark:bg-yellow-500/10", icon: "💛" };
  if (mime.includes("typescript") || ["ts","tsx"].includes(ext)) return { label: "TypeScript", color: "text-brand-600 dark:text-brand-400", bg: "bg-brand-50 dark:bg-brand-500/10", icon: "💙" };
  if (mime.includes("python") || ext === "py") return { label: "Python", color: "text-green-600 dark:text-green-400", bg: "bg-green-50 dark:bg-green-500/10", icon: "🐍" };
  if (mime.includes("json") || ext === "json") return { label: "JSON", color: "text-yellow-600 dark:text-yellow-400", bg: "bg-yellow-50 dark:bg-yellow-500/10", icon: "🗂️" };
  if (["sh","bash","zsh"].includes(ext) || mime.includes("shell")) return { label: "Shell", color: "text-neutral-600 dark:text-neutral-400", bg: "bg-neutral-100 dark:bg-white/[0.08]", icon: "⚡" };
  if (["c","cpp","h","java","go","rs","rb","php","swift","kt"].includes(ext) || mime.includes("javascript") || mime.includes("python")) return { label: ext.toUpperCase() || "Code", color: "text-brand-600 dark:text-brand-400", bg: "bg-brand-50 dark:bg-brand-500/10", icon: "💻" };
  if (mime.includes("zip") || mime.includes("archive") || mime.includes("tar") || ["zip","rar","gz","tar","7z"].includes(ext)) return { label: "Archive", color: "text-yellow-600 dark:text-yellow-400", bg: "bg-yellow-50 dark:bg-yellow-500/10", icon: "📦" };
  if (mime.startsWith("text/") || ["txt","md","log"].includes(ext)) return { label: ext === "md" ? "Markdown" : "Text", color: "text-neutral-600 dark:text-neutral-400", bg: "bg-neutral-100 dark:bg-white/[0.08]", icon: "📃" };
  return { label: ext.toUpperCase() || "File", color: "text-neutral-600 dark:text-neutral-400", bg: "bg-neutral-100 dark:bg-white/[0.08]", icon: "📎" };
}

function MessageActions({ text, onRegenerate, isLast, sessionId, getMessages }: { text: string; onRegenerate?: () => void; isLast?: boolean; sessionId?: string | null; getMessages?: () => { role: string; content: string }[] }) {
  const [copied, setCopied] = useState(false);
  const [liked, setLiked] = useState<"up" | "down" | null>(null);
  const [shared, setShared] = useState(false);
  const [sharing, setSharing] = useState(false);

  function copy() {
    navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  async function share() {
    setSharing(true);
    let url = "";
    try {
      const msgs = getMessages?.() ?? [];
      if (msgs.length > 0) {
        const res = await fetch("/api/share", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ messages: msgs, title: msgs[0]?.content?.slice(0, 60) || "Shared Chat" }),
        });
        if (res.ok) {
          const data = await res.json();
          if (data.url) url = `${window.location.origin}${data.url}`;
        }
      }
    } catch {}
    if (!url) url = window.location.href;
    if (navigator.share) {
      navigator.share({ title: "tatAI — Your AI Assistant", url }).catch(() => {});
    } else {
      navigator.clipboard.writeText(url);
      setShared(true);
      setTimeout(() => setShared(false), 2000);
    }
    setSharing(false);
  }

  const btn = "p-1.5 rounded-lg text-neutral-400 dark:text-white/30 hover:text-neutral-600 dark:hover:text-white hover:bg-neutral-100 dark:hover:bg-white/[0.07] transition-all active:scale-95";

  return (
    <div className="mt-2 flex items-center gap-0.5 opacity-100 sm:opacity-0 sm:group-hover:opacity-100 transition-opacity">
      <button onClick={copy} title="Copy" className={btn}>
        {copied ? <Check className="w-3.5 h-3.5 text-green-500" /> : <Copy className="w-3.5 h-3.5" />}
      </button>
      <button onClick={() => setLiked(v => v === "up" ? null : "up")} title="Good response" className={`${btn} ${liked === "up" ? "text-green-500 dark:text-green-400" : ""}`}>
        <ThumbsUp className="w-3.5 h-3.5" />
      </button>
      <button onClick={() => setLiked(v => v === "down" ? null : "down")} title="Bad response" className={`${btn} ${liked === "down" ? "text-red-500 dark:text-red-400" : ""}`}>
        <ThumbsDown className="w-3.5 h-3.5" />
      </button>
      {isLast && onRegenerate && (
        <button onClick={onRegenerate} title="Regenerate" className={btn}>
          <RefreshCw className="w-3.5 h-3.5" />
        </button>
      )}
      {/* This reply alone, as a clean page for someone else. The next button shares the whole chat. */}
      {text.trim().length >= 20 && <SharePageButton text={text} className={`${btn} inline-flex items-center gap-1.5`} />}
      <button onClick={share} title="Share the whole chat" className={btn} disabled={sharing}>
        {shared ? <Check className="w-3.5 h-3.5 text-green-500" /> : sharing ? <span className="w-3.5 h-3.5 border border-current border-t-transparent rounded-full animate-spin inline-block" /> : <Share2 className="w-3.5 h-3.5" />}
      </button>
    </div>
  );
}

// Memoised: a finished reply is not re-rendered while the rest of the page
// updates (typing, other state), so previews and cards inside it stay put.
const MessageContent = memo(MessageContentImpl);

function MessageContentImpl({ content, onAnswer, live: writing, id, base }: { content: string; onAnswer?: (text: string) => void; live: boolean; id: string; base?: ProjectFile[] }) {
  // Named file blocks (```css styles.css) become one project card; a reply that only changes the last project is applied on top of it.
  const text = useMemo(() => extractProject(content, writing, id, base), [content, writing, id, base]);
  // Built once per reply, so cards (previews, design canvases) keep their state while the reply streams in.
  const components = useMemo<Components>(() => ({
        p: ({ children }) => <p className="mb-3 last:mb-0 leading-[1.72]">{children}</p>,
        h1: ({ children }) => <h1 className="text-[20px] font-bold mb-3 mt-5 first:mt-0 tracking-tight">{children}</h1>,
        h2: ({ children }) => <h2 className="text-[17px] font-bold mb-2.5 mt-5 first:mt-0 tracking-tight">{children}</h2>,
        h3: ({ children }) => <h3 className="text-[15px] font-semibold mb-2 mt-4 first:mt-0">{children}</h3>,
        ul: ({ children }) => <ul className="list-disc pl-5 mb-3 space-y-1.5">{children}</ul>,
        ol: ({ children }) => <ol className="list-decimal pl-5 mb-3 space-y-1.5">{children}</ol>,
        li: ({ children }) => <li className="leading-[1.65]">{children}</li>,
        code: ({ children, className }) => {
          const isBlock = className?.includes("language-");
          if (isBlock) {
            const lang = className?.replace("language-", "") ?? "";
            // The assistant's clarifying questions arrive as a `questions` block: show them as a card to click.
            if (lang === "questions") return <QuestionCard raw={String(children).trim()} onAnswer={onAnswer} />;
            // Media the assistant creates: an `image` or `video` block with the request as JSON.
            // Several named files in one reply are grouped into one project card.
            if (lang === "tatai-project") return <ProjectArtifact id={String(children).trim()} />;
            if (lang === "image") return <ImageCard raw={String(children).trim()} />;
            if (lang === "video") return <VideoCard raw={String(children).trim()} />;
            return <CodeBlock lang={lang}>{String(children).trim()}</CodeBlock>;
          }
          return <code className="font-mono text-[12.5px] bg-neutral-100 dark:bg-white/[0.09] px-1.5 py-[2px] rounded-md text-brand-600 dark:text-brand-400 border border-neutral-200/60 dark:border-white/[0.07]">{children}</code>;
        },
        blockquote: ({ children }) => (
          <blockquote className="border-l-[3px] border-brand-400 pl-4 my-3 text-neutral-500 dark:text-white/50 italic">{children}</blockquote>
        ),
        table: ({ children }) => (
          <div className="overflow-x-auto my-4 rounded-xl border border-neutral-200 dark:border-white/[0.08]"><table className="w-full border-collapse text-[13.5px]">{children}</table></div>
        ),
        th: ({ children }) => <th className="border-b border-r last:border-r-0 border-neutral-200 dark:border-white/[0.08] bg-neutral-50 dark:bg-white/[0.03] px-4 py-2.5 text-left font-semibold text-[13px] tracking-tight">{children}</th>,
        td: ({ children }) => <td className="border-b border-r last:border-r-0 border-neutral-200 dark:border-white/[0.06] px-4 py-2.5">{children}</td>,
        strong: ({ children }) => <strong className="font-semibold text-neutral-900 dark:text-white">{children}</strong>,
        a: ({ href, children }) => <a href={href} target="_blank" rel="noopener noreferrer" className="text-brand-600 dark:text-brand-400 underline underline-offset-2 decoration-brand-400/40 hover:decoration-brand-400 transition-colors">{children}</a>,
        hr: () => <hr className="border-neutral-200 dark:border-white/[0.08] my-4" />,
        img: ({ src, alt }) => {
          const srcStr = typeof src === "string" ? src : undefined;
          return (
            <div className="my-4">
              <img src={srcStr} alt={alt ?? "Generated image"} className="rounded-2xl max-w-full border border-neutral-200 dark:border-white/[0.08] shadow-sm" />
              {srcStr && (
                <a href={srcStr} download="tatai-image.png" className="inline-flex items-center gap-1.5 mt-2 text-xs text-brand-500 hover:underline">
                  <Download className="w-3 h-3" /> Download
                </a>
              )}
            </div>
          );
        },
  }), [onAnswer]);
  return (
    <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>
      {text}
    </ReactMarkdown>
  );
}

function SessionRow({ s, activeSession, renamingId, renameValue, setRenameValue, commitRename, loadSession, closeSidebarOnMobile, setCtxMenu }: {
  s: Session; activeSession: string | null; renamingId: string | null; renameValue: string;
  setRenameValue: (v: string) => void; commitRename: (id: string) => void;
  loadSession: (id: string) => void; closeSidebarOnMobile: () => void;
  setCtxMenu: (v: { id: string; x: number; y: number } | null) => void;
}) {
  return (
    <div
      onClick={() => { if (renamingId !== s.id) { loadSession(s.id); closeSidebarOnMobile(); } }}
      className={`w-full flex items-center gap-2 px-3 py-2 rounded-xl text-[13px] transition-colors text-left cursor-pointer group ${
        activeSession === s.id
          ? "bg-neutral-200 dark:bg-white/[0.08] text-neutral-900 dark:text-white"
          : "text-neutral-600 dark:text-white/50 hover:bg-neutral-100 dark:hover:bg-white/[0.05] hover:text-neutral-900 dark:hover:text-white/80"
      }`}
    >
      {s.pinned ? <Pin className="w-3 h-3 flex-shrink-0 opacity-50" /> : <MessageSquare className="w-3.5 h-3.5 flex-shrink-0 opacity-60" />}
      {renamingId === s.id ? (
        <input
          autoFocus
          value={renameValue}
          onChange={e => setRenameValue(e.target.value)}
          onBlur={() => commitRename(s.id)}
          onKeyDown={e => { if (e.key === "Enter") commitRename(s.id); if (e.key === "Escape") { } }}
          onClick={e => e.stopPropagation()}
          className="flex-1 bg-transparent border-b border-brand-500 outline-none text-[13px] text-neutral-900 dark:text-white"
        />
      ) : (
        <span className="flex-1 truncate">{s.title}</span>
      )}
      <button
        onClick={e => { e.stopPropagation(); const rect = e.currentTarget.getBoundingClientRect(); setCtxMenu({ id: s.id, x: rect.right - 176, y: rect.bottom + 4 }); }}
        aria-label={`Options for ${s.title}`}
        className="[@media(hover:hover)]:opacity-0 group-hover:opacity-100 focus-visible:opacity-100 p-0.5 rounded hover:bg-neutral-300 dark:hover:bg-white/10 transition-all flex-shrink-0"
      >
        <MoreHorizontal className="w-3.5 h-3.5" />
      </button>
    </div>
  );
}

const subscribeNoop = () => () => {};

export default function Home() {
  const router = useRouter();
  const { user, loading: authLoading, logout, setShowLogin } = useAuth();
  const { t, isRTL } = useTranslation();
  // Which 4 suggestions to show. A random pick used during the first render
  // gives the server and the browser different cards (hydration mismatch), so
  // it is only applied once the page has hydrated.
  const hydrated = useSyncExternalStore(subscribeNoop, () => true, () => false);
  const [randomIdx] = useState(() => {
    const order = Array.from({ length: 12 }, (_, i) => i);
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [order[i], order[j]] = [order[j], order[i]];
    }
    return order.slice(0, 4);
  });
  const suggestionIdx = hydrated ? randomIdx : null;
  const SUGGESTIONS = useMemo(() => {
    const pool = [
      { icon: Code, label: t.suggWriteCode, desc: t.suggWriteCodeDesc, prompt: "Help me write a Python script that reads a CSV file and calculates statistics." },
      { icon: FileText, label: t.suggDraft, desc: t.suggDraftDesc, prompt: "Write a professional LinkedIn post about launching a new AI startup." },
      { icon: Search, label: t.suggResearch, desc: t.suggResearchDesc, prompt: "Explain how large language models work in simple terms." },
      { icon: Zap, label: t.suggBrainstorm, desc: t.suggBrainstormDesc, prompt: "Give me 10 startup ideas in the AI space for 2026." },
      { icon: Code, label: t.suggFixBug, desc: t.suggFixBugDesc, prompt: "Here's my code — can you find and fix the bug?" },
      { icon: FileText, label: t.suggWriteEmail, desc: t.suggWriteEmailDesc, prompt: "Write a professional follow-up email after a job interview." },
      { icon: Search, label: t.suggSummarize, desc: t.suggSummarizeDesc, prompt: "Summarize the following article in 5 bullet points:" },
      { icon: Zap, label: t.suggPlanWeek, desc: t.suggPlanWeekDesc, prompt: "Help me plan a productive week as a startup founder." },
      { icon: Code, label: t.suggLearnConcept, desc: t.suggLearnConceptDesc, prompt: "Explain REST APIs like I'm 10 years old." },
      { icon: FileText, label: t.suggWriteBio, desc: t.suggWriteBioDesc, prompt: "Write a short professional bio for my LinkedIn profile. I'm a software engineer at a startup." },
      { icon: Search, label: t.suggCompare, desc: t.suggCompareDesc, prompt: "Compare React vs Vue vs Angular for a new web project in 2026." },
      { icon: Zap, label: t.suggGenerateIdeas, desc: t.suggGenerateIdeasDesc, prompt: "Give me 10 creative content ideas for a tech YouTube channel." },
    ];
    return (suggestionIdx ?? [0, 1, 2, 3]).map((i) => pool[i]);
  }, [t, suggestionIdx]);
  const [isPro, setIsPro] = useState(false);
  const [, setUsageTick] = useState(0);

  // Check Pro status from Supabase when user logs in
  useEffect(() => {
    if (!user) { setIsPro(false); return; }
    user.getIdToken().then(token => {
      fetch("/api/user", { headers: { Authorization: `Bearer ${token}` } })
        .then(r => r.json())
        .then(data => {
          const pro = data?.plan === "pro";
          setIsPro(pro);
          // Start the local count from what the server has, so the number shown is the real one on every device.
          if (!pro && typeof data?.messages_today === "number") {
            const windowMs = PLANS.free.messages!.windowSec * 1000;
            const start = typeof data.resets_at === "number" ? data.resets_at - windowMs : Date.now();
            try { localStorage.setItem(`tatai_free_msgs_${user.uid}`, JSON.stringify({ start, count: data.resets_at ? data.messages_today : 0 })); } catch {}
            setUsageTick((n) => n + 1);
          }
        })
        .catch(() => {});
    });
  }, [user]);
  const [input, setInput] = useState("");
  const [isMobile, setIsMobile] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  // Coming back from another page: start from the conversation that is still open.
  const [sessions, setSessions] = useState<Session[]>(() =>
    live.chat?.messages.length && live.sessionId ? [{ id: live.sessionId, title: live.title, projectId: live.projectId }] : []);
  const [activeSession, setActiveSession] = useState<string | null>(() =>
    live.chat?.messages.length ? live.sessionId : null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [ctxMenu, setCtxMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [attachments, setAttachments] = useState<File[]>([]);
  useEffect(() => { attachmentsRef.current = attachments; }, [attachments]);
  const [attachPreviews, setAttachPreviews] = useState<string[]>([]);
  // Track filenames separately so we can show them after send
  const attachmentsRef = useRef<File[]>([]);
  // Map messageId → filenames array for display
  const [msgFileNames, setMsgFileNames] = useState<Record<string, string[]>>({});
  const [selectedModel, setSelectedModelState] = useState<ModelId>(DEFAULT_MODEL);
  // The model picked last time is kept for the next visit.
  useEffect(() => {
    const saved = localStorage.getItem(MODEL_KEY);
    if (saved === "brain" || saved === "max") setSelectedModelState(saved);
  }, []);
  const setSelectedModel = (id: ModelId) => {
    setSelectedModelState(id);
    try { localStorage.setItem(MODEL_KEY, id); } catch {}
  };
  const [modelDropOpen, setModelDropOpen] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const dragCounterRef = useRef(0);
  const convSaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // ── Message limits ──
  const [showLimitModal, setShowLimitModal] = useState<"login" | "upgrade" | null>(null);
  const [limitBilling, setLimitBilling] = useState<"monthly" | "yearly">("yearly");
  // Why the last message was not answered, shown above the composer until the next send.
  const [chatError, setChatError] = useState<string | null>(null);
  const [msgLimitResetAt, setMsgLimitResetAt] = useState<number | null>(null);

  // ── Image generation loading ──
  const [isGeneratingImage, setIsGeneratingImage] = useState(false);

  // ── Projects ──
  const [projects, setProjects] = useState<Project[]>([]);
  const [activeProject, setActiveProject] = useState<string | null>(null);
  const [showNewProject, setShowNewProject] = useState(false);
  const [newProjectName, setNewProjectName] = useState("");
  const [newProjectIcon, setNewProjectIcon] = useState("📁");
  const [moveMenu, setMoveMenu] = useState<{ sessionId: string; x: number; y: number } | null>(null);

  // ── Voice ──
  const [voiceActive, setVoiceActive] = useState(false);
  const [voiceListening, setVoiceListening] = useState(false);
  const [voiceTranscript, setVoiceTranscript] = useState("");
  const [voiceSpeaking, setVoiceSpeaking] = useState(false);
  const [voiceSeconds, setVoiceSeconds] = useState(0);
  const [voiceMuted, setVoiceMuted] = useState(false);
  const [voiceIsVideo, setVoiceIsVideo] = useState(false);
  const [showVoiceMenu, setShowVoiceMenu] = useState(false);
  // Inline voice-to-text recorder (mic button — separate from full call)
  const [inlineRecording, setInlineRecording] = useState(false);
  const [inlineTranscript, setInlineTranscript] = useState("");
  const [inlineBusy, setInlineBusy] = useState(false);
  const [inlineError, setInlineError] = useState("");
  const inlineCancelledRef = useRef(false);
  const inlineRecorderRef = useRef<MediaRecorder | null>(null);
  const inlineChunksRef = useRef<Blob[]>([]);
  const inlineStreamRef = useRef<MediaStream | null>(null);
  // Leaving the page while recording turns the microphone off.
  useEffect(() => () => {
    inlineCancelledRef.current = true;
    try { if (inlineRecorderRef.current?.state === "recording") inlineRecorderRef.current.stop(); } catch { /* already stopped */ }
    inlineStreamRef.current?.getTracks().forEach((t) => t.stop());
  }, []);
  // Capture chat ID from URL at mount time — before the URL sync effect clears it
  const initialChatIdRef = useRef(
    typeof window !== "undefined" ? new URLSearchParams(window.location.search).get("chat") : null
  );
  const voiceMenuRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const voiceTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const voiceActiveRef = useRef(false);
  const voiceMutedRef = useRef(false);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const silenceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const micStreamRef = useRef<MediaStream | null>(null);
  const currentAudioRef = useRef<HTMLAudioElement | null>(null);
  const lastSpokenMsgIdRef = useRef<string | null>(null);
  const listeningActiveRef = useRef(false);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const recognitionRef = useRef<any>(null);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const synthRef = useRef<any>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  // The scrolling list of messages, and whether it is following the newest text.
  const scrollBoxRef = useRef<HTMLDivElement>(null);
  const scrollContentRef = useRef<HTMLDivElement>(null);
  const pinnedRef = useRef(true);
  const lastScrollTopRef = useRef(0);
  const upIntentAtRef = useRef(0);
  const [showJump, setShowJump] = useState(false);
  // Each request to open a chat gets a number, so a slow one cannot overwrite a newer one.
  const loadSeqRef = useRef(0);

  // The chat itself. The browser keeps one for the whole visit; the server makes a throwaway one per render.
  const [chat] = useState(() => (typeof window === "undefined" ? makeChat() : (live.chat ??= makeChat())));
  const { messages, sendMessage, status, stop, regenerate } = useChat({ chat });

  /** Make a conversation the open one (null: none). */
  const setActive = useCallback((id: string | null) => {
    live.sessionId = id;
    setActiveSession(id);
  }, []);

  /** Close the open conversation: save and stop a reply in progress, then empty the chat. */
  const resetChat = useCallback(() => {
    loadSeqRef.current++;
    const busy = isBusy(chat);
    if (busy) {
      void saveConversation(chat.messages);
      void chat.stop();
    }
    setActive(null);
    chat.messages = [];
    // A stopped reply can still deliver one last piece: make sure it does not land in the next chat.
    if (busy) setTimeout(() => { if (!live.sessionId) chat.messages = []; }, 80);
  }, [chat, setActive]);

  // Detect mobile and set initial sidebar state
  useEffect(() => {
    const check = () => {
      const mobile = window.innerWidth < 768;
      setIsMobile(mobile);
      setSidebarOpen(!mobile);
    };
    check();
    window.addEventListener("resize", check);
    return () => window.removeEventListener("resize", check);
  }, []);

  // Storage key scoped to logged-in user (or empty string for guests)
  const storageKey = user ? `tatai_sessions_${user.uid}` : null;

  // Sync URL bar with active session (never clear on initial null — let session load handle it)
  const sessionLoadedRef = useRef(false);
  useEffect(() => {
    if (activeSession) {
      sessionLoadedRef.current = true;
      const url = `/?chat=${activeSession}`;
      if (window.location.pathname + window.location.search !== url) {
        window.history.replaceState(null, "", url);
      }
    } else if (sessionLoadedRef.current) {
      // Only clear URL after we've actually navigated away from a session
      if (window.location.search) window.history.replaceState(null, "", "/");
    }
  }, [activeSession]);

  // Load sessions — Redis for logged-in users, localStorage for guests
  useEffect(() => {
    const uid = user?.uid ?? null;
    const urlChatId = initialChatIdRef.current; // captured at mount: the URL may have been rewritten since
    const starting = !!STARTER_PROMPTS[new URLSearchParams(window.location.search).get("start") ?? ""];
    const open = chat.messages.length > 0 && !!live.sessionId;
    // The same person coming back from another page keeps the chat as it is, reply in progress included.
    const keep = open && live.uid === uid && !starting && (!urlChatId || urlChatId === live.sessionId);
    // A guest who signs in keeps the chat too: it moves into the account.
    const adopt = open && live.uid === null && uid !== null && !starting;

    if (!keep && !adopt) {
      resetChat();
      setSessions([]);
    }
    live.uid = uid;
    if (!user) return;

    let cancelled = false;
    // Chats started while the list was loading stay in it.
    const merge = (list: Session[]) => setSessions((prev) => {
      const ids = new Set(list.map((x) => x.id));
      return [...prev.filter((x) => !ids.has(x.id)), ...list];
    });
    const fromBrowser = () => {
      if (!storageKey) return;
      const saved = localStorage.getItem(storageKey);
      if (saved) { try { const list = JSON.parse(saved); if (Array.isArray(list)) merge(list); } catch {} }
    };
    const openFromUrl = () => { if (!keep && !adopt && urlChatId) void loadSession(urlChatId); };

    if (adopt) void saveConversation(chat.messages);

    user.getIdToken()
      .then(token => fetch("/api/conversations", { headers: { Authorization: `Bearer ${token}` } }))
      .then(r => r.json())
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .then((data: any) => {
        if (cancelled) return;
        if (Array.isArray(data) && data.length > 0) {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          merge(data.map((x: any) => ({ id: x.id, title: x.title ?? "Chat", pinned: x.pinned, projectId: x.projectId })));
        } else {
          fromBrowser();
        }
        openFromUrl();
      })
      .catch(() => {
        if (cancelled) return;
        fromBrowser();
        openFromUrl();
      });
    return () => { cancelled = true; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.uid]);

  // The open conversation's title, for saving it.
  useEffect(() => {
    const current = sessions.find((x) => x.id === activeSession);
    if (current) { live.title = current.title; live.projectId = current.projectId; }
  }, [sessions, activeSession]);

  // Keep Firebase auth token fresh in ref (for chat transport headers)
  useEffect(() => {
    if (!user) { authTokenRef.current = ""; return; }
    // Clear guest count when user logs in (guest msgs don't count toward free quota)
    localStorage.removeItem("tatai_guest_msgs");
    user.getIdToken().then(t => { authTokenRef.current = t; });
    const interval = setInterval(() => {
      user.getIdToken(true).then(t => { authTokenRef.current = t; }).catch(() => {});
    }, 45 * 60 * 1000); // refresh every 45 min (tokens last 1h)
    return () => clearInterval(interval);
  }, [user]);

  // Load projects
  useEffect(() => {
    if (!user) { setProjects([]); return; }
    user.getIdToken().then(token =>
      fetch("/api/projects", { headers: { Authorization: `Bearer ${token}` } })
        .then(r => r.json())
        .then(data => { if (Array.isArray(data)) setProjects(data); })
        .catch(() => {})
    ).catch(() => {});
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.uid]);

  // Max is part of Pro. Without Pro the chat uses Brain (the server enforces the same rule).
  const effectiveModel: ModelId = MODELS[selectedModel].pro && !isPro ? DEFAULT_MODEL : selectedModel;
  const activeModelDef = TATAI_MODELS.find(m => m.id === effectiveModel) ?? TATAI_MODELS[0];

  // Always return a human-friendly name (never raw email)
  function getDisplayName(u: typeof user) {
    if (!u) return "User";
    if (u.displayName) return u.displayName;
    if (u.phoneNumber) return u.phoneNumber;
    if (u.email) {
      const local = u.email.split("@")[0];
      return local.replace(/[._\-+]/g, " ").replace(/\b\w/g, c => c.toUpperCase()).trim();
    }
    return "User";
  }

  const [chatLanguage, setChatLanguage] = useState("auto");
  useEffect(() => {
    const sync = () => setChatLanguage(localStorage.getItem("tatai_language") ?? "auto");
    sync();
    const onStorage = (e: StorageEvent) => { if (e.key === "tatai_language") sync(); };
    window.addEventListener("storage", onStorage);
    window.addEventListener("tatai_lang_change", sync);
    return () => {
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("tatai_lang_change", sync);
    };
  }, []);

  useEffect(() => {
    requestBodyRef.current = { model: activeModelDef.id, language: chatLanguage };
  }, [activeModelDef.id, chatLanguage]);

  // The server can refuse a message (limit reached, sign-in expired, outage).
  // Without this the message just sat there with no reply and no explanation.
  useEffect(() => {
    const onError = (err: Error) => {
      const detail = String(err?.message ?? "");
      if (detail.includes("guest_limit_reached")) {
        setShowLimitModal("login");
      } else if (detail.includes("free_limit_reached")) {
        setShowLimitModal("upgrade");
      } else if (detail.includes("invalid_token") || detail.includes("unauthorized")) {
        setChatError("Your sign-in has expired. Sign in again, then resend your message.");
      } else if (detail.includes("rate_limited")) {
        setChatError("Too many messages in a short time. Wait a minute, then try again.");
      } else if (detail.includes("payload_too_large") || detail.includes("invalid_messages")) {
        setChatError("This chat has grown too large to send. Start a new chat.");
      } else if (detail.includes("provider_out_of_credits")) {
        setChatError("tatAI cannot answer right now: the AI service is out of credit. This is on our side, not your connection.");
      } else if (detail.includes("provider_busy")) {
        setChatError("The AI service is busy right now. Wait a moment, then try again.");
      } else if (detail.includes("model_error")) {
        setChatError("tatAI could not answer this message. Try again in a moment.");
      } else {
        setChatError("The message was not sent. Check your connection and try again.");
      }
    };
    live.onError = onError;
    // Something went wrong while another page was open: say so now.
    if (live.missedError) { onError(live.missedError); live.missedError = null; }
    return () => { live.onError = null; };
  }, []);

  // Image and video requests carry the signed-in user's token.
  useEffect(() => {
    setMediaAuth(() => authTokenRef.current);
    setMediaSignIn(() => setShowLogin(true));
    setLibraryAuth(() => authTokenRef.current);
  }, []);

  // Arriving from the Library's "Start something new": open a chat with that request.
  const startHandledRef = useRef(false);
  useEffect(() => {
    if (!hydrated || authLoading || startHandledRef.current) return;
    const start = new URLSearchParams(window.location.search).get("start");
    const prompt = start ? STARTER_PROMPTS[start] : undefined;
    if (!prompt) return;
    startHandledRef.current = true;
    window.history.replaceState(null, "", "/");
    const id = Date.now().toString();
    setSessions((p) => [{ id, title: prompt.slice(0, 40) }, ...p]);
    setActive(id);
    // A reply that was still being written is stopped first; give it a moment to let go.
    const timer = setTimeout(() => {
      if (live.sessionId !== id) return;
      chat.messages = [];
      void sendMessageRef.current({ text: prompt });
    }, 150);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hydrated, authLoading]);

  // Stable callback for question cards (a new function each render would re-render every reply).
  const sendMessageRef = useRef(sendMessage);
  sendMessageRef.current = sendMessage;
  const answerQuestions = useCallback((text: string) => { void sendMessageRef.current({ text }); }, []);
  // A request typed on the design canvas goes into this chat like any other message.
  const askFromCanvasRef = useRef<(text: string) => boolean>(() => false);
  useEffect(() => {
    setProjectAsker((text) => askFromCanvasRef.current(text));
    return () => setProjectAsker(null);
  }, []);

  const isLoading = status === "streaming" || status === "submitted";
  // The last message is a question with no reply, or a reply cut off inside a file.
  const lastMessage = messages[messages.length - 1];
  // The project each reply starts from, so "make the button green" changes the site instead of rebuilding it.
  // Only the newest project can be edited by hand.
  useEffect(() => {
    const withFiles = [...messages].reverse().find((m) => m.role === "assistant" && m.parts.some((p) => p.type === "text" && p.text.includes("```")));
    setNewestProject(withFiles?.id ?? null);
  }, [messages]);
  const bases = useMemo(() => projectBases(
    messages.filter((m) => m.role === "assistant").map((m) => ({ id: m.id, text: m.parts.map((p) => p.type === "text" ? p.text : "").join("") })),
  ), [messages]);
  const lastMessageText = lastMessage?.parts.map(p => p.type === "text" ? p.text : "").join("") ?? "";
  // Nothing to read yet: the message was just sent, or the assistant is looking something up.
  const activityLabel = useSyncExternalStore(activity.subscribe, () => activity.label, () => "");
  const waitingForText = isLoading && (status === "submitted" || (lastMessage?.role === "assistant" && !lastMessageText.trim()));
  useEffect(() => {
    if (!isLoading || status === "submitted") activity.set("");
  }, [isLoading, status]);
  const replyInterrupted = !isLoading && !!lastMessage &&
    (lastMessage.role === "user" || lastMessageText.trim() === "" || endsMidFile(lastMessageText));
  // A new attempt clears the previous error.
  useEffect(() => {
    if (status === "submitted") setChatError(null);
  }, [status]);

  // Auto-save the conversation shortly after it changes
  useEffect(() => {
    // A save waiting from the chat that was open before must not fire under this one's id.
    if (convSaveTimer.current) { clearTimeout(convSaveTimer.current); convSaveTimer.current = null; }
    if (!user || !activeSession || messages.length === 0) return;
    const forSession = activeSession;
    convSaveTimer.current = setTimeout(() => { if (live.sessionId === forSession) void saveConversation(messages); }, 1500);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [messages, activeSession]);

  // Persist sessions list (only for logged-in users)
  useEffect(() => {
    if (!storageKey) return;
    try { localStorage.setItem(storageKey, JSON.stringify(sessions)); } catch {}
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessions, storageKey]);

  // ── Scrolling ──
  // The list follows the newest text only while you are at the bottom. Scroll up
  // and it stays where you put it, even while a long reply is being written.
  // (It used to jump back to the bottom on every new word.)
  const scrollToBottom = useCallback(() => {
    const box = scrollBoxRef.current;
    if (!box) return;
    pinnedRef.current = true;
    setShowJump(false);
    box.scrollTop = box.scrollHeight;
  }, []);

  const markScrollIntent = useCallback(() => { upIntentAtRef.current = performance.now(); }, []);

  const onScrollBox = useCallback(() => {
    const box = scrollBoxRef.current;
    if (!box) return;
    const top = box.scrollTop;
    const fromBottom = box.scrollHeight - top - box.clientHeight;
    const movedUp = top < lastScrollTopRef.current - 1;
    const byHand = performance.now() - upIntentAtRef.current < 250;
    lastScrollTopRef.current = top;
    if (movedUp && (byHand || fromBottom >= 24)) pinnedRef.current = false;
    else if (fromBottom < 24 && !byHand) pinnedRef.current = true;
    setShowJump(!pinnedRef.current && fromBottom > 160);
  }, []);

  // Whenever the conversation grows (new text, a preview appearing, an image loading), follow it if pinned.
  const hasMessages = messages.length > 0;
  useEffect(() => {
    const box = scrollBoxRef.current;
    const content = scrollContentRef.current;
    if (!box || !content) return;
    const follow = () => {
      if (pinnedRef.current) box.scrollTop = box.scrollHeight;
      // Not following: offer a way back once the newest text is well out of view.
      else setShowJump(box.scrollHeight - box.scrollTop - box.clientHeight > 160);
    };
    const observer = new ResizeObserver(follow);
    observer.observe(content);
    observer.observe(box);
    follow();
    return () => observer.disconnect();
  }, [hasMessages]);

  // Sending a message, or opening another chat, always goes to the newest message.
  useEffect(() => {
    if (status === "submitted") scrollToBottom();
  }, [status, scrollToBottom]);
  useEffect(() => {
    scrollToBottom();
  }, [activeSession, scrollToBottom]);

  // The project open beside the chat (wide screens). Another chat starts with the panel closed.
  const panelProject = usePanel();
  const panelSessionRef = useRef(activeSession);
  useEffect(() => {
    if (panelSessionRef.current === activeSession) return; // coming back to the same chat keeps the panel
    panelSessionRef.current = activeSession;
    openPanel(null);
  }, [activeSession]);

  const autoResize = useCallback(() => {
    const ta = textareaRef.current;
    if (!ta) return;
    ta.style.height = "auto";
    ta.style.height = Math.min(ta.scrollHeight, 200) + "px";
  }, []);

  function addFiles(files: FileList | File[] | null) {
    if (!files) return;
    const newFiles = Array.from(files);
    if (newFiles.length === 0) return;
    setAttachments((prev) => [...prev, ...newFiles]);
    // One slot per file, in the same order, so a thumbnail always sits on its own file.
    setAttachPreviews((p) => [...p, ...newFiles.map(() => "")]);
    newFiles.forEach((file) => {
      if (!file.type.startsWith("image/")) return;
      const reader = new FileReader();
      reader.onload = (e) => {
        const at = attachmentsRef.current.indexOf(file);
        if (at >= 0) setAttachPreviews((p) => p.map((old, i) => (i === at ? (e.target?.result as string) : old)));
      };
      reader.readAsDataURL(file);
    });
    textareaRef.current?.focus();
  }

  // ── Drag & drop handlers ──
  function handleDragEnter(e: React.DragEvent) {
    e.preventDefault(); e.stopPropagation();
    dragCounterRef.current++;
    if (e.dataTransfer.items.length > 0) setIsDragging(true);
  }

  function handleDragLeave(e: React.DragEvent) {
    e.preventDefault(); e.stopPropagation();
    dragCounterRef.current--;
    if (dragCounterRef.current <= 0) { dragCounterRef.current = 0; setIsDragging(false); }
  }

  function handleDragOver(e: React.DragEvent) {
    e.preventDefault(); e.stopPropagation();
    e.dataTransfer.dropEffect = "copy";
  }

  function handleDrop(e: React.DragEvent) {
    e.preventDefault(); e.stopPropagation();
    dragCounterRef.current = 0;
    setIsDragging(false);
    const files = Array.from(e.dataTransfer.files);
    if (files.length > 0) addFiles(files);
  }

  // ── Global paste handler (works from anywhere on the page) ──
  useEffect(() => {
    function handleGlobalPaste(e: ClipboardEvent) {
      const items = Array.from(e.clipboardData?.items ?? []);
      const files: File[] = [];
      for (const item of items) {
        if (item.kind === "file") {
          const file = item.getAsFile();
          if (file) files.push(file);
        }
      }
      if (files.length > 0) {
        e.preventDefault();
        addFiles(files);
      }
    }
    document.addEventListener("paste", handleGlobalPaste);
    return () => document.removeEventListener("paste", handleGlobalPaste);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!showVoiceMenu) return;
    function close(e: MouseEvent) {
      if (voiceMenuRef.current && !voiceMenuRef.current.contains(e.target as Node)) {
        setShowVoiceMenu(false);
      }
    }
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [showVoiceMenu]);

  function removeAttachment(i: number) {
    setAttachments((p) => p.filter((_, idx) => idx !== i));
    setAttachPreviews((p) => p.filter((_, idx) => idx !== i));
  }

  // ── Inline voice recorder (mic button → transcribe → insert text) ──
  async function startInlineRecording() {
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      inlineStreamRef.current = stream;
    } catch {
      toast("Allow the microphone in your browser to record your voice.", "bad");
      return;
    }
    inlineChunksRef.current = [];
    inlineCancelledRef.current = false;
    setInlineTranscript("");
    setInlineError("");
    const recorder = new MediaRecorder(stream);
    inlineRecorderRef.current = recorder;
    recorder.ondataavailable = e => { if (e.data.size > 0) inlineChunksRef.current.push(e.data); };
    recorder.onstop = async () => {
      inlineStreamRef.current?.getTracks().forEach(t => t.stop());
      inlineStreamRef.current = null;
      // Cancelled: throw the recording away instead of sending it.
      if (inlineCancelledRef.current) return;
      const blob = new Blob(inlineChunksRef.current, { type: recorder.mimeType || "audio/webm" });
      if (blob.size < 1000) { setInlineError("Nothing was recorded. Hold on a little longer and try again."); return; }
      setInlineBusy(true);
      try {
        const form = new FormData();
        form.append("audio", blob, "audio.webm");
        const res = await fetch("/api/transcribe", { method: "POST", body: form, headers: await signedInHeader() });
        const data = await res.json().catch(() => ({}));
        const text = typeof data.text === "string" ? data.text.trim() : "";
        if (inlineCancelledRef.current) return;
        if (res.ok && text) {
          // Straight into the message box, after anything already typed.
          setInput((prev) => (prev.trim() ? `${prev.trimEnd()} ${text}` : text));
        } else if (res.status === 429) {
          setInlineError("Voice limit reached for now. Try again later or type your message.");
        } else if (res.ok) {
          setInlineError("No speech was heard. Try again a little closer to the microphone.");
        } else {
          setInlineError("That recording could not be turned into text. Try again.");
        }
      } catch {
        if (!inlineCancelledRef.current) setInlineError("No connection. Check your internet and try again.");
      } finally {
        setInlineBusy(false);
      }
    };
    recorder.start();
    setInlineRecording(true);
  }

  function stopInlineRecording() {
    if (inlineRecorderRef.current?.state === "recording") inlineRecorderRef.current.stop();
    setInlineRecording(false);
  }

  function cancelInlineRecording() {
    inlineCancelledRef.current = true;
    setInlineBusy(false);
    setInlineError("");
    if (inlineRecorderRef.current?.state === "recording") inlineRecorderRef.current.stop();
    inlineStreamRef.current?.getTracks().forEach(t => t.stop());
    inlineStreamRef.current = null;
    setInlineRecording(false);
    setInlineTranscript("");
  }

  function sendInlineTranscript() {
    if (!inlineTranscript.trim()) return;
    setInput(inlineTranscript.trim());
    setInlineTranscript("");
  }

  // ── Voice functions (speech to text and text to speech) ──

  // Attach camera stream to <video> element when video mode mounts
  useEffect(() => {
    if (voiceActive && voiceIsVideo && micStreamRef.current && videoRef.current) {
      videoRef.current.srcObject = micStreamRef.current;
      videoRef.current.play().catch(() => {});
    }
  }, [voiceActive, voiceIsVideo]);

  async function startVoiceMode(withVideo = false) {
    setShowVoiceMenu(false);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: true,
        video: withVideo ? { facingMode: "user", width: { ideal: 1280 }, height: { ideal: 720 } } : false,
      });
      micStreamRef.current = stream;
    } catch {
      toast(withVideo ? "Allow the camera and microphone in your browser to start a video call." : "Allow the microphone in your browser to start a voice call.", "bad");
      return;
    }
    lastSpokenMsgIdRef.current = null;
    listeningActiveRef.current = false;
    voiceActiveRef.current = true;
    voiceMutedRef.current = false;
    setVoiceSeconds(0);
    setVoiceIsVideo(withVideo);
    setVoiceActive(true);
    setVoiceMuted(false);
    voiceTimerRef.current = setInterval(() => setVoiceSeconds(s => s + 1), 1000);
    setTimeout(startListeningWhisper, 300);
  }

  function startListeningWhisper() {
    if (!voiceActiveRef.current || voiceMutedRef.current || !micStreamRef.current) return;
    if (listeningActiveRef.current) return; // already listening — prevent re-entry
    listeningActiveRef.current = true;

    // AudioContext for silence detection
    const ctx = new AudioContext();
    audioContextRef.current = ctx;
    const source = ctx.createMediaStreamSource(micStreamRef.current);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 512;
    source.connect(analyser);
    analyserRef.current = analyser;

    // Use audio-only stream — avoids sending video frames to Whisper (huge files)
    const audioTracks = micStreamRef.current.getAudioTracks();
    const audioStream = new MediaStream(audioTracks);
    const recorder = new MediaRecorder(audioStream);
    mediaRecorderRef.current = recorder;
    audioChunksRef.current = [];

    recorder.ondataavailable = (e) => {
      if (e.data.size > 0) audioChunksRef.current.push(e.data);
    };

    recorder.onstop = async () => {
      listeningActiveRef.current = false;
      ctx.close().catch(() => {});
      if (!voiceActiveRef.current) return;
      const blob = new Blob(audioChunksRef.current, { type: "audio/webm" });
      if (blob.size < 2000) {
        if (voiceActiveRef.current && !voiceMutedRef.current) setTimeout(startListeningWhisper, 300);
        return;
      }
      await transcribeAndReply(blob);
    };

    recorder.start();
    setVoiceListening(true);
    setVoiceTranscript("");

    // Time-based silence detection (reliable regardless of frame rate)
    const data = new Uint8Array(analyser.frequencyBinCount);
    let hasSpeech = false;
    let silenceStart: number | null = null;

    function checkSilence() {
      if (!voiceActiveRef.current || recorder.state !== "recording") return;
      analyser.getByteFrequencyData(data);
      const avg = data.reduce((a, b) => a + b, 0) / data.length;
      if (avg > 12) {
        hasSpeech = true;
        silenceStart = null;
      } else if (avg < 8) {
        if (silenceStart === null) silenceStart = Date.now();
        const silentMs = Date.now() - silenceStart;
        const threshold = hasSpeech ? 1800 : 4000; // 1.8s after speech, 4s before
        if (silentMs > threshold) {
          recorder.stop();
          setVoiceListening(false);
          return;
        }
      } else {
        silenceStart = null;
      }
      requestAnimationFrame(checkSilence);
    }
    requestAnimationFrame(checkSilence);
  }

  async function transcribeAndReply(blob: Blob) {
    if (!voiceActiveRef.current) return;
    try {
      const form = new FormData();
      form.append("audio", blob, "audio.webm");
      const res = await fetch("/api/transcribe", { method: "POST", body: form });
      const { text } = await res.json();
      if (!text?.trim() || !voiceActiveRef.current) {
        if (voiceActiveRef.current && !voiceMutedRef.current) setTimeout(startListeningWhisper, 300);
        return;
      }
      setVoiceTranscript(text.trim());

      // Check message limit before sending
      if (!checkMsgLimit()) {
        stopVoiceMode();
        return;
      }

      // Send to AI
      const sessionId = activeSession ?? Date.now().toString();
      if (!activeSession) {
        setSessions(p => [{ id: sessionId, title: text.slice(0, 40) }, ...p]);
        setActive(sessionId);
      }
      setInput(text.trim());
      sendMessage({ text: text.trim() });
      setInput("");
    } catch {
      if (voiceActiveRef.current && !voiceMutedRef.current) setTimeout(startListeningWhisper, 500);
    }
  }

  async function speakWithTTS(text: string) {
    if (!voiceActiveRef.current) return;
    currentAudioRef.current?.pause();
    setVoiceSpeaking(true);
    try {
      const res = await fetch("/api/tts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text }),
      });
      if (!res.ok || !voiceActiveRef.current) throw new Error("tts failed");
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const audio = new Audio(url);
      currentAudioRef.current = audio;
      audio.onended = () => {
        URL.revokeObjectURL(url);
        setVoiceSpeaking(false);
        setVoiceTranscript("");
        if (voiceActiveRef.current && !voiceMutedRef.current) setTimeout(startListeningWhisper, 400);
      };
      audio.onerror = () => {
        setVoiceSpeaking(false);
        if (voiceActiveRef.current && !voiceMutedRef.current) setTimeout(startListeningWhisper, 400);
      };
      await audio.play();
    } catch {
      setVoiceSpeaking(false);
      if (voiceActiveRef.current && !voiceMutedRef.current) setTimeout(startListeningWhisper, 400);
    }
  }

  function toggleVoiceMute() {
    const next = !voiceMutedRef.current;
    voiceMutedRef.current = next;
    setVoiceMuted(next);
    if (next) {
      // Mute — stop recording
      if (mediaRecorderRef.current?.state === "recording") {
        mediaRecorderRef.current.stop();
      }
      setVoiceListening(false);
    } else {
      // Unmute — start listening again
      setTimeout(startListeningWhisper, 300);
    }
  }

  function stopVoiceMode() {
    voiceActiveRef.current = false;
    listeningActiveRef.current = false;
    lastSpokenMsgIdRef.current = null;
    if (mediaRecorderRef.current?.state === "recording") mediaRecorderRef.current.stop();
    mediaRecorderRef.current = null;
    micStreamRef.current?.getTracks().forEach(t => t.stop());
    micStreamRef.current = null;
    audioContextRef.current?.close().catch(() => {});
    audioContextRef.current = null;
    currentAudioRef.current?.pause();
    currentAudioRef.current = null;
    if (videoRef.current) { videoRef.current.srcObject = null; }
    if (voiceTimerRef.current) clearInterval(voiceTimerRef.current);
    if (silenceTimerRef.current) clearTimeout(silenceTimerRef.current);
    setVoiceActive(false);
    setVoiceListening(false);
    setVoiceTranscript("");
    setVoiceSpeaking(false);
    setVoiceSeconds(0);
    setVoiceMuted(false);
    setVoiceIsVideo(false);
  }

  // Speak AI response via TTS when in voice mode
  useEffect(() => {
    if (!voiceActive || isLoading) return;
    const lastAI = [...messages].reverse().find(m => m.role === "assistant");
    if (!lastAI) return;
    // Don't re-speak a message we've already spoken
    if (lastAI.id === lastSpokenMsgIdRef.current) return;
    const text = lastAI.parts.filter(p => p.type === "text").map(p => p.type === "text" ? p.text : "").join("").slice(0, 600);
    if (!text) return;
    lastSpokenMsgIdRef.current = lastAI.id;
    // Stop mic before speaking (avoid recording our own TTS)
    if (mediaRecorderRef.current?.state === "recording") {
      mediaRecorderRef.current.stop();
    }
    listeningActiveRef.current = false;
    setVoiceListening(false);
    speakWithTTS(text);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [messages, isLoading]);

  // Returns true if allowed to send, false if limit hit (shows modal)
  function checkMsgLimit(): boolean {
    if (authLoading) return true; // sign-in not restored yet: the server decides
    if (!user) {
      const count = guestCount();
      if (count >= PLANS.guest.messages!.limit) {
        // The chat stays open through sign-in and moves into the account (see the session loader).
        setShowLimitModal("login");
        return false;
      }
      localStorage.setItem("tatai_guest_msgs", String(count + 1));
      if (count === 0) localStorage.setItem("tatai_guest_since", String(Date.now()));
    } else if (!isPro) {
      const WINDOW_MS = PLANS.free.messages!.windowSec * 1000;
      const FREE_LIMIT = PLANS.free.messages!.limit;
      const key = `tatai_free_msgs_${user.uid}`;
      const stored = localStorage.getItem(key);
      let win: { start: number; count: number } = stored ? JSON.parse(stored) : { start: Date.now(), count: 0 };
      const now = Date.now();
      if (now - win.start >= WINDOW_MS) win = { start: now, count: 0 };
      if (win.count >= FREE_LIMIT) {
        setMsgLimitResetAt(win.start + WINDOW_MS);
        setShowLimitModal("upgrade");
        return false;
      }
      win.count++;
      localStorage.setItem(key, JSON.stringify(win));
    }
    return true;
  }

  function formatTimeRemaining(resetAt: number): string {
    const diff = Math.max(0, resetAt - Date.now());
    const hours = Math.floor(diff / (60 * 60 * 1000));
    const minutes = Math.floor((diff % (60 * 60 * 1000)) / (60 * 1000));
    if (hours > 0) return `${hours}h ${minutes}m`;
    return `${minutes} minute${minutes !== 1 ? "s" : ""}`;
  }

  function handleSend() {
    if ((!input.trim() && attachments.length === 0) || isLoading) return;

    const text = input.trim();

    // Image requests go to the assistant like everything else. It used to be
    // detected here by keyword and the raw words ("make for me logo") were sent
    // straight to the image generator, which produced nonsense. The assistant
    // now asks what is needed and writes a proper image prompt itself.

    if (!checkMsgLimit()) return;
    const titleText = text || (attachments[0]?.name ?? "File upload");

    let sessionId = activeSession;
    if (messages.length === 0 || !sessionId) {
      loadSeqRef.current++; // a chat still being fetched must not land on top of this new one
      sessionId = Date.now().toString();
      const newSession = { id: sessionId, title: titleText.slice(0, 40) };
      setSessions((p) => [newSession, ...p]);
      setActive(sessionId);
    }

    if (attachments.length > 0) {
      const names = attachments.map((f) => f.name);
      const capturedNames = names;

      // Separate images (vision) from text-readable files
      const imageFiles = attachments.filter(f => f.type.startsWith("image/"));
      const textFiles = attachments.filter(f => !f.type.startsWith("image/"));

      // Read all text files; PDFs go through parse-pdf API, others use FileReader
      const readPromises = textFiles.map(f => new Promise<string>((resolve) => {
        if (f.type === "application/pdf" || f.name.endsWith(".pdf")) {
          const form = new FormData();
          form.append("file", f);
          fetch("/api/parse-pdf", { method: "POST", body: form })
            .then(r => r.json())
            .then(data => {
              if (data.text) {
                resolve(`\n\n--- PDF: ${f.name} (${data.pages} pages) ---\n${data.text}\n--- End of ${f.name} ---`);
              } else {
                resolve(`\n\n[Could not extract text from ${f.name}: ${data.error ?? "unknown error"}]`);
              }
            })
            .catch(() => resolve(`\n\n[Failed to read PDF: ${f.name}]`));
        } else {
          const reader = new FileReader();
          reader.onload = (e) => resolve(
            `\n\n--- File: ${f.name} ---\n${e.target?.result as string}\n--- End of ${f.name} ---`
          );
          reader.onerror = () => resolve(`\n\n[Could not read file: ${f.name}]`);
          reader.readAsText(f);
        }
      }));

      Promise.all(readPromises).then((fileContents) => {
        const combinedText = text + fileContents.join("");

        setTimeout(() => {
          setMsgFileNames(prev => {
            const lastUserMsg = [...chat.messages].reverse().find(m => m.role === "user");
            if (lastUserMsg) return { ...prev, [lastUserMsg.id]: capturedNames };
            return prev;
          });
        }, 200);

        if (imageFiles.length > 0) {
          const dt = new DataTransfer();
          imageFiles.forEach(f => dt.items.add(f));
          sendMessage({ text: combinedText, files: dt.files });
        } else {
          sendMessage({ text: combinedText });
        }
      });
    } else {
      sendMessage({ text });
    }


    setInput("");
    setAttachments([]);
    setAttachPreviews([]);
    if (textareaRef.current) { textareaRef.current.style.height = "auto"; }
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); handleSend(); }
  }

  /** Ask again for the last reply (or for a reply that never came). Attachments are sent again too. */
  // A request typed on the design canvas goes into this chat like any other message, under the same limits.
  useEffect(() => {
    askFromCanvasRef.current = (text) => {
      if (isBusy(chat)) { toast("tatAI is still answering. Send this when it has finished.", "plain"); return false; }
      if (!checkMsgLimit()) return false;
      void sendMessageRef.current({ text });
      return true;
    };
  });

  function regenerateLast() {
    openPanel(null); // the project it showed is about to be written again
    if (isLoading || messages.length === 0) return;
    setChatError(null);
    void regenerate();
  }

  function newChat() {
    resetChat();
    setInput("");
    setAttachments([]);
    setAttachPreviews([]);
    if (textareaRef.current) textareaRef.current.focus();
  }

  async function loadSession(id: string) {
    if (id === live.sessionId && chat.messages.length > 0) return; // already open
    resetChat();
    const seq = loadSeqRef.current;
    setActive(id);
    const show = (list: unknown) => {
      if (seq !== loadSeqRef.current || !Array.isArray(list)) return false; // another chat was opened meanwhile
      chat.messages = list as UIMessage[];
      return true;
    };
    try {
      if (user) {
        const token = await user.getIdToken();
        const res = await fetch(`/api/conversations?id=${id}`, { headers: { Authorization: `Bearer ${token}` } });
        if (res.ok) {
          const data = await res.json();
          if (show(data.messages)) return;
        }
      }
      // Fallback: localStorage
      const saved = localStorage.getItem(`tatai_msgs_${user?.uid}_${id}`);
      if (saved) show(JSON.parse(saved));
    } catch {}
  }

  function deleteSession(id: string, e: React.MouseEvent) {
    e.stopPropagation();
    setSessions(p => p.filter(s => s.id !== id));
    try { localStorage.removeItem(`tatai_msgs_${user?.uid}_${id}`); } catch {}
    if (user) {
      user.getIdToken().then(token =>
        fetch(`/api/conversations?id=${id}`, { method: "DELETE", headers: { Authorization: `Bearer ${token}` } })
      ).catch(() => {});
    }
    if (activeSession === id) {
      // Nothing of it is saved again, even when a reply was still being written.
      if (isBusy(chat)) void chat.stop();
      live.sessionId = null;
      newChat();
    }
    // Update persisted list
    if (storageKey) {
      try {
        const updated = sessions.filter(s => s.id !== id);
        localStorage.setItem(storageKey, JSON.stringify(updated));
      } catch {}
    }
  }

  /** Keep a change to a chat's name or pin with the account, not only in this browser. */
  function patchConversation(id: string, change: { title?: string; pinned?: boolean }) {
    if (!user) return;
    user.getIdToken().then((token) =>
      fetch("/api/conversations", { method: "PATCH", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` }, body: JSON.stringify({ id, ...change }) })
    ).catch(() => {});
  }

  function pinSession(id: string) {
    patchConversation(id, { pinned: !sessions.find((s) => s.id === id)?.pinned });
    setSessions(p => {
      const updated = p.map(s => s.id === id ? { ...s, pinned: !s.pinned } : s);
      const pinned = updated.filter(s => s.pinned);
      const rest = updated.filter(s => !s.pinned);
      const final = [...pinned, ...rest];
      if (storageKey) { try { localStorage.setItem(storageKey, JSON.stringify(final)); } catch {} }
      return final;
    });
    setCtxMenu(null);
  }

  function startRename(id: string, currentTitle: string) {
    setRenamingId(id);
    setRenameValue(currentTitle);
    setCtxMenu(null);
  }

  function commitRename(id: string) {
    if (!renameValue.trim()) { setRenamingId(null); return; }
    if (id === live.sessionId) live.title = renameValue.trim();
    patchConversation(id, { title: renameValue.trim() });
    setSessions(p => {
      const updated = p.map(s => s.id === id ? { ...s, title: renameValue.trim() } : s);
      if (storageKey) { try { localStorage.setItem(storageKey, JSON.stringify(updated)); } catch {} }
      return updated;
    });
    setRenamingId(null);
  }

  async function shareSession(id: string) {
    setCtxMenu(null);
    try {
      const session = sessions.find(s => s.id === id);

      // Get messages: prefer in-memory (if active), else fetch from API
      let rawMsgs: typeof messages = [];
      if (id === activeSession && messages.length > 0) {
        rawMsgs = messages;
      } else if (user) {
        const token = await user.getIdToken();
        const res = await fetch(`/api/conversations?id=${id}`, { headers: { Authorization: `Bearer ${token}` } });
        if (res.ok) {
          const data = await res.json();
          rawMsgs = data.messages ?? [];
        }
      }

      const plainMsgs = rawMsgs.map((m: any) => ({
        role: m.role as string,
        content: Array.isArray(m.parts)
          ? m.parts.filter((p: any) => p.type === "text").map((p: any) => p.text ?? "").join("")
          : (m.content ?? ""),
      })).filter((m: any) => m.content);

      const shareRes = await fetch("/api/share", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messages: plainMsgs, title: session?.title || "Shared Chat" }),
      });
      const data = await shareRes.json();
      const url = (shareRes.ok && data.url)
        ? `${window.location.origin}${data.url}`
        : `${window.location.origin}/?chat=${id}`;
      await navigator.clipboard.writeText(url);
    } catch {
      navigator.clipboard.writeText(`${window.location.origin}/?chat=${id}`);
    }
  }

  async function createProject() {
    if (!newProjectName.trim() || !user) return;
    try {
      const token = await user.getIdToken();
      const res = await fetch("/api/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ name: newProjectName.trim(), icon: newProjectIcon }),
      });
      const project = await res.json();
      setProjects(p => [...p, project]);
    } catch {}
    setShowNewProject(false);
    setNewProjectName("");
    setNewProjectIcon("📁");
  }

  async function deleteProject(id: string) {
    setProjects(p => p.filter(x => x.id !== id));
    if (activeProject === id) setActiveProject(null);
    if (!user) return;
    const token = await user.getIdToken();
    fetch(`/api/projects?id=${id}`, { method: "DELETE", headers: { Authorization: `Bearer ${token}` } }).catch(() => {});
  }

  async function moveSessionToProject(sessionId: string, projectId: string | null) {
    setSessions(p => p.map(s => s.id === sessionId ? { ...s, projectId: projectId ?? undefined } : s));
    setCtxMenu(null);
    setMoveMenu(null);
    if (!user) return;
    const token = await user.getIdToken();
    fetch("/api/conversations", {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ id: sessionId, projectId }),
    }).catch(() => {});
  }

  function closeSidebarOnMobile() {
    if (isMobile) setSidebarOpen(false);
  }

  return (
    <div className="flex h-full bg-white dark:bg-ink-800 overflow-hidden" dir={isRTL ? "rtl" : "ltr"}>

      {/* ── Mobile backdrop ── */}
      {isMobile && sidebarOpen && (
        <div
          className="fixed inset-0 z-30 bg-black/40 backdrop-blur-sm"
          onClick={() => setSidebarOpen(false)}
        />
      )}

      {/* ── Sidebar ── */}
      <aside className={`
        ${isMobile
          ? `fixed left-0 top-0 bottom-0 z-40 w-[272px] transform transition-transform duration-300 ease-out ${sidebarOpen ? "translate-x-0 shadow-2xl" : "-translate-x-full"}`
          : `${sidebarOpen ? "w-[256px]" : "w-0"} transition-all duration-200 overflow-hidden flex-shrink-0`}
        flex flex-col bg-neutral-50 dark:bg-ink-900 h-full border-r border-neutral-200/60 dark:border-white/[0.05]
      `}>
        {/* Sidebar header */}
        <div className="flex items-center justify-between px-4 py-3">
          <div className="flex items-center gap-2">
            <TataILogo className="w-7 h-7" />
            <span className="font-semibold text-[15px] text-neutral-900 dark:text-white">tatAI</span>
          </div>
          <button onClick={() => setSidebarOpen(false)} title="Close sidebar" aria-label="Close sidebar" className="w-8 h-8 rounded-lg flex items-center justify-center hover:bg-neutral-200/70 dark:hover:bg-white/[0.08] transition-colors text-neutral-500 dark:text-white/50">
            <PanelLeft className="w-4 h-4" />
          </button>
        </div>

        {/* Primary actions */}
        <nav className="px-2 pb-2" aria-label="Main">
          <button
            onClick={() => { newChat(); closeSidebarOnMobile(); }}
            className="w-full flex items-center gap-2.5 px-3 h-9 rounded-[10px] text-[14px] text-neutral-800 dark:text-white/85 hover:bg-neutral-200/60 dark:hover:bg-white/[0.06] transition-colors text-left"
          >
            <SquarePen className="w-4 h-4 flex-shrink-0" />
            New chat
          </button>
          <button
            onClick={() => { router.push("/library"); closeSidebarOnMobile(); }}
            className="w-full flex items-center gap-2.5 px-3 h-9 rounded-[10px] text-[14px] text-neutral-800 dark:text-white/85 hover:bg-neutral-200/60 dark:hover:bg-white/[0.06] transition-colors text-left"
          >
            <Images className="w-4 h-4 flex-shrink-0" />
            Library
          </button>
          <button
            onClick={() => { router.push("/plugins"); closeSidebarOnMobile(); }}
            className="w-full flex items-center gap-2.5 px-3 h-9 rounded-[10px] text-[14px] text-neutral-800 dark:text-white/85 hover:bg-neutral-200/60 dark:hover:bg-white/[0.06] transition-colors text-left"
          >
            <Puzzle className="w-4 h-4 flex-shrink-0" />
            Plugins
          </button>
        </nav>

        {/* Chat history + Projects */}
        <div className="flex-1 overflow-y-auto px-2 py-1" onClick={() => { setCtxMenu(null); setMoveMenu(null); }}>

          {/* Projects section — only for logged-in users */}
          {user && (
            <>
              <div className="flex items-center justify-between px-2 pt-2 pb-1">
                <span className="text-[11px] font-medium text-neutral-400 dark:text-white/25">{t.projects}</span>
                <button
                  onClick={e => { e.stopPropagation(); setShowNewProject(true); }}
                  className="w-5 h-5 flex items-center justify-center rounded hover:bg-neutral-200 dark:hover:bg-white/[0.08] transition-colors text-neutral-400 dark:text-white/30"
                  title={t.newProject}
                >
                  <Plus className="w-3 h-3" />
                </button>
              </div>
              {projects.map(p => (
                <button
                  key={p.id}
                  onClick={e => { e.stopPropagation(); setActiveProject(activeProject === p.id ? null : p.id); }}
                  className={`w-full flex items-center gap-2 px-3 py-2 rounded-xl text-[13px] transition-colors text-left group ${
                    activeProject === p.id
                      ? "bg-brand-50 dark:bg-brand-500/10 text-brand-700 dark:text-brand-400"
                      : "text-neutral-600 dark:text-white/50 hover:bg-neutral-100 dark:hover:bg-white/[0.05] hover:text-neutral-900 dark:hover:text-white/80"
                  }`}
                >
                  <span className="text-base leading-none">{p.icon}</span>
                  <span className="flex-1 truncate font-medium">{p.name}</span>
                  <span className="text-[10px] opacity-50 tabular-nums">{sessions.filter(s => s.projectId === p.id).length}</span>
                </button>
              ))}
              {projects.length === 0 && (
                <button
                  onClick={e => { e.stopPropagation(); setShowNewProject(true); }}
                  className="w-full flex items-center gap-2 px-3 py-2 rounded-xl text-[12px] text-neutral-400 dark:text-white/20 hover:text-neutral-600 dark:hover:text-white/40 transition-colors"
                >
                  <FolderPlus className="w-3.5 h-3.5" />
                  {t.newProject}
                </button>
              )}
              <div className="mx-2 my-2 h-px bg-neutral-200 dark:bg-white/[0.05]" />
            </>
          )}

          {/* Sessions — filtered by activeProject if one is selected */}
          {(() => {
            const filtered = activeProject
              ? sessions.filter(s => s.projectId === activeProject)
              : sessions;
            const pinned = filtered.filter(s => s.pinned);
            const unpinned = filtered.filter(s => !s.pinned);
            return (
              <>
                {activeProject && (
                  <div className="flex items-center gap-1.5 px-2 pb-1">
                    <button onClick={() => setActiveProject(null)} className="text-[11px] text-brand-500 hover:underline">{t.backToChats}</button>
                    <span className="text-[11px] text-neutral-400 dark:text-white/25">/ {projects.find(p => p.id === activeProject)?.name}</span>
                  </div>
                )}
                {!activeProject && (
                  <p className="text-[11px] font-medium text-neutral-400 dark:text-white/25 px-2 pb-1">{t.allChats}</p>
                )}
                {pinned.length > 0 && (
                  <p className="text-[11px] font-medium text-neutral-400 dark:text-white/25 px-2 pt-1 pb-1">{t.pinned}</p>
                )}
                {pinned.map(s => (
                  <SessionRow key={s.id} s={s} activeSession={activeSession} renamingId={renamingId} renameValue={renameValue} setRenameValue={setRenameValue} commitRename={commitRename} loadSession={loadSession} closeSidebarOnMobile={closeSidebarOnMobile} setCtxMenu={setCtxMenu} />
                ))}
                {unpinned.map(s => (
                  <SessionRow key={s.id} s={s} activeSession={activeSession} renamingId={renamingId} renameValue={renameValue} setRenameValue={setRenameValue} commitRename={commitRename} loadSession={loadSession} closeSidebarOnMobile={closeSidebarOnMobile} setCtxMenu={setCtxMenu} />
                ))}
              </>
            );
          })()}
        </div>

        {/* Context menu */}
        {ctxMenu && (() => {
          const s = sessions.find(x => x.id === ctxMenu.id);
          if (!s) return null;
          return (
            <div
              className="fixed z-[200] bg-white dark:bg-ink-800 border border-neutral-200 dark:border-white/[0.08] rounded-xl shadow-xl py-1 w-44"
              style={{ top: ctxMenu.y, left: ctxMenu.x }}
              onClick={e => e.stopPropagation()}
            >
              <button onClick={() => shareSession(s.id)} className="w-full flex items-center gap-2.5 px-3 py-2 text-[13px] text-neutral-700 dark:text-white/70 hover:bg-neutral-100 dark:hover:bg-white/[0.07] transition-colors">
                <Link className="w-3.5 h-3.5" /> {t.shareLink}
              </button>
              <button onClick={() => startRename(s.id, s.title)} className="w-full flex items-center gap-2.5 px-3 py-2 text-[13px] text-neutral-700 dark:text-white/70 hover:bg-neutral-100 dark:hover:bg-white/[0.07] transition-colors">
                <Pencil className="w-3.5 h-3.5" /> {t.rename}
              </button>
              <button onClick={() => pinSession(s.id)} className="w-full flex items-center gap-2.5 px-3 py-2 text-[13px] text-neutral-700 dark:text-white/70 hover:bg-neutral-100 dark:hover:bg-white/[0.07] transition-colors">
                <Pin className="w-3.5 h-3.5" /> {s.pinned ? t.unpin : t.pin}
              </button>
              {user && (
                <button
                  onClick={e => { e.stopPropagation(); setMoveMenu({ sessionId: s.id, x: ctxMenu.x + 176, y: ctxMenu.y }); }}
                  className="w-full flex items-center gap-2.5 px-3 py-2 text-[13px] text-neutral-700 dark:text-white/70 hover:bg-neutral-100 dark:hover:bg-white/[0.07] transition-colors"
                >
                  <Folder className="w-3.5 h-3.5" />
                  <span className="flex-1">{t.moveToProject}</span>
                  <ChevronRight className="w-3 h-3 opacity-40" />
                </button>
              )}
              <div className="my-1 mx-2 h-px bg-neutral-200 dark:bg-white/[0.06]" />
              <button onClick={(e) => { deleteSession(s.id, e); setCtxMenu(null); }} className="w-full flex items-center gap-2.5 px-3 py-2 text-[13px] text-red-500 hover:bg-red-50 dark:hover:bg-red-500/10 transition-colors">
                <Trash2 className="w-3.5 h-3.5" /> {t.delete}
              </button>
            </div>
          );
        })()}

        {/* Move to Project submenu */}
        {moveMenu && (() => {
          const s = sessions.find(x => x.id === moveMenu.sessionId);
          if (!s) return null;
          // Clamp x so it doesn't go off-screen
          const x = Math.min(moveMenu.x, window.innerWidth - 192);
          return (
            <div
              className="fixed z-[201] bg-white dark:bg-ink-800 border border-neutral-200 dark:border-white/[0.08] rounded-xl shadow-xl py-1 w-48"
              style={{ top: moveMenu.y, left: x }}
              onClick={e => e.stopPropagation()}
            >
              <p className="text-[11px] font-medium text-neutral-400 dark:text-white/25 px-3 py-1.5">{t.moveTo}</p>
              {s.projectId && (
                <button
                  onClick={() => moveSessionToProject(s.id, null)}
                  className="w-full flex items-center gap-2.5 px-3 py-2 text-[13px] text-neutral-600 dark:text-white/60 hover:bg-neutral-100 dark:hover:bg-white/[0.07] transition-colors"
                >
                  <span className="text-base">📤</span> {t.removeFromProject}
                </button>
              )}
              {projects.map(p => (
                <button
                  key={p.id}
                  onClick={() => moveSessionToProject(s.id, p.id)}
                  className={`w-full flex items-center gap-2.5 px-3 py-2 text-[13px] hover:bg-neutral-100 dark:hover:bg-white/[0.07] transition-colors ${
                    s.projectId === p.id ? "text-brand-600 dark:text-brand-400 font-medium" : "text-neutral-700 dark:text-white/70"
                  }`}
                >
                  <span className="text-base">{p.icon}</span>
                  <span className="flex-1 truncate">{p.name}</span>
                  {s.projectId === p.id && <Check className="w-3 h-3" />}
                </button>
              ))}
              <div className="my-1 mx-2 h-px bg-neutral-200 dark:bg-white/[0.06]" />
              <button
                onClick={() => { setMoveMenu(null); setCtxMenu(null); setShowNewProject(true); }}
                className="w-full flex items-center gap-2.5 px-3 py-2 text-[13px] text-brand-600 dark:text-brand-400 hover:bg-brand-50 dark:hover:bg-brand-500/10 transition-colors"
              >
                <FolderPlus className="w-3.5 h-3.5" /> {t.newProject}
              </button>
            </div>
          );
        })()}

        {/* ── Bottom: the account row. Everything else lives in its menu, not in a long list. ── */}
        <div className="relative px-2 pt-1.5 pb-2 border-t border-neutral-200/70 dark:border-white/[0.06]">
          {menuOpen && (
            <>
              <div className="fixed inset-0 z-40" onClick={() => setMenuOpen(false)} />
              <div role="menu" className="absolute z-50 bottom-full left-2 right-2 mb-1.5 p-1.5 rounded-2xl bg-white dark:bg-ink-850 border border-neutral-200/80 dark:border-white/[0.08] shadow-[0_12px_40px_rgba(0,0,0,0.18)]">
                {user?.email && <p className="px-2.5 pt-1.5 pb-2 text-[12px] text-neutral-400 dark:text-white/35 truncate">{user.email}</p>}
                {!isPro && (
                  <button role="menuitem" onClick={() => { setMenuOpen(false); router.push("/upgrade"); closeSidebarOnMobile(); }} className="w-full flex items-center gap-2.5 px-2.5 h-9 rounded-[10px] text-[13.5px] text-neutral-800 dark:text-white/85 hover:bg-neutral-100 dark:hover:bg-white/[0.06] transition-colors text-left">
                    <Crown className="w-4 h-4 flex-shrink-0 text-amber-500" />
                    {t.upgrade}
                  </button>
                )}
                {BOTTOM_LINK_DEFS.filter(({ key }) => user || key !== "settings").map(({ icon: Icon, key, href }) => (
                  <button role="menuitem" key={key} onClick={() => { setMenuOpen(false); router.push(href); closeSidebarOnMobile(); }} className="w-full flex items-center gap-2.5 px-2.5 h-9 rounded-[10px] text-[13.5px] text-neutral-800 dark:text-white/85 hover:bg-neutral-100 dark:hover:bg-white/[0.06] transition-colors text-left">
                    <Icon className="w-4 h-4 flex-shrink-0 text-neutral-500 dark:text-white/45" />
                    {t[key]}
                  </button>
                ))}
                {user && (
                  <>
                    <div className="mx-2 my-1 h-px bg-neutral-200/80 dark:bg-white/[0.06]" />
                    <button role="menuitem" onClick={() => { logout(); setMenuOpen(false); }} className="w-full flex items-center gap-2.5 px-2.5 h-9 rounded-[10px] text-[13.5px] text-neutral-800 dark:text-white/85 hover:bg-neutral-100 dark:hover:bg-white/[0.06] transition-colors text-left">
                      <LogOut className="w-4 h-4 flex-shrink-0 text-neutral-500 dark:text-white/45" />
                      {t.signOut}
                    </button>
                  </>
                )}
              </div>
            </>
          )}

          {authLoading ? (
            <div className="flex items-center gap-3 px-2 h-12">
              <div className="w-8 h-8 rounded-full bg-neutral-200 dark:bg-white/[0.07] animate-pulse flex-shrink-0" />
              <div className="h-2.5 w-24 rounded-full bg-neutral-200 dark:bg-white/[0.07] animate-pulse" />
            </div>
          ) : user ? (
            <button
              onClick={() => setMenuOpen((v) => !v)}
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              className="w-full flex items-center gap-2.5 px-2 h-12 rounded-xl hover:bg-neutral-200/60 dark:hover:bg-white/[0.06] transition-colors"
            >
              {user.photoURL ? (
                <img src={user.photoURL} alt="" className="w-8 h-8 rounded-full flex-shrink-0 object-cover ring-1 ring-black/5 dark:ring-white/10" />
              ) : (
                <div className="w-8 h-8 rounded-full bg-neutral-800 dark:bg-white/[0.14] flex items-center justify-center flex-shrink-0">
                  <span className="text-white text-[13px] font-semibold">{getDisplayName(user)[0].toUpperCase()}</span>
                </div>
              )}
              <div className="flex-1 text-left min-w-0">
                <p className="text-[13.5px] font-medium text-neutral-900 dark:text-white/90 truncate leading-tight">{getDisplayName(user)}</p>
                <p className="text-[11.5px] text-neutral-500 dark:text-white/40 truncate mt-0.5">{isPro ? "Pro" : "Free"}</p>
              </div>
              <ChevronsUpDown className="w-3.5 h-3.5 text-neutral-400 dark:text-white/30 flex-shrink-0" />
            </button>
          ) : (
            <div className="flex items-center gap-1.5">
              <button
                onClick={() => setShowLogin(true)}
                className="flex-1 h-10 rounded-full bg-neutral-900 dark:bg-white text-white dark:text-neutral-900 text-[13.5px] font-medium hover:opacity-90 transition-opacity"
              >
                {t.signIn}
              </button>
              <button
                onClick={() => setMenuOpen((v) => !v)}
                aria-haspopup="menu"
                aria-expanded={menuOpen}
                aria-label="More"
                className="w-10 h-10 rounded-full flex items-center justify-center text-neutral-600 dark:text-white/60 hover:bg-neutral-200/60 dark:hover:bg-white/[0.06] transition-colors flex-shrink-0"
              >
                <MoreHorizontal className="w-4 h-4" />
              </button>
            </div>
          )}
        </div>
      </aside>

      {/* ── Main area ── */}
      <main
        className="flex-1 flex flex-col min-w-0 relative bg-white dark:bg-ink-800"
        onDragEnter={handleDragEnter}
        onDragLeave={handleDragLeave}
        onDragOver={handleDragOver}
        onDrop={handleDrop}
      >
        {/* ── Drop overlay ── */}
        {isDragging && (
          <div className="absolute inset-0 z-50 flex flex-col items-center justify-center bg-brand-500/10 dark:bg-brand-400/10 border-2 border-dashed border-brand-500 dark:border-brand-400 rounded-none pointer-events-none">
            <div className="bg-white dark:bg-ink-850 rounded-2xl px-8 py-6 shadow-2xl border border-brand-200 dark:border-brand-500/30 flex flex-col items-center gap-3">
              <div className="w-14 h-14 rounded-2xl bg-brand-50 dark:bg-brand-500/10 flex items-center justify-center">
                <Paperclip className="w-7 h-7 text-brand-500" />
              </div>
              <p className="text-[16px] font-bold text-neutral-900 dark:text-white">Drop files here</p>
              <p className="text-sm text-neutral-500 dark:text-neutral-400">Images, PDFs, code files — anything</p>
            </div>
          </div>
        )}

        {/* Top bar */}
        <header className="flex items-center gap-2 px-3 py-2.5">
          {/* Left: open the sidebar and start a chat, shown while the sidebar is closed (it has its own). */}
          <div className={`flex items-center gap-0.5 flex-shrink-0 ${sidebarOpen && !isMobile ? "invisible w-9" : ""}`}>
            <button
              onClick={() => setSidebarOpen((v) => !v)}
              aria-label="Open sidebar"
              title="Open sidebar"
              className="w-9 h-9 rounded-xl flex items-center justify-center hover:bg-neutral-100 dark:hover:bg-white/[0.08] transition-colors text-neutral-500 dark:text-white/50"
            >
              <PanelLeft className="w-4 h-4" />
            </button>
            {!isMobile && (
              <button
                onClick={newChat}
                aria-label="New chat"
                title="New chat"
                className="w-9 h-9 rounded-xl flex items-center justify-center hover:bg-neutral-100 dark:hover:bg-white/[0.08] transition-colors text-neutral-500 dark:text-white/50"
              >
                <SquarePen className="w-4 h-4" />
              </button>
            )}
          </div>

          {/* Center: model picker */}
          <div className="flex-1 flex items-center justify-center">
            <div className="relative">
              <button
                onClick={() => setModelDropOpen(v => !v)}
                aria-haspopup="listbox"
                aria-expanded={modelDropOpen}
                className="flex items-center gap-1.5 pl-3 pr-2.5 py-1.5 rounded-full hover:bg-neutral-100 dark:hover:bg-white/[0.07] transition-colors group"
              >
                <span className="font-semibold text-neutral-900 dark:text-white text-[15px] tracking-[-0.01em]">tatAI</span>
                <span className="text-[15px] text-neutral-500 dark:text-white/55">{activeModelDef.short}</span>
                <ChevronDown className={`w-3.5 h-3.5 text-neutral-400 dark:text-white/35 transition-transform ${modelDropOpen ? "rotate-180" : ""}`} />
              </button>

              {modelDropOpen && (
                <>
                  <div className="fixed inset-0 z-30" onClick={() => setModelDropOpen(false)} />
                  <div role="listbox" aria-label="Model" className="absolute top-full mt-2 left-1/2 -translate-x-1/2 z-40 w-[304px] max-w-[calc(100vw-24px)] p-1.5 bg-white dark:bg-ink-850 border border-neutral-200/80 dark:border-white/[0.08] rounded-2xl shadow-[0_12px_40px_rgba(0,0,0,0.16)]">
                    {TATAI_MODELS.map((m) => {
                      const Icon = m.icon;
                      const isActive = m.id === effectiveModel;
                      const locked = m.pro && !isPro;
                      return (
                        <button
                          key={m.id}
                          role="option"
                          aria-selected={isActive}
                          onClick={() => {
                            setModelDropOpen(false);
                            if (locked) { router.push("/upgrade"); return; }
                            setSelectedModel(m.id);
                          }}
                          className={`w-full flex items-center gap-3 px-2.5 py-2.5 rounded-xl text-left transition-colors hover:bg-neutral-100 dark:hover:bg-white/[0.06] ${isActive ? "bg-neutral-100/70 dark:bg-white/[0.04]" : ""}`}
                        >
                          <span className={`w-9 h-9 rounded-[10px] flex items-center justify-center flex-shrink-0 ${m.pro ? "bg-neutral-900 text-white dark:bg-white dark:text-neutral-900" : "bg-brand-500 text-white"}`}>
                            <Icon className="w-[18px] h-[18px]" />
                          </span>
                          <span className="flex-1 min-w-0">
                            <span className="flex items-center gap-1.5">
                              <span className="text-[14px] font-semibold text-neutral-900 dark:text-white">{m.name}</span>
                              {m.pro && <span className="text-[10px] font-semibold tracking-wide px-1.5 py-[1px] rounded-full bg-amber-100 text-amber-700 dark:bg-amber-400/15 dark:text-amber-300">PRO</span>}
                            </span>
                            <span className="block text-[12.5px] leading-snug text-neutral-500 dark:text-white/50">{m.tagline}</span>
                          </span>
                          {locked ? (
                            <span className="text-[12px] font-medium text-brand-600 dark:text-brand-300 flex-shrink-0">Upgrade</span>
                          ) : isActive ? (
                            <Check className="w-4 h-4 text-brand-500 flex-shrink-0" />
                          ) : null}
                        </button>
                      );
                    })}
                  </div>
                </>
              )}
            </div>
          </div>

          {/* Right: Upgrade button (non-pro) + new chat (mobile) */}
          <div className="flex items-center gap-1.5 flex-shrink-0">
            {!isPro && (
              <button
                onClick={() => router.push("/upgrade")}
                className="hidden sm:flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-brand-50 dark:bg-brand-500/15 text-brand-700 dark:text-brand-300 text-[12.5px] font-medium hover:bg-brand-100 dark:hover:bg-brand-500/25 transition-colors"
              >
                <Crown className="w-3 h-3" />
                {t.upgrade}
              </button>
            )}
            {isMobile && (
              <button
                onClick={() => { newChat(); closeSidebarOnMobile(); }}
                className="w-9 h-9 rounded-xl flex items-center justify-center hover:bg-neutral-100 dark:hover:bg-white/[0.08] transition-colors text-neutral-400 dark:text-white/40"
              >
                <Plus className="w-4 h-4" />
              </button>
            )}
          </div>
        </header>

        {/* Messages / Welcome */}
        <div className={`relative min-h-0 flex flex-col ${messages.length === 0 ? "flex-1 sm:flex-[0.72]" : "flex-1"}`}>
        <div
          ref={scrollBoxRef}
          onScroll={onScrollBox}
          onWheel={(e) => { if (e.deltaY < 0) markScrollIntent(); }}
          onTouchMove={markScrollIntent}
          onKeyDown={(e) => { if (["ArrowUp", "PageUp", "Home"].includes(e.key)) markScrollIntent(); }}
          className="flex-1 min-h-0 overflow-y-auto overscroll-contain"
        >
          {messages.length === 0 ? (
            /* ── Welcome screen: greeting sits directly above the composer ── */
            <div className="flex flex-col items-center justify-end min-h-full px-4 pb-5 sm:pb-7 pt-10">
              <TataILogo className="w-11 h-11 mb-6 shadow-[0_8px_24px_-8px_rgba(124,92,255,0.55)]" />
              <h1 className="text-[28px] sm:text-[38px] font-semibold tracking-[-0.03em] text-neutral-900 dark:text-white text-center leading-[1.1]">
                {t.howCanIHelp}
              </h1>
              <p className="text-neutral-500 dark:text-white/45 text-[14px] sm:text-[15px] mt-2 text-center max-w-[380px] leading-relaxed">
                {t.alwaysReady}
              </p>
            </div>
          ) : (
            /* ── Conversation ── */
            <div ref={scrollContentRef} className="max-w-[760px] mx-auto px-3 sm:px-4 py-4 sm:py-6 space-y-5 sm:space-y-6">
              {messages.map((m) => (
                // A reply with no words yet is not drawn: the "Thinking" line below stands in for it.
                waitingForText && m.id === lastMessage?.id && m.role === "assistant" ? null :
                <div key={m.id} className={`flex gap-2.5 sm:gap-4 ${m.role === "user" ? "flex-row-reverse" : ""}`}>
                  {/* Only the assistant gets a mark; your own messages are just the bubble */}
                  {m.role === "assistant" && (
                    <TataILogo className="w-7 h-7 sm:w-8 sm:h-8 flex-shrink-0 mt-1" />
                  )}

                  <div className={`flex-1 min-w-0 ${m.role === "user" ? "flex justify-end" : ""}`}>
                    {m.role === "user" ? (
                      <div className="max-w-[88%] sm:max-w-[80%] flex flex-col gap-2 items-end">
                        {/* File/image parts */}
                        {m.parts.filter(p => p.type === "file").map((part, i) => {
                          if (part.type !== "file") return null;
                          const mime = part.mediaType ?? "";
                          const isImage = mime.startsWith("image/");
                          const storedNames = msgFileNames[m.id];
                          const fileName = storedNames?.[i] ?? null;

                          if (isImage) {
                            return (
                              <div key={i} className="relative group">
                                <img
                                  src={part.url ?? ""}
                                  alt={fileName ?? "uploaded image"}
                                  className="max-w-[220px] sm:max-w-[300px] rounded-2xl rounded-tr-sm object-cover shadow-sm border border-black/5 dark:border-white/[0.06]"
                                />
                                {fileName && (
                                  <div className="absolute bottom-0 left-0 right-0 bg-gradient-to-t from-black/50 to-transparent rounded-b-2xl px-2.5 py-1.5 opacity-0 group-hover:opacity-100 transition-opacity">
                                    <p className="text-white text-[11px] truncate">{fileName}</p>
                                  </div>
                                )}
                              </div>
                            );
                          }

                          const info = fileTypeInfo(mime, fileName ?? "");
                          const label = fileName ? fileName : info.label;
                          const ext = fileName ? fileName.split(".").pop()?.toUpperCase() : mime.split("/").pop()?.toUpperCase();

                          return (
                            <div key={i} className="flex items-center gap-3 bg-neutral-100 dark:bg-ink-750 border border-neutral-200/70 dark:border-white/[0.07] rounded-2xl rounded-tr-sm px-3.5 py-2.5 min-w-[160px] max-w-[260px]">
                              <div className={`w-9 h-9 rounded-xl flex items-center justify-center flex-shrink-0 ${info.bg}`}>
                                <span className="text-[18px] leading-none">{info.icon}</span>
                              </div>
                              <div className="min-w-0">
                                <p className={`text-[13px] font-semibold truncate ${info.color}`}>{label}</p>
                                <p className="text-[11px] text-neutral-400 dark:text-neutral-500 mt-0.5">{ext} file</p>
                              </div>
                            </div>
                          );
                        })}
                        {/* Text part — only show if has actual text content */}
                        {(() => {
                          const textContent = m.parts
                            .filter(p => p.type === "text")
                            .map(p => p.type === "text" ? p.text : "")
                            .join("")
                            .trim();
                          if (!textContent) return null;
                          return (
                            <div className="bg-neutral-100 dark:bg-ink-750 text-neutral-900 dark:text-white/90 rounded-3xl px-4 py-2.5 text-[15px] leading-[1.6] whitespace-pre-wrap [overflow-wrap:anywhere] max-w-[85%]">
                              {textContent}
                            </div>
                          );
                        })()}
                        {/* A long message is usually a document: it can be shared as a page too. */}
                        {(() => {
                          const longText = m.parts.filter(p => p.type === "text").map(p => p.type === "text" ? p.text : "").join("").trim();
                          if (longText.length < 600) return null;
                          return (
                            <SharePageButton
                              text={longText}
                              label
                              className="inline-flex items-center gap-1.5 px-2 py-1 rounded-lg text-neutral-400 dark:text-white/35 hover:text-neutral-700 dark:hover:text-white hover:bg-neutral-100 dark:hover:bg-white/[0.07] transition-colors"
                            />
                          );
                        })()}
                      </div>
                    ) : (
                      <div className="text-neutral-800 dark:text-neutral-100 text-[15px] leading-[1.7] group [overflow-wrap:anywhere]">
                        <MessageContent
                          id={m.id}
                          base={bases.get(m.id)}
                          live={isLoading && m.id === messages[messages.length - 1]?.id}
                          content={m.parts.filter(p => p.type === "text").map(p => p.type === "text" ? p.text : "").join("")}
                          // Only the latest reply can be answered, and only once it has finished.
                          onAnswer={m.id === messages[messages.length - 1]?.id && !isLoading ? answerQuestions : undefined}
                        />
                        <MessageActions
                          text={m.parts.filter(p => p.type === "text").map(p => p.type === "text" ? p.text : "").join("")}
                          isLast={m.id === messages[messages.length - 1]?.id}
                          onRegenerate={regenerateLast}
                          sessionId={activeSession}
                          getMessages={() => messages.map(msg => ({
                            role: msg.role,
                            content: msg.parts?.filter((p: {type:string}) => p.type === "text").map((p: {type:string;text?:string}) => p.type === "text" ? p.text ?? "" : "").join("") ?? "",
                          }))}
                        />
                      </div>
                    )}
                  </div>
                </div>
              ))}

              {/* Thinking indicator */}
              {waitingForText && (
                <div className="flex items-center gap-2.5 sm:gap-4" role="status">
                  <TataILogo className="w-7 h-7 sm:w-8 sm:h-8 flex-shrink-0" />
                  <span className="thinking-dot w-2.5 h-2.5 rounded-full bg-neutral-800 dark:bg-white" aria-hidden />
                  <span className="thinking-label text-[15px] text-neutral-500 dark:text-white/55">{activityLabel || "Thinking"}…</span>
                </div>
              )}
              {/* A reply that never came or was cut off: say so, and offer to ask again. */}
              {replyInterrupted && (
                <div className="flex items-center gap-3 rounded-xl border border-amber-200 dark:border-amber-500/25 bg-amber-50 dark:bg-amber-500/10 px-3.5 py-2.5 text-[13px] text-amber-800 dark:text-amber-200" role="status">
                  <span className="flex-1">{lastMessage?.role === "user" ? "This message did not get a reply." : "This reply stopped before it was finished."}</span>
                  <button onClick={regenerateLast} className="flex items-center gap-1.5 shrink-0 rounded-lg px-2.5 py-1 font-medium bg-amber-100 dark:bg-amber-500/20 hover:bg-amber-200 dark:hover:bg-amber-500/30 transition-colors">
                    <RefreshCw className="w-3.5 h-3.5" /> Try again
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
          {showJump && hasMessages && (
            <button
              onClick={scrollToBottom}
              aria-label="Go to the latest message"
              className="absolute bottom-3 left-1/2 -translate-x-1/2 w-9 h-9 rounded-full flex items-center justify-center bg-white dark:bg-ink-750 border border-neutral-200 dark:border-white/[0.12] shadow-md text-neutral-600 dark:text-white/70 hover:bg-neutral-50 dark:hover:bg-ink-850 transition-colors"
            >
              <ArrowDown className="w-4 h-4" />
            </button>
          )}
        </div>

        {/* ── Input bar ── */}
        <div className={`px-3 sm:px-4 pt-2 ${messages.length === 0 ? "pb-3" : "pb-4 sm:pb-6"}`}>
          <div className="max-w-[760px] mx-auto">
            {chatError && (
              <div role="alert" className="mb-2 flex items-start gap-2 rounded-xl border border-red-200 dark:border-red-500/30 bg-red-50 dark:bg-red-500/10 px-3.5 py-2.5 text-[13px] text-red-700 dark:text-red-200">
                <span className="flex-1">{chatError}</span>
                <button onClick={() => setChatError(null)} aria-label="Dismiss" className="text-red-400 hover:text-red-600 dark:hover:text-red-100">
                  <XIcon className="w-3.5 h-3.5" />
                </button>
              </div>
            )}
            <div className="bg-white dark:bg-ink-750 border border-neutral-200 dark:border-white/[0.08] rounded-[26px] shadow-[0_1px_2px_rgba(0,0,0,0.04),0_8px_24px_-12px_rgba(0,0,0,0.12)] dark:shadow-none focus-within:border-neutral-300 dark:focus-within:border-white/[0.16] transition-colors overflow-hidden">

              {/* Attachment previews */}
              {attachments.length > 0 && (
                <div className="flex flex-wrap gap-2 px-4 pt-3">
                  {attachments.map((file, i) => {
                    const info = fileTypeInfo(file.type, file.name);
                    const ext = file.name.split(".").pop()?.toUpperCase() ?? "FILE";
                    return (
                      <div key={i} className="relative group flex-shrink-0">
                        {attachPreviews[i] ? (
                          /* Image preview */
                          <div className="w-14 h-14 rounded-xl overflow-hidden border border-neutral-200 dark:border-white/10">
                            <img src={attachPreviews[i]} alt={file.name} className="w-full h-full object-cover" />
                          </div>
                        ) : (
                          /* Non-image file card */
                          <div className={`w-14 h-14 rounded-xl border border-neutral-200 dark:border-white/10 flex flex-col items-center justify-center gap-0.5 ${info.bg}`}>
                            <span className="text-[20px] leading-none">{info.icon}</span>
                            <span className={`text-[8px] font-bold tracking-wide ${info.color}`}>{ext}</span>
                          </div>
                        )}
                        {/* Remove button */}
                        <button
                          onClick={() => removeAttachment(i)}
                          className="absolute -top-1.5 -right-1.5 w-5 h-5 rounded-full bg-neutral-800 dark:bg-neutral-600 text-white flex items-center justify-center [@media(hover:hover)]:opacity-0 group-hover:opacity-100 focus-visible:opacity-100 transition-opacity shadow-sm"
                          aria-label={`Remove ${attachments[i]?.name ?? "attachment"}`}
                        >
                          <XIcon className="w-3 h-3" />
                        </button>
                        {/* Filename tooltip */}
                        <p className="text-[9px] text-neutral-400 dark:text-neutral-500 mt-1 w-14 truncate text-center leading-tight">{file.name}</p>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Inline voice recorder bar — replaces textarea while recording/showing transcript */}
              {(inlineRecording || inlineTranscript || inlineBusy || inlineError) ? (
                <div className="flex items-center gap-3 px-4 pt-3 pb-2 min-h-[56px]">
                  {/* Cancel */}
                  <button
                    onClick={cancelInlineRecording}
                    className="w-8 h-8 rounded-full flex items-center justify-center bg-neutral-100 dark:bg-white/[0.06] hover:bg-red-50 dark:hover:bg-red-500/10 text-neutral-400 dark:text-white/40 hover:text-red-500 transition-colors flex-shrink-0"
                  >
                    <XIcon className="w-4 h-4" />
                  </button>

                  {/* Waveform / transcript */}
                  <div className="flex-1 min-w-0">
                    {inlineError ? (
                      <p role="alert" className="text-[13px] text-red-600 dark:text-red-400 leading-snug">{inlineError}</p>
                    ) : inlineBusy ? (
                      <div className="flex items-center gap-2 text-sm text-neutral-400 dark:text-white/40">
                        <span className="w-4 h-4 border-2 border-current border-t-transparent rounded-full animate-spin inline-block" />
                        Turning speech into text…
                      </div>
                    ) : inlineRecording && !inlineTranscript ? (
                      <div className="flex items-center gap-1">
                        <span className="text-sm text-neutral-400 dark:text-white/40 mr-2">Listening…</span>
                        <div className="flex items-end gap-[3px] h-5">
                          {[8,14,20,16,10,18,12].map((h, i) => (
                            <div
                              key={i}
                              className="voice-bar"
                              style={{
                                height: h,
                                background: "#2563eb",
                                animationDuration: `${0.7 + i * 0.07}s`,
                              }}
                            />
                          ))}
                        </div>
                      </div>
                    ) : (
                      <p className="text-[14px] text-neutral-800 dark:text-white leading-snug truncate">{inlineTranscript}</p>
                    )}
                  </div>

                  {/* Send / confirm */}
                  {inlineTranscript ? (
                    <button
                      onClick={sendInlineTranscript}
                      className="w-8 h-8 rounded-full bg-brand-600 hover:bg-brand-700 flex items-center justify-center flex-shrink-0 transition-colors"
                    >
                      <Check className="w-4 h-4 text-white" />
                    </button>
                  ) : inlineBusy || inlineError ? null : (
                    <button
                      onClick={stopInlineRecording}
                      aria-label="Finish recording"
                      className="w-8 h-8 rounded-full bg-brand-600 hover:bg-brand-700 flex items-center justify-center flex-shrink-0 transition-colors"
                    >
                      <Check className="w-4 h-4 text-white" />
                    </button>
                  )}
                </div>
              ) : (
              /* Textarea */
              <textarea
                ref={textareaRef}
                value={input}
                onChange={(e) => { setInput(e.target.value); autoResize(); }}
                onKeyDown={handleKeyDown}
                placeholder={attachments.length > 0 ? "Add a message or just send the file..." : t.messagePlaceholder}
                rows={1}
                className="w-full resize-none bg-transparent text-neutral-900 dark:text-white placeholder:text-neutral-400 dark:placeholder:text-neutral-500 text-[15px] leading-relaxed px-4 sm:px-5 pt-4 pb-12 focus:outline-none min-h-[56px] max-h-[200px]"
              />
              )}

              {/* Toolbar */}
              <div className="flex items-center justify-between px-3 pb-2.5">
                <div className="flex items-center gap-1">
                  {/* Hidden file input */}
                  <input
                    ref={fileInputRef}
                    type="file"
                    multiple
                    accept="image/*,.pdf,.txt,.md,.js,.ts,.py,.html,.css,.json,.csv,.doc,.docx"
                    className="hidden"
                    onChange={(e) => { addFiles(e.target.files); e.target.value = ""; /* the same file can be picked again */ }}
                  />
                  <button
                    onClick={() => fileInputRef.current?.click()}
                    title="Attach files"
                    className="w-8 h-8 rounded-lg flex items-center justify-center text-neutral-400 dark:text-neutral-500 hover:bg-neutral-100 dark:hover:bg-white/[0.08] hover:text-neutral-600 dark:hover:text-neutral-300 transition-colors"
                  >
                    <Paperclip className="w-4 h-4" />
                  </button>
                  <button
                    onClick={() => {
                      if (fileInputRef.current) {
                        fileInputRef.current.accept = "image/*";
                        fileInputRef.current.click();
                        fileInputRef.current.accept = "image/*,.pdf,.txt,.md,.js,.ts,.py,.html,.css,.json,.csv,.doc,.docx";
                      }
                    }}
                    title="Attach image"
                    className="w-8 h-8 rounded-lg flex items-center justify-center text-neutral-400 dark:text-neutral-500 hover:bg-neutral-100 dark:hover:bg-white/[0.08] hover:text-neutral-600 dark:hover:text-neutral-300 transition-colors"
                  >
                    <ImageIcon className="w-4 h-4" />
                  </button>


                </div>

                {/* Right actions */}
                <div className="flex items-center gap-1.5">
                  {/* Mic — inline voice-to-text recorder */}
                  <button
                    onClick={inlineRecording ? stopInlineRecording : startInlineRecording}
                    title="Record voice"
                    className={`w-8 h-8 rounded-full flex items-center justify-center transition-all ${
                      inlineRecording
                        ? "bg-brand-500 text-white animate-pulse"
                        : "text-neutral-400 dark:text-neutral-500 hover:bg-neutral-100 dark:hover:bg-white/[0.08] hover:text-brand-500 dark:hover:text-brand-400"
                    }`}
                  >
                    <Mic className="w-[17px] h-[17px]" />
                  </button>


                  {isLoading ? (
                  <button
                    onClick={() => { void stop(); }}
                    className="w-8 h-8 rounded-full flex items-center justify-center bg-neutral-900 dark:bg-white hover:opacity-85 transition-opacity"
                    aria-label="Stop writing"
                    title="Stop"
                  >
                    <Square className="w-3 h-3 text-white dark:text-neutral-900" fill="currentColor" />
                  </button>
                  ) : (
                  <button
                    onClick={handleSend}
                    disabled={(!input.trim() && attachments.length === 0) || isLoading}
                    className={`w-8 h-8 rounded-full flex items-center justify-center transition-all ${
                      (input.trim() || attachments.length > 0) && !isLoading
                        ? "bg-brand-600 hover:bg-brand-700"
                        : "bg-neutral-200 dark:bg-white/[0.08] cursor-not-allowed"
                    }`}
                    aria-label="Send message"
                  >
                    <ArrowUp className={`w-4 h-4 ${(input.trim() || attachments.length > 0) && !isLoading ? "text-white" : "text-neutral-400 dark:text-white/30"}`} strokeWidth={2.25} />
                  </button>
                  )}
                </div>
              </div>
            </div>
            <p className="text-center text-neutral-400 dark:text-neutral-500/60 text-[11px] mt-2 tracking-wide empty:hidden">
              {(() => {
                if (!hydrated) return null; // localStorage counts only after hydration
                if (!user) {
                  const n = PLANS.guest.messages!.limit - guestCount();
                  return n > 0 ? `${n} free message${n !== 1 ? "s" : ""} left — sign in for more` : null;
                }
                if (!isPro) {
                  const WINDOW_MS = PLANS.free.messages!.windowSec * 1000;
                  const stored = localStorage.getItem(`tatai_free_msgs_${user.uid}`);
                  const win: { start: number; count: number } = stored ? JSON.parse(stored) : { start: Date.now(), count: 0 };
                  const count = (Date.now() - win.start >= WINDOW_MS) ? 0 : win.count;
                  const n = PLANS.free.messages!.limit - count;
                  return n > 0 ? `${n} free message${n !== 1 ? "s" : ""} left — upgrade for unlimited` : "Upgrade to Pro for unlimited messages";
                }
                return null;
              })()}
            </p>
            {/* Always shown, whatever the message count says. */}
            <p className="text-center text-neutral-400 dark:text-neutral-500/60 text-[11px] mt-1 tracking-wide">{t.disclaimer}</p>
          </div>
        </div>

        {/* ── Starting points, under the composer on the empty screen ── */}
        {messages.length === 0 && (
          <div className="sm:flex-1 px-3 sm:px-4 pb-4">
            <div className={`max-w-[760px] mx-auto flex sm:flex-wrap sm:justify-center gap-2 overflow-x-auto sm:overflow-visible pb-1 transition-opacity duration-200 ${suggestionIdx ? "opacity-100" : "opacity-0"}`}>
              {SUGGESTIONS.map(({ icon: Icon, label, desc, prompt }) => (
                <button
                  key={label}
                  title={desc}
                  onClick={() => { const id = Date.now().toString(); setSessions((p) => [{ id, title: prompt.slice(0, 40) }, ...p]); setActive(id); sendMessage({ text: prompt }); }}
                  className="flex-shrink-0 flex items-center gap-2 pl-3 pr-3.5 py-2 rounded-full border border-neutral-200 dark:border-white/[0.09] text-[13px] text-neutral-600 dark:text-white/65 hover:bg-neutral-100 dark:hover:bg-white/[0.06] hover:text-neutral-900 dark:hover:text-white active:scale-[0.98] transition-colors"
                >
                  <Icon className="w-3.5 h-3.5 text-brand-600 dark:text-brand-400" />
                  {label}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* ── Voice / Video Call Overlay ── */}
        {voiceActive && (
          <div className="fixed inset-0 z-50 flex flex-col select-none bg-ink-900">

            {voiceIsVideo ? (
              /* ── VIDEO MODE: fullscreen camera ── */
              <>
                {/* Fullscreen camera */}
                <video
                  ref={videoRef}
                  autoPlay muted playsInline
                  className="absolute inset-0 w-full h-full object-cover scale-x-[-1]"
                />
                {/* Dim overlay for readability */}
                <div className="absolute inset-0 bg-black/20" />

                {/* Top HUD */}
                <div className="relative z-10 flex items-center justify-between px-5 pt-6">
                  <div className="flex items-center gap-2 bg-black/40 backdrop-blur-sm rounded-full px-3 py-1.5">
                    <TataILogo className="w-4 h-4" />
                    <span className="text-white text-sm font-semibold">tatAI</span>
                  </div>
                  <div className="flex items-center gap-1.5 bg-black/40 backdrop-blur-sm rounded-full px-3 py-1.5">
                    <span className="w-1.5 h-1.5 rounded-full bg-brand-400 animate-pulse" />
                    <span className="text-white/70 text-xs font-mono tabular-nums">
                      {String(Math.floor(voiceSeconds / 60)).padStart(2, "0")}:{String(voiceSeconds % 60).padStart(2, "0")}
                    </span>
                  </div>
                </div>

                {/* AI pip — bottom-right, branded blue circle */}
                <div className="absolute bottom-28 right-5 z-10">
                  <div
                    className="w-24 h-24 rounded-2xl flex items-center justify-center border-2 transition-all"
                    style={{
                      background: "linear-gradient(135deg, #1d4ed8, #2563eb)",
                      borderColor: voiceSpeaking ? "#2563eb" : "rgba(255,255,255,0.15)",
                      boxShadow: voiceSpeaking ? "0 0 20px rgba(107,78,255,0.6)" : "0 4px 20px rgba(0,0,0,0.4)",
                    }}
                  >
                    <TataILogo className="w-10 h-10" />
                  </div>
                  {/* Status badge */}
                  <div className={`mt-1.5 flex items-center justify-center gap-1.5 rounded-full py-0.5 px-2 ${voiceSpeaking ? "bg-brand-600" : voiceListening ? "bg-brand-600/80" : "bg-black/50"}`}>
                    <span className="w-1.5 h-1.5 rounded-full bg-white animate-pulse" />
                    <span className="text-white text-[10px] font-semibold">{voiceSpeaking ? "Speaking" : voiceListening ? "Listening" : "Ready"}</span>
                  </div>
                </div>

                {/* Transcript overlay */}
                {voiceTranscript && (
                  <div className="absolute bottom-28 left-5 right-36 z-10">
                    <p className="text-white/80 text-sm italic bg-black/40 backdrop-blur-sm rounded-xl px-3 py-2 leading-snug">&ldquo;{voiceTranscript}&rdquo;</p>
                  </div>
                )}

                {/* Controls */}
                <div className="relative z-10 mt-auto pb-10 flex items-center justify-center gap-6">
                  <div className="flex flex-col items-center gap-1">
                    <button onClick={toggleVoiceMute} className={`w-14 h-14 rounded-full flex items-center justify-center backdrop-blur-sm transition-all active:scale-90 ${voiceMuted ? "bg-white/20 border border-white/30" : "bg-black/40 border border-white/20"}`}>
                      {voiceMuted ? <MicOff className="w-5 h-5 text-white" /> : <Mic className="w-5 h-5 text-white" />}
                    </button>
                    <span className="text-white/40 text-[10px]">{voiceMuted ? "Unmute" : "Mute"}</span>
                  </div>
                  <div className="flex flex-col items-center gap-1">
                    <button onClick={stopVoiceMode} className="w-16 h-16 rounded-full bg-red-500 hover:bg-red-600 flex items-center justify-center transition-all active:scale-90" style={{ boxShadow: "0 6px 24px rgba(239,68,68,0.5)" }}>
                      <PhoneOff className="w-6 h-6 text-white" />
                    </button>
                    <span className="text-white/40 text-[10px]">End</span>
                  </div>
                  <div className="flex flex-col items-center gap-1">
                    <button className="w-14 h-14 rounded-full bg-black/40 border border-white/20 flex items-center justify-center backdrop-blur-sm">
                      <Video className="w-5 h-5 text-white" />
                    </button>
                    <span className="text-white/40 text-[10px]">Camera</span>
                  </div>
                </div>
              </>
            ) : (
              /* ── VOICE MODE: branded dark ── */
              <>
                {/* Top bar */}
                <div className="flex items-center justify-between px-5 pt-6 pb-4">
                  <div className="flex items-center gap-2">
                    <TataILogo className="w-5 h-5" />
                    <span className="text-white/70 text-sm font-bold tracking-tight">tatAI</span>
                  </div>
                  <div className="flex items-center gap-1.5 bg-white/[0.05] border border-white/[0.07] rounded-full px-3 py-1">
                    <span className="w-1.5 h-1.5 rounded-full bg-brand-400 animate-pulse" />
                    <span className="text-white/40 text-xs font-mono tabular-nums">
                      {String(Math.floor(voiceSeconds / 60)).padStart(2, "0")}:{String(voiceSeconds % 60).padStart(2, "0")}
                    </span>
                  </div>
                </div>

                {/* Avatar */}
                <div className="flex-1 flex flex-col items-center justify-center gap-7">
                  <div className="relative flex items-center justify-center" style={{ width: 200, height: 200 }}>
                    {/* Pulse rings — brand blue only */}
                    {(voiceListening || voiceSpeaking) && (
                      <>
                        <div className="call-ring-1" style={{ borderColor: "rgba(107,78,255,0.5)" }} />
                        <div className="call-ring-2" style={{ borderColor: "rgba(107,78,255,0.3)" }} />
                      </>
                    )}
                    {/* Avatar circle */}
                    <div
                      className="relative z-10 w-[130px] h-[130px] rounded-full flex items-center justify-center transition-all duration-500"
                      style={{
                        background: "linear-gradient(135deg, #1d4ed8, #2563eb, #3b82f6)",
                        boxShadow: (voiceListening || voiceSpeaking)
                          ? "0 0 0 0px rgba(107,78,255,0), 0 0 60px rgba(107,78,255,0.5)"
                          : "0 0 30px rgba(107,78,255,0.2)",
                      }}
                    >
                      <TataILogo className="w-16 h-16" />
                    </div>
                  </div>

                  {/* Name + status */}
                  <div className="text-center">
                    <p className="text-white text-2xl font-bold tracking-tight mb-2">tatAI</p>
                    <div className="flex items-center justify-center gap-2 h-6">
                      <div className="flex items-end gap-[3px]">
                        {[0,1,2,3,4].map(i => (
                          <div key={i}
                            className={`call-sound-bar ${!(voiceListening || voiceSpeaking) ? "call-sound-bar-idle" : ""}`}
                            style={{
                              background: "#2563eb",
                              animationDuration: `${0.6 + i * 0.07}s`,
                            }}
                          />
                        ))}
                      </div>
                      <p className="text-white/40 text-sm font-medium">
                        {voiceSpeaking ? "Speaking…" : voiceListening ? "Listening…" : "Ready"}
                      </p>
                    </div>
                    {voiceTranscript && (
                      <p className="text-white/25 text-xs mt-4 max-w-[260px] mx-auto italic leading-relaxed">&ldquo;{voiceTranscript}&rdquo;</p>
                    )}
                  </div>
                </div>

                {/* Controls */}
                <div className="pb-14 flex items-center justify-center gap-8">
                  <div className="flex flex-col items-center gap-1.5">
                    <button onClick={toggleVoiceMute} className={`w-14 h-14 rounded-full flex items-center justify-center transition-all active:scale-90 border ${voiceMuted ? "bg-white/10 border-white/20" : "bg-white/[0.06] border-white/[0.08]"}`}>
                      {voiceMuted ? <MicOff className="w-5 h-5 text-white/50" /> : <Mic className="w-5 h-5 text-white/70" />}
                    </button>
                    <span className="text-white/25 text-[10px]">{voiceMuted ? "Unmute" : "Mute"}</span>
                  </div>
                  <div className="flex flex-col items-center gap-1.5">
                    <button onClick={stopVoiceMode} className="w-16 h-16 rounded-full bg-red-500 hover:bg-red-600 flex items-center justify-center transition-all active:scale-90" style={{ boxShadow: "0 6px 24px rgba(239,68,68,0.45)" }}>
                      <PhoneOff className="w-6 h-6 text-white" />
                    </button>
                    <span className="text-white/25 text-[10px]">End</span>
                  </div>
                  <div className="flex flex-col items-center gap-1.5">
                    <button className="w-14 h-14 rounded-full bg-white/[0.06] border border-white/[0.08] flex items-center justify-center">
                      <Volume2 className="w-5 h-5 text-white/40" />
                    </button>
                    <span className="text-white/25 text-[10px]">Speaker</span>
                  </div>
                </div>
              </>
            )}
          </div>
        )}
      </main>

      {/* ── Side panel: the website, design or project being worked on ── */}
      {panelProject && hasMessages && (
        <aside className="hidden min-[1180px]:flex flex-col w-[48%] max-w-[860px] min-w-[440px] flex-shrink-0 h-full border-l border-neutral-200 dark:border-white/[0.08]">
          <ProjectArtifact id={panelProject} mode="panel" />
        </aside>
      )}

      {/* ── Guest limit modal: must log in ── */}
      {showLimitModal === "login" && (
        <div className="fixed inset-0 z-[300] flex items-end sm:items-center justify-center bg-black/50 backdrop-blur-sm" onClick={() => setShowLimitModal(null)}>
          <div className="bg-white dark:bg-ink-850 rounded-t-2xl sm:rounded-2xl shadow-2xl p-6 w-full sm:w-[380px] border-t sm:border border-neutral-200 dark:border-white/[0.08]" onClick={e => e.stopPropagation()}>
            <div className="flex flex-col items-center text-center gap-2 mb-5">
              <div className="w-14 h-14 rounded-2xl bg-brand-50 dark:bg-brand-500/10 flex items-center justify-center mb-1">
                <LogIn className="w-7 h-7 text-brand-600 dark:text-brand-400" />
              </div>
              <h2 className="text-lg font-bold text-neutral-900 dark:text-white">You&apos;ve reached the free limit</h2>
              <p className="text-sm text-neutral-500 dark:text-white/50 leading-relaxed">Sign in to get <span className="font-semibold text-neutral-700 dark:text-white/80">10 free messages</span>. Upgrade to Pro for unlimited access.</p>
            </div>
            <div className="flex flex-col gap-2">
              <button
                onClick={() => { setShowLimitModal(null); setShowLogin(true); }}
                className="w-full py-3 rounded-xl text-sm font-semibold text-white bg-brand-600 hover:bg-brand-700 transition-colors"
              >
                Sign in — it&apos;s free
              </button>
              <button
                onClick={() => setShowLimitModal(null)}
                className="w-full py-3 rounded-xl text-sm font-medium text-neutral-500 dark:text-white/40 hover:bg-neutral-100 dark:hover:bg-white/[0.05] transition-colors"
              >
                Maybe later
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Free user limit modal: must upgrade ── */}
      {showLimitModal === "upgrade" && (
        <div className="fixed inset-0 z-[300] flex items-end sm:items-center justify-center bg-black/50 backdrop-blur-sm" onClick={() => setShowLimitModal(null)}>
          <div className="bg-white dark:bg-ink-850 rounded-t-2xl sm:rounded-2xl shadow-2xl p-6 w-full sm:w-[400px] border-t sm:border border-neutral-200 dark:border-white/[0.08]" onClick={e => e.stopPropagation()}>
            <div className="flex flex-col items-center text-center gap-2 mb-5">
              <div className="w-14 h-14 rounded-2xl bg-brand-50 dark:bg-brand-500/10 flex items-center justify-center mb-1">
                <Crown className="w-7 h-7 text-brand-600 dark:text-brand-400" />
              </div>
              <h2 className="text-lg font-bold text-neutral-900 dark:text-white">You&apos;ve used all {PLANS.free.messages!.limit} free messages</h2>
              {msgLimitResetAt ? (
                <p className="text-sm text-neutral-500 dark:text-white/50 leading-relaxed">
                  Free resets in <span className="font-semibold text-neutral-700 dark:text-white/80">{formatTimeRemaining(msgLimitResetAt)}</span> — or go Pro now and never wait again.
                </p>
              ) : (
                <p className="text-sm text-neutral-500 dark:text-white/50 leading-relaxed">
                  Upgrade to <span className="font-semibold text-brand-600 dark:text-brand-400">tatAI Pro</span> for unlimited messages and tatAI Max.
                </p>
              )}
              <div className="w-full mt-3 grid grid-cols-2 gap-2 text-left" role="radiogroup" aria-label="Billing">
                {(["monthly", "yearly"] as const).map((b) => {
                  const on = limitBilling === b;
                  return (
                    <button
                      key={b}
                      type="button"
                      role="radio"
                      aria-checked={on}
                      onClick={() => setLimitBilling(b)}
                      className={`rounded-xl border p-3 relative text-left transition-colors cursor-pointer ${on ? "border-brand-500 dark:border-brand-400 bg-brand-50 dark:bg-brand-500/10 ring-1 ring-brand-500/40" : "border-neutral-200 dark:border-white/[0.08] hover:border-neutral-300 dark:hover:border-white/20"}`}
                    >
                      {b === "yearly" && <span className="absolute -top-2 right-2 text-[10px] font-bold bg-emerald-500 text-white px-1.5 py-0.5 rounded-full">SAVE 33%</span>}
                      <p className={`text-[11px] mb-1 ${on ? "text-brand-600 dark:text-brand-300" : "text-neutral-400"}`}>{b === "yearly" ? "Yearly" : "Monthly"}</p>
                      <p className="text-lg font-bold text-neutral-900 dark:text-white">{b === "yearly" ? "$79.99" : "$9.99"}<span className="text-xs font-medium text-neutral-400">{b === "yearly" ? "/yr" : "/mo"}</span></p>
                      {b === "yearly" && <p className="text-[11px] text-emerald-600 dark:text-emerald-400 mt-0.5">Only $6.67/mo</p>}
                    </button>
                  );
                })}
              </div>
            </div>
            <div className="flex flex-col gap-2">
              <button
                onClick={() => { setShowLimitModal(null); router.push(`/upgrade?plan=${limitBilling}`); }}
                className="w-full py-3 rounded-xl text-sm font-semibold text-white bg-brand-600 hover:bg-brand-700 transition-colors"
              >
                {limitBilling === "yearly" ? "Upgrade to Pro — $79.99 a year" : "Upgrade to Pro — $9.99 a month"}
              </button>
              {msgLimitResetAt && (
                <button
                  onClick={() => setShowLimitModal(null)}
                  className="w-full py-3 rounded-xl text-sm font-medium text-neutral-600 dark:text-white/60 border border-neutral-200 dark:border-white/[0.08] hover:bg-neutral-50 dark:hover:bg-white/[0.04] transition-colors"
                >
                  Wait for reset in {formatTimeRemaining(msgLimitResetAt)}
                </button>
              )}
              <button
                onClick={() => setShowLimitModal(null)}
                className="w-full py-3 rounded-xl text-sm font-medium text-neutral-500 dark:text-white/40 hover:bg-neutral-100 dark:hover:bg-white/[0.05] transition-colors"
              >
                Not now
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── New Project Modal ── */}
      {showNewProject && (
        <div className="fixed inset-0 z-[300] flex items-center justify-center bg-black/50 backdrop-blur-sm" onClick={() => setShowNewProject(false)}>
          <div className="bg-white dark:bg-ink-850 rounded-2xl shadow-2xl p-6 w-[340px] border border-neutral-200 dark:border-white/[0.08]" onClick={e => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-5">
              <h2 className="text-base font-bold text-neutral-900 dark:text-white">New Project</h2>
              <button onClick={() => setShowNewProject(false)} className="w-7 h-7 flex items-center justify-center rounded-lg hover:bg-neutral-100 dark:hover:bg-white/[0.08] transition-colors text-neutral-400">
                <XIcon className="w-4 h-4" />
              </button>
            </div>

            {/* Icon + Name row */}
            <div className="flex items-center gap-3 mb-4">
              <div className="text-2xl w-10 h-10 flex items-center justify-center bg-neutral-100 dark:bg-white/[0.06] rounded-xl">{newProjectIcon}</div>
              <input
                autoFocus
                value={newProjectName}
                onChange={e => setNewProjectName(e.target.value)}
                onKeyDown={e => { if (e.key === "Enter") createProject(); }}
                placeholder="Project name"
                className="flex-1 bg-neutral-100 dark:bg-white/[0.06] border border-transparent focus:border-brand-500 rounded-xl px-3 py-2.5 text-sm text-neutral-900 dark:text-white placeholder-neutral-400 dark:placeholder-white/30 outline-none transition-colors"
              />
            </div>

            {/* Icon picker */}
            <div className="flex flex-wrap gap-2 mb-5">
              {PROJECT_ICONS.map(icon => (
                <button
                  key={icon}
                  onClick={() => setNewProjectIcon(icon)}
                  className={`w-9 h-9 flex items-center justify-center text-xl rounded-xl transition-all ${
                    newProjectIcon === icon
                      ? "bg-brand-100 dark:bg-brand-500/20 ring-2 ring-brand-500"
                      : "bg-neutral-100 dark:bg-white/[0.06] hover:bg-neutral-200 dark:hover:bg-white/[0.10]"
                  }`}
                >
                  {icon}
                </button>
              ))}
            </div>

            {/* Actions */}
            <div className="flex gap-2">
              <button onClick={() => setShowNewProject(false)} className="flex-1 py-2.5 rounded-xl text-sm font-medium text-neutral-600 dark:text-white/60 bg-neutral-100 dark:bg-white/[0.06] hover:bg-neutral-200 dark:hover:bg-white/[0.10] transition-colors">
                Cancel
              </button>
              <button
                onClick={createProject}
                disabled={!newProjectName.trim()}
                className="flex-1 py-2.5 rounded-xl text-sm font-semibold text-white bg-brand-600 hover:bg-brand-700 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
              >
                Create
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
