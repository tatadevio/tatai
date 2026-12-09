"use client";

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { creationId, saveCreation, SETTLE_MS } from "@/lib/library";
import { EditCanvas, editsFor, useEdits } from "@/components/EditCanvas";
import { Check, ChevronLeft, ChevronRight, Code2, Copy, Download, ExternalLink, Eye, FileCode2, LayoutGrid, Loader2, Maximize2, Minus, MousePointerClick, PanelRight, Plus, X } from "lucide-react";

/**
 * A multi-file project written by the assistant (index.html, styles.css,
 * script.js, more pages…), shown as one card: a live preview, the file list,
 * and a ZIP download — instead of a string of separate code blocks.
 *
 * The assistant names each file on the code fence:  ```css styles.css
 */

export type ProjectFile = { path: string; lang: string; code: string; done: boolean };
/** `interrupted`: the reply stopped before the last file was finished, so what is shown may be cut short. */
/** `failed`: how many requested changes could not be found in the files, so they were left out. */
type Project = { files: ProjectFile[]; interrupted: boolean; failed: number };

const projects = new Map<string, Project>();

// ── The side panel ──────────────────────────────────────────────────────────
// On a wide screen a project opens beside the chat, and the chat keeps a small
// card for it. The chat page shows the panel for whichever project is open here.
const WIDE = "(min-width: 1180px)";
let panelId: string | null = null;
const panelListeners = new Set<() => void>();
const subscribePanel = (fn: () => void) => { panelListeners.add(fn); return () => { panelListeners.delete(fn); }; };
export function openPanel(id: string | null) {
  if (panelId === id) return;
  panelId = id;
  panelListeners.forEach((fn) => fn());
}
/** The project open in the side panel, if any. */
export const usePanel = () => useSyncExternalStore(subscribePanel, () => panelId, () => null);
const subscribeWide = (fn: () => void) => {
  const query = window.matchMedia(WIDE);
  query.addEventListener("change", fn);
  return () => query.removeEventListener("change", fn);
};
/** True when the window has room for the side panel. */
export const useWide = () => useSyncExternalStore(subscribeWide, () => window.matchMedia(WIDE).matches, () => false);

/** A short stable key for a project (djb2 over the first file's opening text and the file names). */
function keyFor(files: ProjectFile[]) {
  const seed = files.map((f) => f.path).join("|") + "|" + (files[0]?.code.slice(0, 200) ?? "");
  let h = 5381;
  for (let i = 0; i < seed.length; i++) h = ((h << 5) + h + seed.charCodeAt(i)) >>> 0;
  return h.toString(36);
}

const FENCE = /```([\w+#-]*)[ \t]*([^\n`]*)\n([\s\S]*?)(?:\n```|$)/g;
// A path such as styles.css, src/App.jsx, app/[slug]/page.tsx, .gitignore or Dockerfile.
const FILE_NAME = /^(?:[\w.@()[\]-]+\/)*(?:[\w.@()[\]-]*\.[A-Za-z0-9]+|Dockerfile|Makefile|Procfile)$/;
/** Files that mean the project has to be installed and built before it runs: the sandboxed preview cannot show it. */
const BUILT = /(^|\/)package\.json$|\.(jsx|tsx|ts|vue|svelte|astro|py|dart|go|rs|java|kt|swift|php|rb)$/i;
export const needsBuild = (files: { path: string }[]) => files.some((f) => BUILT.test(f.path));
const WEB_LANG: Record<string, "html" | "css" | "js"> = { html: "html", htm: "html", css: "css", js: "js", javascript: "js", mjs: "js" };

/**
 * Find the files of a project in a reply. Files are named on the code fence
 * (```css styles.css). When the reply holds a full HTML page together with CSS
 * or JavaScript blocks that were left unnamed, those are taken as its files too
 * (index.html, styles.css, script.js), so the preview is never an unstyled page.
 * With two or more files the blocks are replaced by one marker block that the
 * chat renders as a project card. Otherwise the text is returned as is.
 *
 * `live` says the reply is still being written. A reply that is no longer
 * being written but ends inside a file (the connection dropped, the page was
 * left, the chat was reopened later) is shown as it stands and marked
 * interrupted, instead of "Writing…" for ever.
 */
// One change inside an edit block: the exact text to find, then what to put in its place.
// The three markers each stand on a line of their own, so a line of code ending in "=====" is never taken for one.
const CHANGE = /^[ \t]*<{5,} ?SEARCH[ \t]*\r?\n([\s\S]*?)^[ \t]*={5,}[ \t]*\r?\n([\s\S]*?)^[ \t]*>{5,} ?REPLACE/gm;
const lastBreak = (t: string) => t.replace(/\r?\n$/, "");

/** Apply the finished changes of an edit block to a file. Changes whose text cannot be found are counted, not guessed. */
function applyChanges(code: string, body: string, done: boolean): { code: string; failed: number } {
  let failed = 0;
  let seen = 0;
  // The file may use Windows line endings; the reply never does.
  const crlf = code.includes("\r\n");
  if (crlf) code = code.replace(/\r\n/g, "\n");
  CHANGE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = CHANGE.exec(body))) {
    seen++;
    const find = lastBreak(m[1]).replace(/\r\n/g, "\n");
    const put = lastBreak(m[2]).replace(/\r\n/g, "\n");
    if (!find.trim()) { failed++; continue; }
    const at = code.indexOf(find);
    if (at >= 0) { code = code.slice(0, at) + put + code.slice(at + find.length); continue; }
    // The same lines with different indentation or line endings still count as found.
    const lines = code.split("\n");
    const want = find.split("\n").map((l) => l.trim());
    let start = -1;
    for (let k = 0; k + want.length <= lines.length && start < 0; k++) {
      if (want.every((w, n) => lines[k + n].trim() === w)) start = k;
    }
    if (start < 0) { failed++; continue; }
    lines.splice(start, want.length, put);
    code = lines.join("\n");
  }
  // A finished block in which no change could be read is a change that was not made.
  if (done && seen === 0) failed++;
  return { code: crlf ? code.replace(/\n/g, "\r\n") : code, failed };
}

type Parsed = { files: ProjectFile[]; interrupted: boolean; failed: number; spans: [number, number][] };

/**
 * The project a reply leaves behind. `base` is the project as it stood before
 * this reply: a reply that only changes it (edit blocks, or a few files in
 * full) is applied on top, so a small request is a small reply.
 */
function parseProject(markdown: string, live: boolean, base?: ProjectFile[], single = false): Parsed | null {
  if (!markdown.includes("```")) return null;
  type Block = { lang: string; name: string; code: string; done: boolean; span: [number, number] };
  const blocks: Block[] = [];
  FENCE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = FENCE.exec(markdown))) {
    const whole = m[0];
    const done = whole.endsWith("\n```");
    const name = m[2].trim().replace(/^\.?\//, "");
    blocks.push({ lang: m[1].toLowerCase(), name: FILE_NAME.test(name) ? name : "", code: m[3], done, span: [m.index, m.index + whole.length] });
    if (!done) break;
  }
  // An edit block means something only when there is a project to edit.
  if (!base) for (const b of blocks) if (b.lang === "edit") b.name = "";

  // A full page plus separate style or script blocks is a website, named or not.
  const isPage = (b: Block) => WEB_LANG[b.lang] === "html" && /<!doctype|<html[\s>]/i.test(b.code);
  const website = blocks.some(isPage) && blocks.some((b) => !isPage(b) && (b.name || WEB_LANG[b.lang] === "css" || WEB_LANG[b.lang] === "js"));
  if (website) {
    const taken = new Set(blocks.map((b) => b.name).filter(Boolean));
    const pages = blocks.filter(isPage).map((b) => b.code).join("\n");
    const refs = (re: RegExp) => [...pages.matchAll(re)].map((r) => r[1].replace(/^\.?\//, "")).filter((n) => FILE_NAME.test(n));
    const pick = (wanted: string[], base: string, ext: string) => {
      const free = wanted.find((n) => !taken.has(n));
      let name = free ?? `${base}.${ext}`;
      for (let i = 2; taken.has(name); i++) name = `${base}-${i}.${ext}`;
      taken.add(name);
      return name;
    };
    for (const b of blocks) {
      if (b.name) continue;
      const kind = WEB_LANG[b.lang];
      if (kind === "html" && isPage(b)) b.name = pick([], taken.has("index.html") ? "page" : "index", "html");
      else if (kind === "css") b.name = pick(refs(/<link[^>]*href=["']([^"']+\.css)["']/gi), "styles", "css");
      else if (kind === "js") b.name = pick(refs(/<script[^>]*src=["']([^"']+\.m?js)["']/gi), "script", "js");
    }
  }

  const named = blocks.filter((b) => b.name);
  const whole = named.filter((b) => b.lang !== "edit");
  const edits = named.filter((b) => b.lang === "edit");
  const had = new Set(base?.map((f) => f.path));
  // A new project is a reply that stands on its own: it has a start page (or, for a design board, its notes and
  // styles) and every stylesheet and script its pages link to. Anything less is a change to the project before it,
  // and the files it does not mention are kept.
  const names = new Set(whole.map((b) => b.name));
  const linked = whole.filter((b) => WEB_LANG[b.lang] === "html").flatMap((b) =>
    [...b.code.matchAll(/<(?:link[^>]*href|script[^>]*src)=["']([^"'#?]+\.(?:css|m?js))["']/gi)].map((r) => r[1].replace(/^\.?\//, "")).filter((n) => FILE_NAME.test(n) && !/^https?:/i.test(n)));
  const standsAlone =
    (names.has("index.html") && linked.every((n) => names.has(n) || !had.has(n))) ||
    (names.has("package.json") && whole.length >= 3) ||
    (names.has("notes.md") && names.has("styles.css") && whole.some((b) => b.name.startsWith("screens/")));
  const fresh = edits.length === 0 && standsAlone;
  const change = !!base && !fresh && named.length > 0;

  // One web file still being written is the start of a project: show the card at once, not raw code.
  const starting = named.length === 1 && !named[0].done && (!!WEB_LANG[named[0].lang] || named[0].name.startsWith("screens/") || BUILT.test(named[0].name));
  if (!change && named.length < 2 && !starting && !(single && named.length === 1 && named[0].done && !!WEB_LANG[named[0].lang])) return null;

  // Later versions of the same path replace earlier ones; files the reply does not mention stay as they were.
  const byPath = new Map<string, ProjectFile>();
  if (change) for (const f of base!) byPath.set(f.path, { ...f, done: true });
  let failed = 0;
  for (const b of named) {
    const done = b.done || !live;
    if (b.lang !== "edit") { byPath.set(b.name, { lang: b.lang, path: b.name, code: b.code, done }); continue; }
    const file = byPath.get(b.name);
    if (!file) { failed++; continue; }
    const result = applyChanges(file.code, b.code, done);
    failed += result.failed;
    byPath.set(b.name, { ...file, code: result.code, done });
  }
  return { files: [...byPath.values()], interrupted: !live && named.some((b) => !b.done), failed, spans: named.map((b) => b.span) };
}

// What each earlier reply left behind, so the chat does not work it out again on every keystroke.
const after = new Map<string, { text: string; base?: ProjectFile[]; files?: ProjectFile[]; own?: Record<string, string>; merged?: ProjectFile[] }>();

/**
 * For each reply, the project as it stood just before it. Pass the assistant
 * replies of a conversation in order. The last one is never needed as a base,
 * so a reply that is still being written costs nothing here.
 */
export function projectBases(replies: { id: string; text: string }[]): Map<string, ProjectFile[] | undefined> {
  const bases = new Map<string, ProjectFile[] | undefined>();
  let current: ProjectFile[] | undefined;
  replies.forEach((r, i) => {
    bases.set(r.id, current);
    if (i === replies.length - 1) return;
    let known = after.get(r.id);
    if (!known || known.text !== r.text || known.base !== current) {
      // A single finished page counts too, so it can be changed with edits afterwards.
      known = { text: r.text, base: current, files: parseProject(r.text, false, current, true)?.files };
      after.set(r.id, known);
      if (after.size > 400) after.delete(after.keys().next().value as string);
    }
    if (known.files) {
      // Changes the person made on the canvas are part of the project the next reply starts from.
      const own = editsFor(keyOf(r.id));
      if (known.own !== own) {
        known.own = own;
        const files = known.files;
        known.merged = Object.keys(own).length ? files.map((f) => (own[f.path] !== undefined ? { ...f, code: own[f.path] } : f)) : files;
      }
      current = known.merged;
    }
  });
  return bases;
}

/** The key of the project a reply holds. */
const keyOf = (messageId: string) => "m" + messageId.replace(/[^\w-]/g, "");

/**
 * The files the person changed by hand in the newest project of a conversation.
 * The assistant never saw these versions, so they are sent along with the next message.
 */
export function handEdits(replies: { id: string; text: string }[]): { path: string; code: string }[] {
  projectBases([...replies, { id: "", text: "" }]);
  for (let i = replies.length - 1; i >= 0; i--) {
    if (!after.get(replies[i].id)?.files) continue;
    return Object.entries(editsFor(keyOf(replies[i].id))).map(([path, code]) => ({ path, code }));
  }
  return [];
}

// The chat page says how a request made on the canvas is sent to the assistant (false: not sent, try again later),
// and which project is the newest one. Only that one can be edited by hand: older ones are history.
let asker: ((text: string) => boolean) | null = null;
export function setProjectAsker(fn: ((text: string) => boolean) | null) { asker = fn; }
let newest: string | null = null;
export function setNewestProject(messageId: string | null) {
  const key = messageId ? keyOf(messageId) : null;
  if (key === newest) return;
  newest = key;
  panelListeners.forEach((fn) => fn());
}
const useNewest = () => useSyncExternalStore(subscribePanel, () => newest, () => null);

/** What is being made, in a designer's words rather than as a file name. */
function stepName(path: string, built: boolean): string {
  const name = path.split("/").pop() ?? path;
  if (built) return `Writing ${name}`;
  if (/(^|\/)index\.html?$/.test(path)) return "Laying out the page";
  if (/\.html?$/.test(path)) return `Designing the ${name.replace(/\.html?$/, "").replace(/[-_]/g, " ")} page`;
  if (/\.css$/.test(path)) return "Choosing colours and type";
  if (/\.m?js$/.test(path)) return "Adding interactions";
  return `Preparing ${name}`;
}

export function extractProject(markdown: string, live = true, messageId?: string, base?: ProjectFile[]): string {
  const parsed = parseProject(markdown, live, base);
  if (!parsed) return markdown;
  const { files: unique, interrupted, failed, spans } = parsed;
  // One project per reply: its key stays the same from the first line to the last, so the card and the panel keep their place.
  const key = messageId ? keyOf(messageId) : keyFor(unique);
  // A project that has just started being written opens in the side panel by itself, once.
  if (live && !projects.has(key) && typeof window !== "undefined" && window.matchMedia(WIDE).matches) {
    queueMicrotask(() => openPanel(key));
  }
  // Re-added at the end each time, so the ones in use are the last to go; the one open in the panel never goes.
  projects.delete(key);
  projects.set(key, { files: unique, interrupted, failed });
  if (projects.size > 120) {
    for (const old of projects.keys()) {
      if (old !== panelId && old !== key) { projects.delete(old); break; }
    }
  }

  let out = "";
  let cursor = 0;
  spans.forEach(([start, end], i) => {
    out += markdown.slice(cursor, start);
    if (i === 0) out += "```tatai-project\n" + key + "\n```";
    cursor = end;
  });
  // Text between file blocks is just separators ("styles.css:"); drop lone labels.
  return (out + markdown.slice(cursor)).replace(/\n{3,}/g, "\n\n");
}

// ── Building a runnable page from the files ────────────────────────────────

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** One HTML document with the project's own CSS and JS inlined, so it runs inside a sandboxed frame. */
export function bundle(files: ProjectFile[], page: string): string {
  const get = (p: string) => files.find((f) => f.path === p || f.path.endsWith("/" + p) || p.endsWith("/" + f.path));
  const html = get(page)?.code ?? "";
  let out = html;
  const styles: ProjectFile[] = [];
  const scripts: ProjectFile[] = [];
  let linkedStyles = 0;
  let linkedScripts = 0;
  const safeJs = (code: string) => code.replace(/<\/script/gi, "<\\/script");
  for (const f of files) {
    const name = esc(f.path.split("/").pop() ?? f.path);
    if (f.lang === "css" || f.path.endsWith(".css")) {
      styles.push(f);
      out = out.replace(new RegExp(`<link[^>]*href=["'][^"']*${name}["'][^>]*>`, "gi"), () => { linkedStyles++; return `<style>\n${f.code}\n</style>`; });
    } else if (/^(js|javascript|mjs)$/.test(f.lang) || f.path.endsWith(".js")) {
      scripts.push(f);
      out = out.replace(new RegExp(`<script[^>]*src=["'][^"']*${name}["'][^>]*>\\s*</script>`, "gi"), () => { linkedScripts++; return `<script>\n${safeJs(f.code)}\n</script>`; });
    }
  }
  // A page that forgot to link the project's styles or script still gets them, so the preview is never bare.
  if (styles.length && !linkedStyles) {
    const css = `<style>\n${styles.map((f) => f.code).join("\n")}\n</style>`;
    out = /<\/head>/i.test(out) ? out.replace(/<\/head>/i, () => css + "</head>") : css + out;
  }
  if (scripts.length && !linkedScripts && !/<script[\s>]/i.test(out)) {
    const js = `<script>\n${scripts.map((f) => safeJs(f.code)).join("\n")}\n</script>`;
    out = /<\/body>/i.test(out) ? out.replace(/<\/body>/i, () => js + "</body>") : out + js;
  }
  // Links to the project's other pages are handed to the card, which switches page.
  const nav = `<script>document.addEventListener("click",function(e){var a=e.target.closest&&e.target.closest("a");if(!a)return;var h=a.getAttribute("href")||"";if(/^[\\w.\\/-]+\\.html?(#.*)?$/.test(h)){e.preventDefault();parent.postMessage({tataiNav:h.split("#")[0].replace(/^\\.?\\//,"")},"*");}});</script>`;
  return /<\/body>/i.test(out) ? out.replace(/<\/body>/i, () => nav + "</body>") : out + nav;
}

// ── ZIP download (stored, no compression) ───────────────────────────────────

const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(bytes: Uint8Array) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export function zip(files: { path: string; code: string }[]): Blob {
  const enc = new TextEncoder();
  const parts: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const f of files) {
    const name = enc.encode(f.path);
    const data = enc.encode(f.code);
    const crc = crc32(data);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true); local.setUint16(4, 20, true); local.setUint16(6, 0x0800, true);
    local.setUint32(14, crc, true); local.setUint32(18, data.length, true); local.setUint32(22, data.length, true);
    local.setUint16(26, name.length, true);
    parts.push(new Uint8Array(local.buffer), name, data);
    const dir = new DataView(new ArrayBuffer(46));
    dir.setUint32(0, 0x02014b50, true); dir.setUint16(4, 20, true); dir.setUint16(6, 20, true); dir.setUint16(8, 0x0800, true);
    dir.setUint32(16, crc, true); dir.setUint32(20, data.length, true); dir.setUint32(24, data.length, true);
    dir.setUint16(28, name.length, true); dir.setUint32(42, offset, true);
    central.push(new Uint8Array(dir.buffer), name);
    offset += 30 + name.length + data.length;
  }
  const dirSize = central.reduce((n, p) => n + p.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
  end.setUint32(12, dirSize, true); end.setUint32(16, offset, true);
  return new Blob([...parts, ...central, new Uint8Array(end.buffer)] as BlobPart[], { type: "application/zip" });
}

// ── Design boards: several screens laid out side by side ────────────────────

/** The screens of a design: HTML files inside a `screens/` folder, in the order they were written. */
export function screensOf(files: ProjectFile[]): ProjectFile[] {
  return files.filter((f) => /^screens\/.+\.html?$/i.test(f.path));
}
/** A project is a design board when it has at least two screens. */
export const isDesign = (files: ProjectFile[]) => screensOf(files).length >= 2;

/** The frame a screen is drawn in: a phone unless the screen says otherwise with <meta name="frame" content="1280x800">. */
export function frameOf(code: string): { w: number; h: number } {
  const m = code.match(/<meta[^>]*name=["']frame["'][^>]*content=["'](\d{3,4})\s*[x×]\s*(\d{3,4})["']/i);
  const w = m ? Number(m[1]) : 390;
  const h = m ? Number(m[2]) : 844;
  return { w: Math.min(Math.max(w, 280), 1600), h: Math.min(Math.max(h, 400), 1400) };
}
const screenName = (f: ProjectFile) =>
  (f.code.match(/<title>([^<]{1,60})<\/title>/i)?.[1] ?? (f.path.split("/").pop() ?? "").replace(/\.html?$/i, "").replace(/^\d+[-_. ]*/, "").replace(/[-_]+/g, " ")).trim() || "Screen";

/** The board's title and note come from notes.md: a first "# Title" line, then a few plain lines. */
export function notesOf(files: ProjectFile[]): { title: string; note: string } {
  const raw = files.find((f) => /(^|\/)notes\.md$/i.test(f.path))?.code ?? "";
  const lines = raw.split("\n");
  const head = lines.findIndex((l) => /^#\s+/.test(l));
  const title = head >= 0 ? lines[head].replace(/^#\s+/, "").trim() : "";
  const note = lines
    .filter((_, i) => i !== head)
    .map((l) => l.replace(/^\s*[-*]\s+/, "• ").replace(/[*_`#]/g, "").trim())
    .filter(Boolean)
    .join("\n");
  return { title, note };
}

const zooms = new Map<string, number>();
const ZOOM_STEPS = [0.25, 0.33, 0.42, 0.5, 0.6, 0.75, 1];

function saveFile(name: string, text: string, type: string) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

/**
 * The canvas: every screen in its frame, in one row, with the designer's note
 * beside them. Frames on the canvas are pictures; opening one makes it live.
 */
export function DesignBoard({ id, files, tall }: { id: string; files: ProjectFile[]; tall?: boolean }) {
  const screens = screensOf(files);
  const { title, note } = notesOf(files);
  const zoomKey = id + (tall ? ":full" : "");
  const [zoom, setZoomState] = useState(zooms.get(zoomKey) ?? (tall ? 0.6 : 0.42));
  const [open, setOpen] = useState<number | null>(null);
  const [fit, setFit] = useState(1);
  const setZoom = (z: number) => { zooms.set(zoomKey, z); setZoomState(z); };
  const step = (dir: 1 | -1) => {
    const i = ZOOM_STEPS.findIndex((z) => z >= zoom - 0.001);
    setZoom(ZOOM_STEPS[Math.min(ZOOM_STEPS.length - 1, Math.max(0, (i < 0 ? ZOOM_STEPS.length - 1 : i) + dir))]);
  };

  // Shared files (the design system) must be finished before a screen can be drawn with them.
  const sharedReady = files.filter((f) => !/\.html?$/i.test(f.path) && !/\.md$/i.test(f.path)).every((f) => f.done);
  const docs = useMemo(() => {
    const out: Record<string, string> = {};
    if (sharedReady) for (const s of screens) if (s.done) out[s.path] = bundle(files, s.path);
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [files, sharedReady]);

  const shown = open !== null ? screens[open] : undefined;
  const shownFrame = shown ? frameOf(shown.code) : null;

  // The opened screen is scaled to fit the window, and the arrow keys move between screens.
  useEffect(() => {
    if (open === null || !shownFrame) return;
    const measure = () => setFit(Math.min(1, (window.innerHeight - 120) / shownFrame.h, (window.innerWidth - 150) / shownFrame.w));
    measure();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(null);
      if (e.key === "ArrowRight") setOpen((i) => (i === null ? i : Math.min(screens.length - 1, i + 1)));
      if (e.key === "ArrowLeft") setOpen((i) => (i === null ? i : Math.max(0, i - 1)));
    };
    window.addEventListener("resize", measure);
    window.addEventListener("keydown", onKey);
    return () => { window.removeEventListener("resize", measure); window.removeEventListener("keydown", onKey); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, shownFrame?.w, shownFrame?.h, screens.length]);

  const small = "flex items-center justify-center w-6 h-6 rounded-md text-neutral-400 dark:text-white/40 hover:bg-neutral-200 dark:hover:bg-white/[0.1] hover:text-neutral-700 dark:hover:text-white transition-colors";
  const fileName = (f: ProjectFile) => (f.path.split("/").pop() ?? "screen.html");

  return (
    <div className={`relative ${tall ? "flex-1 min-h-0" : "h-[560px] max-h-[75vh]"} bg-[#f1f0ed] dark:bg-[#17171a]`} style={PLAIN_TEXT}>
      <div
        className="h-full overflow-auto"
        style={{ backgroundImage: "radial-gradient(rgba(125,125,125,0.22) 1px, transparent 1px)", backgroundSize: "18px 18px" }}
        onWheel={(e) => { if (e.ctrlKey || e.metaKey) { e.preventDefault(); step(e.deltaY < 0 ? 1 : -1); } }}
      >
        <div className="w-max min-w-full px-8 pt-7 pb-16">
          {title && <h3 className="mb-5 text-[19px] font-bold tracking-tight text-neutral-900 dark:text-white">{title}</h3>}
          <div className="flex items-start gap-7">
            {screens.map((s, i) => {
              const { w, h } = frameOf(s.code);
              const doc = docs[s.path];
              return (
                <figure key={s.path} className="shrink-0" style={{ width: Math.max(w * zoom, 120) }}>
                  <figcaption className="mb-2 flex items-center gap-1 text-[12.5px] text-neutral-500 dark:text-white/50">
                    <span className="truncate mr-auto">{i + 1} · {screenName(s)}</span>
                    {doc && <button onClick={() => setOpen(i)} className={small} title="Open this screen"><Maximize2 className="w-3.5 h-3.5" /></button>}
                    {doc && <button onClick={() => saveFile(fileName(s), doc, "text/html")} className={small} title="Download this screen"><Download className="w-3.5 h-3.5" /></button>}
                  </figcaption>
                  <div
                    className="relative overflow-hidden bg-white shadow-[0_1px_2px_rgba(0,0,0,0.06),0_10px_28px_rgba(0,0,0,0.10)] ring-1 ring-black/[0.06]"
                    style={{ width: w * zoom, height: h * zoom, borderRadius: (w <= 520 ? 30 : 12) * zoom }}
                  >
                    {doc ? (
                      <>
                        <iframe
                          srcDoc={doc}
                          title={screenName(s)}
                          sandbox="allow-scripts"
                          tabIndex={-1}
                          scrolling="no"
                          className="block border-0 bg-white pointer-events-none"
                          style={{ width: w, height: h, transform: `scale(${zoom})`, transformOrigin: "0 0" }}
                        />
                        <button onClick={() => setOpen(i)} className="absolute inset-0 cursor-zoom-in focus-visible:ring-2 focus-visible:ring-brand-500" aria-label={`Open ${screenName(s)}`} />
                      </>
                    ) : (
                      <span className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-[12px] text-neutral-400" role="status">
                        <Loader2 className="w-4 h-4 animate-spin" /> Designing…
                      </span>
                    )}
                  </div>
                </figure>
              );
            })}
            {note && (
              <aside className="shrink-0 w-[210px] mt-7 rounded-md bg-[#dbe7fb] dark:bg-[#26344d] px-3.5 py-3 text-[12px] leading-[1.55] text-[#27406b] dark:text-[#c5d6f5] whitespace-pre-line shadow-sm">
                {note}
              </aside>
            )}
          </div>
        </div>
      </div>

      <div className="absolute bottom-3 right-3 flex items-center gap-0.5 rounded-lg bg-white dark:bg-ink-850 px-1 py-1 shadow-md ring-1 ring-black/[0.06] dark:ring-white/[0.08]">
        <button onClick={() => step(-1)} className={small} title="Zoom out" disabled={zoom <= ZOOM_STEPS[0]}><Minus className="w-3.5 h-3.5" /></button>
        <span className="w-10 text-center text-[12px] tabular-nums text-neutral-600 dark:text-white/70">{Math.round(zoom * 100)}%</span>
        <button onClick={() => step(1)} className={small} title="Zoom in" disabled={zoom >= 1}><Plus className="w-3.5 h-3.5" /></button>
      </div>

      {shown && shownFrame && (
        <div className="fixed inset-0 z-[60] flex flex-col bg-neutral-900/85 backdrop-blur-sm" role="dialog" aria-modal="true" aria-label={screenName(shown)}>
          <div className="flex items-center gap-3 px-4 py-2.5 text-white">
            <span className="text-sm font-semibold truncate">{(open ?? 0) + 1} · {screenName(shown)}</span>
            <span className="text-xs text-white/50 shrink-0">{shownFrame.w} × {shownFrame.h}</span>
            <button onClick={() => saveFile(fileName(shown), docs[shown.path] ?? "", "text/html")} className="ml-auto flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs text-white/80 hover:bg-white/10"><Download className="w-4 h-4" /> Download</button>
            <button onClick={() => setOpen(null)} className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs text-white/80 hover:bg-white/10"><X className="w-4 h-4" /> Close</button>
          </div>
          <div className="flex-1 min-h-0 flex items-center justify-center gap-4 px-4 pb-6" onClick={(e) => { if (e.target === e.currentTarget) setOpen(null); }}>
            <button onClick={() => setOpen(Math.max(0, (open ?? 0) - 1))} disabled={open === 0} className="p-2 rounded-full text-white/80 hover:bg-white/10 disabled:opacity-25" aria-label="Previous screen"><ChevronLeft className="w-6 h-6" /></button>
            <div className="overflow-hidden bg-white shadow-2xl" style={{ width: shownFrame.w * fit, height: shownFrame.h * fit, borderRadius: (shownFrame.w <= 520 ? 30 : 12) * fit }}>
              <iframe
                key={shown.path}
                srcDoc={docs[shown.path] ?? ""}
                title={screenName(shown)}
                sandbox="allow-scripts allow-forms"
                className="block border-0 bg-white"
                style={{ width: shownFrame.w, height: shownFrame.h, transform: `scale(${fit})`, transformOrigin: "0 0" }}
              />
            </div>
            <button onClick={() => setOpen(Math.min(screens.length - 1, (open ?? 0) + 1))} disabled={open === screens.length - 1} className="p-2 rounded-full text-white/80 hover:bg-white/10 disabled:opacity-25" aria-label="Next screen"><ChevronRight className="w-6 h-6" /></button>
          </div>
        </div>
      )}
    </div>
  );
}

// ── The card ────────────────────────────────────────────────────────────────

type View = "auto" | "design" | "preview" | "files";
const views = new Map<string, { view: View; file: string }>();
const PLAIN_TEXT = { fontFamily: "var(--font-plex), var(--font-plex-arabic), ui-sans-serif, system-ui, sans-serif" } as const;

/** Called by the chat once a project is complete, so it can be saved to the library. */
let onComplete: ((p: { title: string; files: ProjectFile[] }) => void) | null = null;
export function setProjectListener(fn: typeof onComplete) {
  onComplete = fn;
}

/**
 * mode "auto" (in the chat): a small card that opens the side panel on a wide screen, the whole project otherwise.
 * mode "panel": the whole project, filling the side panel.
 */
export function ProjectArtifact({ id, mode = "auto" }: { id: string; mode?: "auto" | "panel" }) {
  const wide = useWide();
  const openId = usePanel();
  const newestId = useNewest();
  const inPanel = mode === "panel";
  const project = projects.get(id.trim());
  const edits = useEdits(id.trim());
  // A finished project is shown with the changes made on the canvas.
  const files = useMemo(() => {
    const list = project?.files ?? [];
    if (!list.length || !list.every((f) => f.done)) return list;
    return list.map((f) => (edits[f.path] !== undefined ? { ...f, code: edits[f.path] } : f));
  }, [project, edits]);
  const edited = Object.keys(edits).length > 0;
  const pages = files.filter((f) => /\.html?$/.test(f.path));
  const entry = pages.find((f) => /(^|\/)index\.html?$/.test(f.path))?.path ?? pages[0]?.path ?? "";
  const complete = files.length > 0 && files.every((f) => f.done);
  const interrupted = project?.interrupted ?? false;
  const failed = project?.failed ?? 0;
  const design = isDesign(files);
  // A React, Next.js or other built project is shown as files; only plain web pages run in the preview.
  const built = needsBuild(files);
  const saved = views.get(id);
  const [chosen, setViewState] = useState<View>(saved?.view ?? "auto");
  const [file, setFileState] = useState(saved?.file ?? files[0]?.path ?? "");
  const [page, setPage] = useState(entry);
  const [full, setFull] = useState(false);
  const [copied, setCopied] = useState(false);
  const [editRun, setEditRun] = useState(0);
  const frame = useRef<HTMLIFrameElement>(null);
  const fullFrame = useRef<HTMLIFrameElement>(null);

  const setFile = (f: string) => { views.set(id, { view: chosen, file: f }); setFileState(f); };
  const packageName = files.find((f) => /(^|\/)package\.json$/.test(f.path))?.code.match(/"name"\s*:\s*"([^"]{1,80})"/)?.[1];
  const title = ((design && notesOf(files).title) || (files.find((f) => f.path === entry)?.code.match(/<title>([^<]{1,80})<\/title>/i)?.[1] ?? packageName ?? "Project")).trim();
  const current = files.find((f) => f.path === file) ?? files[0];
  const doc = useMemo(() => (complete && entry && !built ? bundle(files, files.some((f) => f.path === page) ? page : entry) : ""), [complete, entry, built, files, page]);

  // Links between the project's pages.
  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (e.source !== frame.current?.contentWindow && e.source !== fullFrame.current?.contentWindow) return;
      const target = typeof e.data?.tataiNav === "string" ? e.data.tataiNav : "";
      if (target && files.some((f) => f.path === target)) setPage(target);
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [files]);

  useEffect(() => {
    // A project that was cut short is shown, but not kept in the library.
    // Nor is one that cannot be previewed: the library opens creations as live pages.
    if (!(complete && !interrupted && !built)) return;
    // Only once the files have stopped changing: more files may still be on their way.
    const timer = setTimeout(() => {
      onComplete?.({ title, files });
      const plain = files.map(({ path, lang, code }) => ({ path, lang, code }));
      void saveCreation({ id: creationId("site", plain.map((f) => f.path + f.code).join("\n")), kind: "site", title, files: plain });
    }, SETTLE_MS);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [complete, interrupted, id]);

  if (!project) return null;

  const shownPage = files.some((f) => f.path === page) ? page : entry;
  // Only the newest version of a project is edited by hand; later replies are built on it.
  const canEdit = complete && !interrupted && !!entry && !design && !built && (newestId === null || newestId === id.trim() || !id.trim().startsWith("m"));
  // Beside the chat a finished page opens on the design canvas; in the chat itself it opens as a plain preview.
  const wanted = chosen === "auto" ? (canEdit && inPanel ? "design" : "preview") : chosen;
  const editing = wanted === "design" && canEdit;
  const view: "preview" | "files" = wanted === "files" ? "files" : "preview";
  const setView = (v: View) => {
    if (editing && v !== "design" && edited) {
      // Keep the edited version in the library as well.
      const plain = files.map(({ path, lang, code }) => ({ path, lang, code }));
      void saveCreation({ id: creationId("site", plain.map((f) => f.path + f.code).join("\n")), kind: "site", title, files: plain });
    }
    views.set(id, { view: v, file });
    setViewState(v);
  };

  const tab = (active: boolean) =>
    `flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium transition-colors ${
      active ? "bg-white dark:bg-white/[0.12] text-neutral-900 dark:text-white shadow-sm" : "text-neutral-500 dark:text-white/50 hover:text-neutral-800 dark:hover:text-white/80"
    }`;
  const action = "flex items-center gap-1 px-2 py-1 rounded-md text-xs text-neutral-500 dark:text-neutral-400 hover:bg-neutral-200 dark:hover:bg-white/[0.08] transition-colors";
  const writing = files.find((f) => !f.done);

  const downloadZip = () => {
    const url = URL.createObjectURL(zip(files));
    const a = document.createElement("a");
    a.href = url;
    a.download = `${title.replace(/[^\w-]+/g, "-").replace(/^-|-$/g, "").toLowerCase() || "project"}.zip`;
    a.click();
    URL.revokeObjectURL(url);
  };
  const openTab = () => {
    const escaped = doc.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
    const shell = `<!doctype html><meta charset="utf-8"><title>${title.replace(/</g, "")}</title><style>html,body,iframe{margin:0;border:0;width:100%;height:100%}</style><iframe sandbox="allow-scripts allow-forms allow-modals" srcdoc="${escaped}"></iframe>`;
    window.open(URL.createObjectURL(new Blob([shell], { type: "text/html" })), "_blank", "noopener");
  };

  // In the chat on a wide screen: a small card; the project itself is in the side panel.
  if (!inPanel && wide) {
    const open = openId === id;
    const line = interrupted ? "Stopped early" : !complete ? `${design ? `Designing ${writing?.path.split("/").pop() ?? "screens"}` : writing ? stepName(writing.path, built) : "Working"}…`
      : `${design ? `${screensOf(files).length} screens · ` : built ? `${files.length} files · ` : ""}${open ? "Open beside the chat" : "Click to open"}`;
    return (
      <div className="my-4 flex items-center gap-1 max-w-[520px] rounded-xl border border-neutral-200 dark:border-white/[0.08] bg-neutral-50 dark:bg-ink-850 whitespace-normal text-left" style={PLAIN_TEXT}>
        <button onClick={() => openPanel(open ? null : id)} aria-pressed={open} className="flex-1 min-w-0 flex items-center gap-3 px-3.5 py-3 text-left rounded-xl hover:bg-neutral-100 dark:hover:bg-white/[0.04] transition-colors">
          <span className="w-9 h-9 shrink-0 rounded-lg flex items-center justify-center bg-brand-50 dark:bg-brand-500/15 text-brand-600 dark:text-brand-300">
            {!complete ? <Loader2 className="w-4 h-4 animate-spin" /> : design ? <LayoutGrid className="w-4 h-4" /> : <PanelRight className="w-4 h-4" />}
          </span>
          <span className="min-w-0">
            <span className="block text-[13.5px] font-semibold text-neutral-900 dark:text-white truncate">{title}</span>
            <span className={`block text-[12px] truncate ${interrupted ? "text-amber-600 dark:text-amber-400" : "text-neutral-500 dark:text-white/50"}`} role="status">{line}</span>
          </span>
        </button>
        <button onClick={downloadZip} className={`${action} mr-2 shrink-0`} title="Download all files as a ZIP"><Download className="w-3.5 h-3.5" /> ZIP</button>
      </div>
    );
  }

  return (
    <>
      <div className={inPanel ? "h-full flex flex-col whitespace-normal text-left bg-white dark:bg-ink-800" : "my-4 rounded-xl overflow-hidden border border-neutral-200 dark:border-white/[0.08] whitespace-normal text-left"} style={PLAIN_TEXT}>
        <div className="flex items-center gap-2 bg-neutral-100 dark:bg-ink-850 px-3 py-2 border-b border-neutral-200 dark:border-white/[0.08]">
          <span className="text-[13px] font-semibold text-neutral-800 dark:text-white/90 truncate">{title}</span>
          {(design || built) && <span className="text-[11.5px] text-neutral-400 dark:text-white/35 shrink-0">{design ? `${screensOf(files).length} screens` : `${files.length} files`}</span>}
          {files.length > 0 ? (
            <div className="ml-1 inline-flex p-0.5 rounded-lg bg-neutral-200/70 dark:bg-white/[0.06]" role="tablist" aria-label="View">
              {canEdit && <button role="tab" aria-selected={editing} onClick={() => setView("design")} className={tab(editing)}><MousePointerClick className="w-3.5 h-3.5" /> Design</button>}
              {!(built && complete) && <button role="tab" aria-selected={view === "preview" && !editing} onClick={() => setView("preview")} className={tab(view === "preview" && !editing)}>{design ? <LayoutGrid className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />} {design ? "Canvas" : complete ? "Preview" : "Progress"}</button>}
              <button role="tab" aria-selected={view === "files"} onClick={() => setView("files")} className={tab(view === "files")}><Code2 className="w-3.5 h-3.5" /> Code</button>
            </div>
          ) : null}
          {!complete && (
            <span className="ml-1 flex items-center gap-1.5 text-xs text-neutral-500 dark:text-white/50 truncate" role="status">
              <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" /> {design ? `Designing ${writing?.path.split("/").pop() ?? "screens"}` : writing ? stepName(writing.path, built) : "Working"}
            </span>
          )}
          {edited && !editing && <span className="text-[11.5px] text-brand-600 dark:text-brand-300 shrink-0">Edited</span>}
          {interrupted && (
            <span className="ml-1 text-xs text-amber-600 dark:text-amber-400 truncate" role="status" title="The reply stopped before every file was finished. Ask again to get the full version.">
              Stopped early
            </span>
          )}
          {failed > 0 && complete && !interrupted && (
            <span className="ml-1 text-xs text-amber-600 dark:text-amber-400 truncate" role="status" title="tatAI described a change to text that is not in the files, so that part was left as it was. Ask for the change again.">
              {failed === 1 ? "1 change was not applied" : `${failed} changes were not applied`}
            </span>
          )}
          <div className="ml-auto flex items-center gap-0.5 shrink-0">
            {(complete || design) && entry && !built && <button onClick={() => setFull(true)} className={action} title="Full screen"><Maximize2 className="w-3.5 h-3.5" /></button>}
            {complete && entry && !design && !built && <button onClick={openTab} className={action} title="Open in a new tab"><ExternalLink className="w-3.5 h-3.5" /></button>}
            <button onClick={downloadZip} className={action} title="Download all files as a ZIP"><Download className="w-3.5 h-3.5" /> ZIP</button>
            {inPanel && <button onClick={() => openPanel(null)} className={action} title="Close" aria-label="Close the panel"><X className="w-3.5 h-3.5" /></button>}
          </div>
        </div>

        {design && view === "preview" ? (
          <DesignBoard id={id} files={files} tall={inPanel} />
        ) : !complete && view === "preview" ? (
          // While the files are being written: what is done and what is in progress, not a wall of code.
          <ul className={`px-4 py-3 space-y-1.5 bg-neutral-50 dark:bg-ink-850 ${inPanel ? "flex-1 overflow-y-auto" : ""}`} role="status" aria-label="Progress">
            {files.map((f) => (
              <li key={f.path} className="flex items-center gap-2.5 text-[13px]">
                {f.done ? <Check className="w-3.5 h-3.5 shrink-0 text-emerald-500" /> : <Loader2 className="w-3.5 h-3.5 shrink-0 animate-spin text-brand-500" />}
                <span className={`truncate ${built ? "font-mono text-[12.5px]" : ""} ${f.done ? "text-neutral-500 dark:text-white/50" : "text-neutral-900 dark:text-white"}`}>{built ? f.path : stepName(f.path, false)}</span>
                {built && <span className="ml-auto shrink-0 tabular-nums text-[11.5px] text-neutral-400 dark:text-white/35">{f.code.split("\n").length} lines</span>}
              </li>
            ))}
          </ul>
        ) : canEdit && editing && view === "preview" ? (
          <EditCanvas
            key={`${shownPage}:${editRun}`}
            id={id.trim()}
            page={shownPage}
            files={files}
            title={title}
            edited={edits[shownPage] !== undefined}
            build={bundle}
            onRestart={() => setEditRun((n) => n + 1)}
            side={inPanel}
            onAsk={asker ? (text) => asker?.(text) ?? false : undefined}
            className={inPanel ? "flex-1 min-h-0" : "h-[540px]"}
          />
        ) : complete && view === "preview" && entry && !built ? (
          <iframe ref={frame} srcDoc={doc} title={title} sandbox="allow-scripts allow-forms allow-modals" className={`block w-full border-0 bg-white ${inPanel ? "flex-1 min-h-0" : "h-[540px]"}`} />
        ) : (
          <div className={`flex bg-neutral-50 dark:bg-ink-850 ${inPanel ? "flex-1 min-h-0" : "h-[540px] max-h-[70vh]"}`}>
            <ul className="w-[168px] shrink-0 border-r border-neutral-200 dark:border-white/[0.08] py-2 overflow-y-auto" aria-label="Files">
              {files.map((f) => (
                <li key={f.path}>
                  <button
                    onClick={() => setFile(f.path)}
                    aria-current={current?.path === f.path}
                    className={`w-full flex items-center gap-2 px-3 py-1.5 text-left text-[12.5px] font-mono truncate ${
                      current?.path === f.path ? "bg-neutral-200/70 dark:bg-white/[0.08] text-neutral-900 dark:text-white" : "text-neutral-600 dark:text-white/55 hover:bg-neutral-100 dark:hover:bg-white/[0.04]"
                    }`}
                  >
                    {f.done ? <FileCode2 className="w-3.5 h-3.5 shrink-0 opacity-60" /> : <Loader2 className="w-3.5 h-3.5 shrink-0 animate-spin" />}
                    <span className="truncate">{f.path}</span>
                  </button>
                </li>
              ))}
            </ul>
            <div className="relative flex-1 min-w-0 flex flex-col">
              {built && complete && (
                <p className="px-4 py-2 text-[12.5px] text-neutral-600 dark:text-white/60 border-b border-neutral-200 dark:border-white/[0.08]">
                  This project has to be installed before it runs, so there is no live preview. Download the ZIP and run the commands below the card.
                </p>
              )}
              <div className="relative flex-1 min-h-0">
              {current && (
                <button
                  onClick={() => { navigator.clipboard.writeText(current.code); setCopied(true); setTimeout(() => setCopied(false), 2000); }}
                  className={`${action} absolute top-2 right-3 bg-neutral-100/90 dark:bg-ink-850/90`}
                  title={`Copy ${current.path}`}
                >
                  {copied ? <Check className="w-3.5 h-3.5 text-green-500" /> : <Copy className="w-3.5 h-3.5" />}
                </button>
              )}
              <pre className="h-full overflow-auto px-4 py-3 text-[12.5px] leading-relaxed">
                <code className="font-mono text-neutral-800 dark:text-neutral-200 whitespace-pre">{current?.code}</code>
              </pre>
              </div>
            </div>
          </div>
        )}
      </div>

      {full && (
        <div className="fixed inset-0 z-50 flex flex-col bg-white dark:bg-ink-900" style={PLAIN_TEXT}>
          <div className="flex items-center justify-between px-4 py-2 border-b border-neutral-200 dark:border-white/[0.08]">
            <span className="text-sm font-semibold text-neutral-800 dark:text-white truncate">{title}</span>
            <button onClick={() => setFull(false)} className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs text-neutral-600 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-white/[0.08]">
              <X className="w-4 h-4" /> Close
            </button>
          </div>
          {design ? (
            <DesignBoard id={id} files={files} tall />
          ) : (
            <iframe ref={fullFrame} srcDoc={doc} title={title} sandbox="allow-scripts allow-forms allow-modals" className="flex-1 w-full border-0 bg-white" />
          )}
        </div>
      )}
    </>
  );
}
