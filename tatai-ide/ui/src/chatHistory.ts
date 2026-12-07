export type StoredChatImage = {
  dataUrl: string;
  mimeType: string;
  name?: string;
};

export type StoredChatMsg = {
  role: "user" | "assistant";
  content: string;
  images?: StoredChatImage[];
};

export type AgentThread = {
  id: string;
  root: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  messages: StoredChatMsg[];
  provider?: string;
  model?: string;
};

const STORE_KEY = "tatai-ide-agent-threads-v1";
const ACTIVE_KEY = "tatai-ide-agent-active-v1";
const MAX_THREADS = 80;
const MAX_MESSAGES = 120;
/** Keep image payloads small in history — drop heavy images older than keep. */
const MAX_IMAGE_CHARS = 400_000;

function readAll(): AgentThread[] {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as AgentThread[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeAll(threads: AgentThread[]) {
  localStorage.setItem(STORE_KEY, JSON.stringify(threads.slice(0, MAX_THREADS)));
}

function slimMessages(messages: StoredChatMsg[]): StoredChatMsg[] {
  return messages.slice(-MAX_MESSAGES).map((m) => {
    if (!m.images?.length) return m;
    const images = m.images
      .map((img) => ({
        ...img,
        dataUrl: img.dataUrl.length > MAX_IMAGE_CHARS ? "" : img.dataUrl,
      }))
      .filter((img) => img.dataUrl);
    return images.length ? { ...m, images } : { role: m.role, content: m.content };
  });
}

function titleFromMessages(messages: StoredChatMsg[]): string {
  const firstUser = messages.find((m) => m.role === "user" && m.content.trim());
  if (firstUser) {
    const t = firstUser.content.trim().replace(/\s+/g, " ");
    return t.length > 48 ? `${t.slice(0, 48)}…` : t;
  }
  if (messages.some((m) => m.role === "user" && m.images?.length)) return "Image task";
  return "New chat";
}

export function listThreads(root: string): AgentThread[] {
  return readAll()
    .filter((t) => t.root === root)
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

export function getThread(id: string): AgentThread | null {
  return readAll().find((t) => t.id === id) || null;
}

export function getActiveThreadId(root: string): string | null {
  try {
    const map = JSON.parse(localStorage.getItem(ACTIVE_KEY) || "{}") as Record<string, string>;
    return map[root] || null;
  } catch {
    return null;
  }
}

export function setActiveThreadId(root: string, id: string | null) {
  try {
    const map = JSON.parse(localStorage.getItem(ACTIVE_KEY) || "{}") as Record<string, string>;
    if (id) map[root] = id;
    else delete map[root];
    localStorage.setItem(ACTIVE_KEY, JSON.stringify(map));
  } catch { /* */ }
}

export function createThread(root: string, seed?: StoredChatMsg[]): AgentThread {
  const now = Date.now();
  const messages = seed?.length
    ? slimMessages(seed)
    : [
        {
          role: "assistant" as const,
          content:
            "tatAI Brain ready. Describe a task, drop a screenshot/mock, and I’ll explore the project, edit files, then let you Accept / Reject.",
        },
      ];
  const thread: AgentThread = {
    id: `chat-${now.toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    root,
    title: titleFromMessages(messages),
    createdAt: now,
    updatedAt: now,
    messages,
  };
  const all = [thread, ...readAll().filter((t) => t.id !== thread.id)];
  writeAll(all);
  setActiveThreadId(root, thread.id);
  return thread;
}

export function saveThreadMessages(
  id: string,
  messages: StoredChatMsg[],
  meta?: { provider?: string; model?: string }
): AgentThread | null {
  const all = readAll();
  const idx = all.findIndex((t) => t.id === id);
  if (idx < 0) return null;
  const slim = slimMessages(messages);
  const next: AgentThread = {
    ...all[idx],
    messages: slim,
    title: titleFromMessages(slim),
    updatedAt: Date.now(),
    ...(meta?.provider ? { provider: meta.provider } : {}),
    ...(meta?.model ? { model: meta.model } : {}),
  };
  all[idx] = next;
  writeAll(all.sort((a, b) => b.updatedAt - a.updatedAt));
  return next;
}

export function deleteThread(id: string, root: string) {
  const all = readAll().filter((t) => t.id !== id);
  writeAll(all);
  if (getActiveThreadId(root) === id) {
    const next = all.find((t) => t.root === root);
    setActiveThreadId(root, next?.id || null);
  }
}

export function loadOrCreateActive(root: string): AgentThread {
  const activeId = getActiveThreadId(root);
  if (activeId) {
    const t = getThread(activeId);
    if (t && t.root === root) return t;
  }
  const existing = listThreads(root)[0];
  if (existing) {
    setActiveThreadId(root, existing.id);
    return existing;
  }
  return createThread(root);
}
