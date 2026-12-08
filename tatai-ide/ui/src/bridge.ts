export type IdeFile = {
  path: string;
  name: string;
  content: string;
  language: string;
};

export type PendingEdit = {
  id: string;
  path: string;
  before: string;
  after: string;
  kind: "create" | "modify" | "delete";
  status: string;
};

export type TextMatch = {
  path: string;
  line: number;
  column: number;
  text: string;
};

export type SymbolDef = TextMatch & { rank: number };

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
  cloneRepo: (payload: { url: string }) => Promise<{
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
  readFile: (payload: {
    root: string;
    relativePath: string;
  }) => Promise<{ ok: boolean; content?: string }>;
  startShell: (payload?: {
    cwd?: string;
    cols?: number;
    rows?: number;
  }) => Promise<{ ok: boolean; id?: number; pty?: boolean }>;
  startSsh: (payload: {
    target: string;
    port?: string;
    cols?: number;
    rows?: number;
  }) => Promise<{ ok: boolean; id?: number; error?: string; pty?: boolean }>;
  termWrite: (payload: { id: number; data: string }) => Promise<{ ok: boolean }>;
  termResize: (payload: {
    id: number;
    cols: number;
    rows: number;
  }) => Promise<{ ok: boolean }>;
  termKill: (payload: { id: number }) => Promise<{ ok: boolean }>;
  runFile: (payload: {
    root: string;
    relativePath: string;
    cols?: number;
    rows?: number;
  }) => Promise<{ ok: boolean; id?: number; label?: string; error?: string; pty?: boolean }>;
  gitInfo?: (payload: { root: string }) => Promise<{
    ok: boolean;
    isRepo?: boolean;
    branch?: string;
    ahead?: number;
    behind?: number;
    changed?: number;
  }>;
  searchText?: (payload: { root: string; query: string; caseSensitive?: boolean }) => Promise<{
    ok: boolean;
    matches: TextMatch[];
    truncated: boolean;
  }>;
  findSymbol?: (payload: { root: string; name: string; hintFile?: string }) => Promise<{
    ok: boolean;
    defs: SymbolDef[];
    refs: number;
  }>;
  openExternal: (payload: { url: string }) => Promise<{ ok: boolean }>;
  agentRun: (payload: {
    root: string;
    task: string;
    token?: string;
    model?: string;
    provider?: "openai" | "tatai-max" | "tatai-brain" | "ollama" | "local";
    images?: { data: string; mimeType: string; name?: string }[];
    /** Earlier turns of this chat, so follow-up messages have context. */
    history?: { role: "user" | "assistant"; content: string }[];
  }) => Promise<{
    ok: boolean;
    summary?: string;
    error?: string;
    message?: string;
    /** When the free allowance comes back (ms since epoch), on a limit error. */
    resetAt?: number;
    log?: unknown[];
    edits?: PendingEdit[];
  }>;
  /** Plan and usage of the signed-in user, fetched by the app from the agent's server. */
  userProfile?: (payload: { token: string; email?: string; name?: string }) => Promise<{ ok: boolean; profile?: unknown; error?: string }>;
  agentToolLog: () => Promise<{ log: unknown[] }>;
  agentCancel: () => Promise<{ ok: boolean }>;
  /** Inline code completion: text around the caret in, text to insert out. */
  complete?: (payload: {
    prefix: string;
    suffix: string;
    language?: string;
    path?: string;
    token?: string;
    provider?: "cloud" | "ollama";
    model?: string;
  }) => Promise<{ ok: boolean; completion?: string; error?: string }>;
  /** Put back the files changed by the most recent run whose edits were accepted. */
  undoLastRun?: (payload: { root: string }) => Promise<{ ok: boolean; error?: string; restored?: string[]; skipped?: string[] }>;
  /** Answer a command the agent asked to run. */
  agentApprove?: (payload: { id: string; decision: "once" | "always" | "deny" }) => Promise<{ ok: boolean }>;
  ollamaStatus: () => Promise<{
    ok: boolean;
    running: boolean;
    error?: string;
    message?: string;
    baseUrl?: string;
    defaultModel?: string;
    models: { name: string; size?: number; modifiedAt?: string }[];
    catalog: {
      id: string;
      label: string;
      size: string;
      coding?: boolean;
      recommended?: boolean;
      installed?: boolean;
    }[];
  }>;
  ollamaPull: (payload: { model: string }) => Promise<{
    ok: boolean;
    error?: string;
    message?: string;
    model?: string;
  }>;
  getMaxConfig: () => Promise<{
    configured: boolean;
    hasKey: boolean;
    baseUrl: string;
    model: string;
  }>;
  setMaxConfig: (payload: {
    apiKey?: string;
    baseUrl?: string;
    model?: string;
  }) => Promise<{
    configured: boolean;
    hasKey: boolean;
    baseUrl: string;
    model: string;
  }>;
  listPendingEdits: () => Promise<{ edits: PendingEdit[] }>;
  acceptEdit: (payload: { root: string; path: string }) => Promise<{
    ok: boolean;
    error?: string;
    edits?: PendingEdit[];
  }>;
  rejectEdit: (payload: { root: string; path: string }) => Promise<{
    ok: boolean;
    error?: string;
    edits?: PendingEdit[];
  }>;
  acceptAllEdits: (payload: { root: string }) => Promise<{
    ok: boolean;
    count?: number;
    edits?: PendingEdit[];
  }>;
  rejectAllEdits: (payload: { root: string }) => Promise<{
    ok: boolean;
    count?: number;
    edits?: PendingEdit[];
  }>;
  onTermData?: (cb: (data: { id: number; data: string }) => void) => () => void;
  onTermExit?: (cb: (data: { id: number; code: number }) => void) => () => void;
  onAgentProgress?: (cb: (data: {
    phase: string;
    label: string;
    step?: number;
    tool?: string;
    summary?: string;
    edits?: PendingEdit[];
    path?: string;
  }) => void) => () => void;
  onAgentApproval?: (cb: (data: { id: string; command: string }) => void) => () => void;
  /** The agent started a long-running command; show its session in a terminal tab. */
  onAgentTerminal?: (cb: (data: { id: number; title: string }) => void) => () => void;
  /** Output a session produced before its tab existed. */
  termBacklog?: (payload: { id: number }) => Promise<{ data: string }>;
  onOllamaPullProgress?: (cb: (data: {
    model?: string;
    status?: string;
    completed?: number;
    total?: number;
    error?: string;
  }) => void) => () => void;
  onWorkspaceRefresh?: (cb: (data: {
    root?: string;
    name?: string;
    files?: IdeFile[];
  }) => void) => () => void;
  onMenuOpenFolder?: (cb: () => void) => () => void;
  onMenuSave?: (cb: () => void) => () => void;
  onMenuRun?: (cb: () => void) => () => void;
  onMenuTerminal?: (cb: () => void) => () => void;
  onMenuCommand?: (cb: (id: string) => void) => () => void;
};

function bridge(): TataIIdeBridge | undefined {
  return (window as unknown as { tataiIde?: TataIIdeBridge }).tataiIde;
}

export function getDesktop(): TataIIdeBridge {
  const b = bridge();
  if (!b?.isDesktop) throw new Error("Desktop bridge missing");
  return b;
}

export function tryDesktop(): TataIIdeBridge | null {
  const b = bridge();
  return b?.isDesktop ? b : null;
}

const RECENTS_KEY = "tatai-ide-recents";

export function loadRecents(): RecentProject[] {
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
  const next = [project, ...loadRecents().filter((r) => r.root !== project.root)].slice(0, 24);
  localStorage.setItem(RECENTS_KEY, JSON.stringify(next));
  return next;
}

const LANG_BY_EXT: Record<string, string> = {
  ts: "typescript", tsx: "typescript", mts: "typescript", cts: "typescript",
  js: "javascript", jsx: "javascript", mjs: "javascript", cjs: "javascript",
  json: "json", jsonc: "json", md: "markdown", mdx: "markdown",
  css: "css", scss: "scss", sass: "scss", less: "less",
  html: "html", htm: "html", vue: "html", svelte: "html",
  xml: "xml", plist: "xml", svg: "xml", xaml: "xml", storyboard: "xml", xib: "xml",
  py: "python", rb: "ruby", php: "php", pl: "perl", lua: "lua", r: "r",
  rs: "rust", go: "go", java: "java", kt: "kotlin", kts: "kotlin", gradle: "java",
  scala: "scala", swift: "swift", m: "objective-c", mm: "objective-c", dart: "dart",
  c: "c", h: "c", cpp: "cpp", cc: "cpp", cxx: "cpp", hpp: "cpp", cs: "csharp",
  sh: "shell", bash: "shell", zsh: "shell", ps1: "powershell", bat: "bat",
  yml: "yaml", yaml: "yaml", toml: "ini", ini: "ini", cfg: "ini", conf: "ini",
  properties: "ini", env: "ini", sql: "sql", graphql: "graphql", gql: "graphql",
  proto: "protobuf", tf: "hcl", hcl: "hcl", ex: "elixir", exs: "elixir",
  clj: "clojure", fs: "fsharp", sol: "solidity", txt: "plaintext",
};
const LANG_BY_NAME: Record<string, string> = {
  dockerfile: "dockerfile", makefile: "shell", podfile: "ruby", gemfile: "ruby",
  rakefile: "ruby", fastfile: "ruby", ".env": "ini", ".gitignore": "ini",
  ".zshrc": "shell", ".bashrc": "shell",
};

/** Maps short fence tags (```sh, ```kt) and file names to Monaco language ids. */
const FENCE_ALIAS: Record<string, string> = {
  sh: "shell", bash: "shell", zsh: "shell", console: "shell", shell: "shell",
  ts: "typescript", js: "javascript", py: "python", rb: "ruby", kt: "kotlin",
  yml: "yaml", md: "markdown", rs: "rust", cs: "csharp", "c++": "cpp",
};

export function langFromName(name: string) {
  const base = name.split("/").pop()?.toLowerCase() ?? "";
  if (LANG_BY_NAME[base]) return LANG_BY_NAME[base];
  if (base.startsWith("dockerfile")) return "dockerfile";
  const ext = base.includes(".") ? base.split(".").pop() ?? "" : "";
  return LANG_BY_EXT[ext] ?? "plaintext";
}

export function langFromFence(tag: string) {
  const t = tag.trim().toLowerCase();
  if (!t) return "plaintext";
  return FENCE_ALIAS[t] ?? LANG_BY_EXT[t] ?? t;
}

export const LANG_LABEL: Record<string, string> = {
  typescript: "TypeScript", javascript: "JavaScript", python: "Python", json: "JSON",
  markdown: "Markdown", css: "CSS", scss: "SCSS", html: "HTML", xml: "XML", kotlin: "Kotlin",
  java: "Java", swift: "Swift", dart: "Dart", go: "Go", rust: "Rust", shell: "Shell",
  yaml: "YAML", ini: "Properties", sql: "SQL", dockerfile: "Dockerfile", ruby: "Ruby",
  php: "PHP", cpp: "C++", c: "C", csharp: "C#", plaintext: "Plain Text",
};
