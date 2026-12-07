export type IdeFile = {
  path: string;
  name: string;
  content: string;
  language: string;
};

export type ChatMsg = { role: "user" | "assistant"; content: string };

export type RecentProject = {
  root: string;
  name: string;
  openedAt: number;
};

export type TataIIdeBridge = {
  isDesktop: true;
  platform: string;
  openFolder: () => Promise<{
    canceled: boolean;
    root?: string;
    name?: string;
    files?: IdeFile[];
  }>;
  openPath: (payload: { root: string }) => Promise<{
    canceled: boolean;
    root?: string;
    name?: string;
    files?: IdeFile[];
    error?: string;
  }>;
  pickFolder: () => Promise<{ canceled: boolean; path?: string }>;
  cloneRepo: (payload: {
    url: string;
    destParent?: string;
    folderName?: string;
  }) => Promise<{
    ok: boolean;
    error?: string;
    root?: string;
    name?: string;
    files?: IdeFile[];
  }>;
  saveFile: (payload: {
    root: string;
    relativePath: string;
    content: string;
  }) => Promise<{ ok: boolean; error?: string }>;
  createFile: (payload: {
    root: string;
    relativePath: string;
    content: string;
  }) => Promise<{ ok: boolean; file?: IdeFile; error?: string }>;
  runFile: (payload: {
    root: string;
    relativePath: string;
  }) => Promise<{ ok: boolean; id?: number; label?: string; error?: string }>;
  startShell: (payload?: {
    cwd?: string;
  }) => Promise<{ ok: boolean; id?: number }>;
  startSsh: (payload: {
    target: string;
    port?: string;
  }) => Promise<{ ok: boolean; id?: number; label?: string; error?: string }>;
  termWrite: (payload: { id: number; data: string }) => Promise<{ ok: boolean }>;
  termKill: (payload: { id: number }) => Promise<{ ok: boolean }>;
  openExternal: (payload: { url: string }) => Promise<{ ok: boolean }>;
  onTermData?: (cb: (data: { id: number; stream: string; data: string }) => void) => () => void;
  onTermExit?: (cb: (data: { id: number; code: number }) => void) => () => void;
  onMenuOpenFolder?: (cb: () => void) => () => void;
  onMenuSave?: (cb: () => void) => () => void;
  onMenuRun?: (cb: () => void) => () => void;
  onMenuTerminal?: (cb: () => void) => () => void;
};

declare global {
  interface Window {
    tataiIde?: TataIIdeBridge;
  }
}

export function getDesktop(): TataIIdeBridge | null {
  if (typeof window === "undefined") return null;
  return window.tataiIde?.isDesktop ? window.tataiIde : null;
}

export function langFromName(name: string) {
  const ext = name.split(".").pop()?.toLowerCase() ?? "";
  const map: Record<string, string> = {
    ts: "typescript", tsx: "typescript", js: "javascript", jsx: "javascript",
    json: "json", md: "markdown", css: "css", html: "html", py: "python",
    rs: "rust", go: "go", java: "java", c: "c", cpp: "cpp", sh: "shell",
    yml: "yaml", yaml: "yaml", sql: "sql",
  };
  return map[ext] ?? "plaintext";
}

export const RECENTS_KEY = "tatai-ide-recents";

export function loadRecents(): RecentProject[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = localStorage.getItem(RECENTS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as RecentProject[];
    return Array.isArray(parsed) ? parsed.slice(0, 24) : [];
  } catch {
    return [];
  }
}

export function pushRecent(project: RecentProject) {
  const next = [
    project,
    ...loadRecents().filter((r) => r.root !== project.root),
  ].slice(0, 24);
  localStorage.setItem(RECENTS_KEY, JSON.stringify(next));
  return next;
}
