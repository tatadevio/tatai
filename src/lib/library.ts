/**
 * The Library: websites, pages and images made in chat, kept so they can be
 * opened again. Signed-in users' items live on the server; a guest's items
 * live in this browser only.
 */
export type CreationFile = { path: string; lang: string; code: string };
export type Creation = {
  id: string;
  kind: "site" | "page" | "image";
  title: string;
  createdAt: number;
  /** site: the project's files */
  files?: CreationFile[];
  /** page: one HTML document */
  html?: string;
  /** image: where the picture is, and what was asked for */
  url?: string;
  prompt?: string;
};

const LOCAL_KEY = "tatai_library";
const LOCAL_MAX = 12;

let getToken: () => string | null | undefined = () => null;
export function setLibraryAuth(fn: () => string | null | undefined) {
  getToken = fn;
}
const headers = (): Record<string, string> => {
  const token = getToken();
  return token ? { Authorization: `Bearer ${token}` } : {};
};

/** Stable id from the content, so saving the same thing twice keeps one copy. */
export function creationId(kind: string, content: string) {
  let h = 5381;
  for (let i = 0; i < content.length; i++) h = ((h << 5) + h + content.charCodeAt(i)) >>> 0;
  return `${kind}-${h.toString(36)}${content.length.toString(36)}`;
}

function readLocal(): Creation[] {
  try {
    const raw = JSON.parse(localStorage.getItem(LOCAL_KEY) ?? "[]");
    return Array.isArray(raw) ? raw : [];
  } catch {
    return [];
  }
}
function writeLocal(items: Creation[]) {
  // Drop the oldest until it fits in the browser's storage.
  let keep = items.slice(0, LOCAL_MAX);
  while (keep.length) {
    try {
      localStorage.setItem(LOCAL_KEY, JSON.stringify(keep));
      return;
    } catch {
      keep = keep.slice(0, -1);
    }
  }
}

const savedThisSession = new Set<string>();

/**
 * How long a creation must stay unchanged before it is kept. While a reply is
 * still being written, a project looks finished for a moment between two files;
 * waiting stops those half-built versions from being saved as separate items.
 */
export const SETTLE_MS = 5000;

export async function saveCreation(item: Omit<Creation, "createdAt">) {
  if (savedThisSession.has(item.id)) return;
  savedThisSession.add(item.id);
  const full: Creation = { ...item, createdAt: Date.now() };
  if (getToken()) {
    try {
      await fetch("/api/library", { method: "POST", headers: { "Content-Type": "application/json", ...headers() }, body: JSON.stringify(full) });
    } catch {
      savedThisSession.delete(item.id); // try again next time it is shown
    }
    return;
  }
  const rest = readLocal().filter((c) => c.id !== full.id);
  writeLocal([full, ...rest]);
}

export async function listCreations(): Promise<Creation[]> {
  if (getToken()) {
    try {
      const res = await fetch("/api/library", { headers: headers() });
      if (res.ok) return ((await res.json()).items ?? []) as Creation[];
    } catch { /* fall through to what this browser has */ }
  }
  return readLocal();
}

export async function deleteCreation(id: string) {
  savedThisSession.delete(id);
  if (getToken()) {
    await fetch(`/api/library?id=${encodeURIComponent(id)}`, { method: "DELETE", headers: headers() }).catch(() => {});
  }
  writeLocal(readLocal().filter((c) => c.id !== id));
}
