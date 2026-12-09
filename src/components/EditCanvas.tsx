"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { AlignCenter, AlignLeft, AlignRight, Bold, ImageUp, Italic, Minus, Monitor, Plus, RotateCcw, Send, Smartphone, Trash2, Underline, Undo2, X } from "lucide-react";

/**
 * Edit a generated page by pointing at it: click an element to select it,
 * double-click to change its words, and use the bar above it for font, size,
 * colour, alignment, or to swap a picture.
 *
 * The page keeps running inside its sandboxed frame. Every element of the
 * page's HTML is numbered before it is shown; a change is sent to the frame to
 * show at once, and applied to the numbered source here, which is then written
 * back to the project file. So an edit changes the file, not a screenshot.
 */

type EditFile = { path: string; lang: string; code: string; done: boolean };

// ── Edited files, kept per project in this browser ──────────────────────────

const KEY = (id: string) => `tatai_edit_${id}`;
const edits = new Map<string, Record<string, string>>();
const listeners = new Set<() => void>();
let version = 0;
const subscribe = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };

export function editsFor(id: string): Record<string, string> {
  let found = edits.get(id);
  if (!found) {
    found = {};
    if (typeof window !== "undefined") {
      try {
        const raw = JSON.parse(localStorage.getItem(KEY(id)) ?? "{}");
        if (raw && typeof raw === "object") for (const [k, v] of Object.entries(raw)) if (typeof v === "string") found[k] = v;
      } catch { /* nothing saved */ }
    }
    edits.set(id, found);
  }
  return found;
}

/** Replace one file of a project with an edited version, or pass null to go back to the original. */
export function setEdit(id: string, path: string, code: string | null) {
  const next = { ...editsFor(id) };
  if (code === null) delete next[path];
  else next[path] = code;
  edits.set(id, next);
  try {
    if (Object.keys(next).length) localStorage.setItem(KEY(id), JSON.stringify(next));
    else localStorage.removeItem(KEY(id));
  } catch { /* storage full: the edit still holds until the page is closed */ }
  version++;
  listeners.forEach((fn) => fn());
}

/** The edited files of a project (path → code). Re-renders the caller when they change. */
export function useEdits(id: string): Record<string, string> {
  useSyncExternalStore(subscribe, () => version, () => 0);
  return editsFor(id);
}

// ── Numbering the page and writing it back ──────────────────────────────────

const SKIP = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "BR", "WBR"]);

function stamp(html: string): { doc: Document; hadDoctype: boolean } {
  const doc = new DOMParser().parseFromString(html, "text/html");
  let n = 0;
  doc.body.querySelectorAll("*").forEach((el) => { if (!SKIP.has(el.tagName)) el.setAttribute("data-te", String(++n)); });
  return { doc, hadDoctype: /^\s*<!doctype/i.test(html) };
}

const serialize = (doc: Document, doctype: boolean) => (doctype ? "<!DOCTYPE html>\n" : "") + doc.documentElement.outerHTML;

function clean(doc: Document, doctype: boolean) {
  const copy = doc.cloneNode(true) as Document;
  copy.querySelectorAll("[data-te]").forEach((el) => el.removeAttribute("data-te"));
  copy.querySelectorAll("[data-te-ui]").forEach((el) => el.remove());
  copy.querySelectorAll("[contenteditable]").forEach((el) => el.removeAttribute("contenteditable"));
  copy.querySelectorAll("[style='']").forEach((el) => el.removeAttribute("style"));
  return serialize(copy, doctype);
}

// ── The script that runs inside the frame ───────────────────────────────────

const AGENT = `<script data-te-ui>(function(){
var P=parent,sel=null,editing=false,timer=0,raf=0,was='';
function mk(css){var d=document.createElement('div');d.setAttribute('data-te-ui','');d.style.cssText='position:fixed;z-index:2147483647;pointer-events:none;box-sizing:border-box;display:none;'+css;document.documentElement.appendChild(d);return d}
var box=mk('border:2px solid #3b82f6'),hov=mk('border:1px solid #3b82f6');
['left:-5px;top:-5px','right:-5px;top:-5px','left:-5px;bottom:-5px','right:-5px;bottom:-5px'].forEach(function(p){var h=document.createElement('div');h.style.cssText='position:absolute;width:8px;height:8px;background:#fff;border:2px solid #3b82f6;box-sizing:border-box;'+p;box.appendChild(h)});
function pick(t){while(t&&t.nodeType===1&&!t.hasAttribute('data-te'))t=t.parentElement;return t&&t.nodeType===1?t:null}
function put(b,el){if(!el||!el.isConnected){b.style.display='none';return null}var r=el.getBoundingClientRect();b.style.display='block';b.style.left=r.left+'px';b.style.top=r.top+'px';b.style.width=r.width+'px';b.style.height=r.height+'px';return r}
function hex(c){var m=/rgba?\\(([^)]+)\\)/.exec(c||'');if(!m)return'';var p=m[1].split(/[ ,\\/]+/).filter(Boolean).map(parseFloat);if(p.length>3&&p[3]===0)return'';return'#'+p.slice(0,3).map(function(n){return('0'+Math.round(n).toString(16)).slice(-2)}).join('')}
function rect(){var r=put(box,sel);return r?{x:r.left,y:r.top,w:r.width,h:r.height,vw:innerWidth,vh:innerHeight}:null}
function info(){var cs=getComputedStyle(sel);return{wordy:wordy(sel),id:sel.getAttribute('data-te'),tag:sel.tagName.toLowerCase(),img:sel.tagName==='IMG',font:(cs.fontFamily||'').split(',')[0].replace(/["']/g,'').trim(),size:Math.round(parseFloat(cs.fontSize)||16),color:hex(cs.color),bg:hex(cs.backgroundColor),bold:(parseInt(cs.fontWeight,10)||400)>=600,italic:cs.fontStyle==='italic',underline:(cs.textDecorationLine||'').indexOf('underline')>=0,align:cs.textAlign,radius:Math.round(parseFloat(cs.borderTopLeftRadius)||0),pad:Math.round(parseFloat(cs.paddingTop)||0),text:(sel.textContent||'').replace(/\\s+/g,' ').trim().slice(0,80),w:Math.round(sel.offsetWidth),h:Math.round(sel.offsetHeight),editing:editing}}
function say(m){P.postMessage({tataiEdit:m},'*')}
function report(){if(sel){rect();say({type:'select',info:info()})}}
function track(){if(raf)return;raf=requestAnimationFrame(function(){raf=0;if(sel){if(!sel.isConnected){sel=null;box.style.display='none';say({type:'select',info:null});return}rect()}})}
function flush(){clearTimeout(timer);if(sel&&editing&&sel.innerHTML!==was){was=sel.innerHTML;say({type:'text',id:sel.getAttribute('data-te'),html:sel.innerHTML})}}
function finish(){if(!editing)return;flush();sel.removeAttribute('contenteditable');editing=false;report()}
function choose(el){finish();sel=el;hov.style.display='none';if(el)report();else{box.style.display='none';say({type:'select',info:null})}}
function stop(e){if(editing&&sel&&sel.contains(e.target))return;e.stopPropagation()}
['mousedown','mouseup','pointerdown','pointerup','touchstart','touchend'].forEach(function(n){addEventListener(n,stop,true)});
addEventListener('submit',function(e){e.preventDefault();e.stopPropagation()},true);
addEventListener('mousemove',function(e){if(editing){hov.style.display='none';return}var el=pick(e.target);if(el&&el!==sel)put(hov,el);else hov.style.display='none'},true);
addEventListener('mouseleave',function(){hov.style.display='none'},true);
function wordy(el){if(!el||el.tagName==='IMG'||el.closest('svg'))return false;if(!el.children.length)return true;for(var i=0;i<el.childNodes.length;i++){var n=el.childNodes[i];if(n.nodeType===3&&n.textContent.trim())return true}return false}
function write(el,e){if(!wordy(el))return;if(el!==sel)choose(el);was=el.innerHTML;el.setAttribute('contenteditable','true');editing=true;el.focus();var s=getSelection(),r=document.caretRangeFromPoint?document.caretRangeFromPoint(e.clientX,e.clientY):null;if(s){if(r&&el.contains(r.startContainer)){s.removeAllRanges();s.addRange(r)}else s.selectAllChildren(el)}report()}
addEventListener('click',function(e){if(editing&&sel&&sel.contains(e.target))return;e.preventDefault();e.stopPropagation();var el=pick(e.target);if(el!==sel)choose(el);else if(el&&e.detail<2)write(el,e)},true);
addEventListener('dblclick',function(e){if(editing&&sel&&sel.contains(e.target))return;e.preventDefault();e.stopPropagation();write(pick(e.target),e)},true);
addEventListener('input',function(){if(!editing)return;clearTimeout(timer);timer=setTimeout(flush,250);track()},true);
addEventListener('keydown',function(e){if(e.key==='Escape'){e.preventDefault();if(editing)finish();else choose(null);return}if(editing){if(e.key==='Enter'&&!e.shiftKey){e.preventDefault();document.execCommand('insertLineBreak')}e.stopPropagation();return}if(sel&&(e.key==='Delete'||e.key==='Backspace')){e.preventDefault();e.stopPropagation();var id=sel.getAttribute('data-te');sel.remove();sel=null;box.style.display='none';say({type:'remove',id:id})}},true);
addEventListener('scroll',track,true);addEventListener('resize',track);
if(window.ResizeObserver)new ResizeObserver(track).observe(document.documentElement);
addEventListener('message',function(e){if(e.source!==P)return;var c=e.data&&e.data.tataiCmd;if(!c)return;
if(c.cmd==='deselect'){choose(null);return}
if(c.cmd==='font'){var l=document.createElement('link');l.rel='stylesheet';l.href=c.href;document.head.appendChild(l);l.onload=track;return}
var el=document.querySelector('[data-te="'+c.id+'"]');if(!el)return;
if(c.cmd==='style'){if(c.value)el.style.setProperty(c.prop,c.value);else el.style.removeProperty(c.prop)}
else if(c.cmd==='attr'){if(c.value===null)el.removeAttribute(c.name);else el.setAttribute(c.name,c.value)}
else if(c.cmd==='remove'){finish();el.remove();if(el===sel||(sel&&!sel.isConnected)){sel=null;box.style.display='none';say({type:'select',info:null})}return}
if(el===sel){report();setTimeout(track,60)}});
say({type:'ready'});
})();</script>`;

// ── Fonts offered in the bar ────────────────────────────────────────────────

const FONTS: { name: string; stack: string; web?: boolean }[] = [
  { name: "Inter", stack: "'Inter', system-ui, sans-serif", web: true },
  { name: "Poppins", stack: "'Poppins', system-ui, sans-serif", web: true },
  { name: "Montserrat", stack: "'Montserrat', system-ui, sans-serif", web: true },
  { name: "DM Sans", stack: "'DM Sans', system-ui, sans-serif", web: true },
  { name: "Space Grotesk", stack: "'Space Grotesk', system-ui, sans-serif", web: true },
  { name: "Playfair Display", stack: "'Playfair Display', Georgia, serif", web: true },
  { name: "Lora", stack: "'Lora', Georgia, serif", web: true },
  { name: "Forum", stack: "'Forum', Georgia, serif", web: true },
  { name: "Bebas Neue", stack: "'Bebas Neue', Impact, sans-serif", web: true },
  { name: "Caveat", stack: "'Caveat', cursive", web: true },
  { name: "JetBrains Mono", stack: "'JetBrains Mono', ui-monospace, monospace", web: true },
  { name: "System", stack: "system-ui, -apple-system, 'Segoe UI', sans-serif" },
  { name: "Georgia", stack: "Georgia, 'Times New Roman', serif" },
];
const fontHref = (name: string) => `https://fonts.googleapis.com/css2?family=${name.replace(/ /g, "+")}:wght@400;500;600;700&display=swap`;

type Info = { wordy: boolean; id: string; tag: string; img: boolean; font: string; size: number; color: string; bg: string; bold: boolean; italic: boolean; underline: boolean; align: string; radius: number; pad: number; text: string; w: number; h: number; editing: boolean };

const history = new Map<string, string[]>();

/** Shrink a chosen picture so it can live inside the page file. */
async function toDataUrl(file: File): Promise<string | null> {
  try {
    const bitmap = await createImageBitmap(file);
    for (const [max, quality] of [[1400, 0.85], [1000, 0.75], [700, 0.65]] as const) {
      const scale = Math.min(1, max / Math.max(bitmap.width, bitmap.height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      canvas.getContext("2d")?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const url = canvas.toDataURL("image/webp", quality);
      if (url.length < 450_000) return url;
    }
  } catch { /* not a picture the browser can read */ }
  return null;
}

export function EditCanvas({
  id, page, files, title, edited, build, onRestart, className, side = false, onAsk,
}: {
  /** Room for a properties panel beside the page; without it the controls sit in a bar above. */
  side?: boolean;
  /** Sends a request about the page, or the selected part of it, to the assistant. */
  onAsk?: (text: string) => boolean;
  id: string;
  page: string;
  files: EditFile[];
  title: string;
  /** True when this page already differs from what was written. */
  edited: boolean;
  /** Turns the project files into one runnable document. */
  build: (files: EditFile[], page: string) => string;
  /** Asks the owner to mount a fresh canvas (after undo or reset, when the frame has to reload). */
  onRestart: () => void;
  className?: string;
}) {
  const stackKey = id + ":" + page;
  // Built once: the frame must not reload while it is being edited.
  const [session] = useState(() => {
    const original = files.find((f) => f.path === page)?.code ?? "";
    const { doc, hadDoctype } = stamp(original);
    const stamped = files.map((f) => (f.path === page ? { ...f, code: serialize(doc, hadDoctype) } : f));
    const html = build(stamped, page);
    const frameDoc = /<\/body>/i.test(html) ? html.replace(/<\/body>(?![\s\S]*<\/body>)/i, () => AGENT + "</body>") : html + AGENT;
    return { doc, hadDoctype, frameDoc, saved: original };
  });
  const frame = useRef<HTMLIFrameElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const saved = useRef(session.saved);
  const dirty = useRef(false);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastPush = useRef(0);
  const [info, setInfo] = useState<Info | null>(null);
  const [canUndo, setCanUndo] = useState(() => (history.get(stackKey)?.length ?? 0) > 0);
  const [note, setNote] = useState("");
  // The page sits on a canvas as an artboard: a desktop or a phone, zoomed to fit unless a zoom is chosen.
  const stage = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState({ w: 0, h: 0 });
  const [device, setDevice] = useState<"desktop" | "phone">("desktop");
  const [zoom, setZoom] = useState<number | null>(null);
  const [ask, setAsk] = useState("");
  useEffect(() => {
    const el = stage.current;
    if (!el) return;
    const measure = () => setRoom({ w: el.clientWidth, h: el.clientHeight });
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => watch.disconnect();
  }, []);

  const write = useCallback(() => {
    if (saveTimer.current) { clearTimeout(saveTimer.current); saveTimer.current = null; }
    if (!dirty.current) return;
    dirty.current = false;
    const html = clean(session.doc, session.hadDoctype);
    if (html === saved.current) return;
    // Changes made in one go (dragging a colour, typing a sentence) undo as one step.
    if (Date.now() - lastPush.current > 900) {
      const stack = history.get(stackKey) ?? [];
      stack.push(saved.current);
      if (stack.length > 40) stack.shift();
      history.set(stackKey, stack);
      setCanUndo(true);
    }
    lastPush.current = Date.now();
    saved.current = html;
    setEdit(id, page, html);
  }, [id, page, session, stackKey]);

  const changed = useCallback(() => {
    dirty.current = true;
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(write, 300);
  }, [write]);

  // Whatever was changed last is written before the canvas goes away.
  useEffect(() => () => write(), [write]);

  const source = (elId: string) => session.doc.querySelector<HTMLElement>(`[data-te="${elId.replace(/[^\d]/g, "")}"]`);
  const tell = (cmd: Record<string, unknown>) => frame.current?.contentWindow?.postMessage({ tataiCmd: cmd }, "*");

  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (e.source !== frame.current?.contentWindow) return;
      const m = e.data?.tataiEdit;
      if (!m || typeof m !== "object") return;
      if (m.type === "select") setInfo(m.info ?? null);
      else if (m.type === "text" && typeof m.id === "string" && typeof m.html === "string") {
        const el = source(m.id);
        if (el) { el.innerHTML = m.html; changed(); }
      } else if (m.type === "remove" && typeof m.id === "string") {
        source(m.id)?.remove();
        setInfo(null);
        changed();
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [changed, session]);

  const style = (prop: string, value: string) => {
    if (!info) return;
    const el = source(info.id);
    if (!el) return;
    if (value) el.style.setProperty(prop, value); else el.style.removeProperty(prop);
    tell({ cmd: "style", id: info.id, prop, value });
    changed();
  };

  const setFont = (name: string) => {
    const font = FONTS.find((f) => f.name === name);
    if (!font) return;
    if (font.web) {
      const href = fontHref(font.name);
      if (!session.doc.head.querySelector(`link[href="${href}"]`)) {
        const link = session.doc.createElement("link");
        link.rel = "stylesheet";
        link.href = href;
        session.doc.head.appendChild(link);
        tell({ cmd: "font", href });
      }
    }
    style("font-family", font.stack);
  };

  const remove = () => {
    if (!info) return;
    source(info.id)?.remove();
    tell({ cmd: "remove", id: info.id });
    setInfo(null);
    changed();
  };

  const replaceImage = async (file: File) => {
    if (!info) return;
    const url = await toDataUrl(file);
    if (!url) { setNote("That picture couldn't be used. Try a JPG or PNG."); setTimeout(() => setNote(""), 4000); return; }
    const el = source(info.id);
    if (!el) return;
    el.setAttribute("src", url);
    el.removeAttribute("srcset");
    tell({ cmd: "attr", id: info.id, name: "srcset", value: null });
    tell({ cmd: "attr", id: info.id, name: "src", value: url });
    changed();
  };

  const undo = () => {
    write();
    const stack = history.get(stackKey) ?? [];
    const previous = stack.pop();
    if (previous === undefined) return;
    setEdit(id, page, previous);
    onRestart();
  };

  const reset = () => {
    write();
    const stack = history.get(stackKey) ?? [];
    stack.push(saved.current);
    history.set(stackKey, stack);
    setEdit(id, page, null);
    onRestart();
  };

  const btn = (on = false) =>
    `flex items-center justify-center w-8 h-8 shrink-0 rounded-md transition-colors ${on ? "bg-brand-50 text-brand-600 dark:bg-brand-500/20 dark:text-brand-300" : "text-neutral-600 dark:text-white/70 hover:bg-neutral-100 dark:hover:bg-white/[0.08]"}`;
  const sep = <span className="w-px h-5 mx-1 shrink-0 bg-neutral-200 dark:bg-white/[0.1]" aria-hidden />;
  const field = "h-8 shrink-0 rounded-md border border-neutral-200 dark:border-white/[0.12] bg-transparent text-[12.5px] text-neutral-800 dark:text-white outline-none focus:border-brand-500";
  const knownFont = FONTS.find((f) => f.name.toLowerCase() === info?.font.toLowerCase());

  // Artboard geometry.
  const boardW = device === "phone" ? 390 : 1280;
  const fit = room.w ? Math.min(1, Math.max(0.2, (room.w - 48) / boardW)) : 1;
  const scale = zoom ?? fit;
  const boardH = device === "phone" ? 844 : Math.max(640, Math.round(((room.h || 700) - 104) / scale));
  const zoomBy = (d: number) => setZoom(Math.min(1.5, Math.max(0.2, Math.round((scale + d) * 10) / 10)));

  const KIND: Record<string, string> = { h1: "heading", h2: "heading", h3: "heading", h4: "heading", p: "paragraph", a: "link", button: "button", img: "picture", section: "section", nav: "navigation", header: "header", footer: "footer", li: "list item", span: "text", svg: "graphic", form: "form", input: "field" };
  const kind = info ? KIND[info.tag] ?? "block" : "";
  const sendAsk = () => {
    const wish = ask.trim();
    if (!wish || !onAsk) return;
    write();
    const about = info ? `On the page, about the ${kind}${info.text ? ` “${info.text}”` : ""}: ` : "On the page: ";
    // Kept in the box when it could not be sent (a reply is still being written, or the message limit was reached).
    if (onAsk(about + wish)) setAsk("");
  };

  // The same controls serve the bar above the page and the panel beside it.
  const textControls = info && !info.img && (
    <>
      <select aria-label="Font" value={knownFont?.name ?? ""} onChange={(e) => setFont(e.target.value)} className={`${field} px-1.5 ${side ? "w-full" : "max-w-[132px]"}`}>
        {!knownFont && <option value="">{info.font || "Font"}</option>}
        {FONTS.map((f) => <option key={f.name} value={f.name}>{f.name}</option>)}
      </select>
      <button onClick={() => style("font-size", `${Math.max(6, info.size - 1)}px`)} className={btn()} title="Smaller" aria-label="Smaller text"><Minus className="w-3.5 h-3.5" /></button>
      <input aria-label="Text size" type="number" min={6} max={300} value={info.size} onChange={(e) => { const n = Number(e.target.value); if (n >= 6 && n <= 300) style("font-size", `${n}px`); }} className={`${field} w-11 text-center tabular-nums`} />
      <button onClick={() => style("font-size", `${Math.min(300, info.size + 1)}px`)} className={btn()} title="Bigger" aria-label="Bigger text"><Plus className="w-3.5 h-3.5" /></button>
      {!side && sep}
      <label className="relative w-8 h-8 shrink-0 flex items-center justify-center rounded-md hover:bg-neutral-100 dark:hover:bg-white/[0.08] cursor-pointer" title="Text colour">
        <span className="w-5 h-5 rounded-md ring-1 ring-black/15 dark:ring-white/25" style={{ background: info.color || "#000000" }} />
        <input type="color" aria-label="Text colour" value={info.color || "#000000"} onChange={(e) => style("color", e.target.value)} className="absolute inset-0 opacity-0 cursor-pointer" />
      </label>
      <button onClick={() => style("font-weight", info.bold ? "400" : "700")} className={btn(info.bold)} aria-pressed={info.bold} title="Bold" aria-label="Bold"><Bold className="w-4 h-4" /></button>
      <button onClick={() => style("font-style", info.italic ? "normal" : "italic")} className={btn(info.italic)} aria-pressed={info.italic} title="Italic" aria-label="Italic"><Italic className="w-4 h-4" /></button>
      <button onClick={() => style("text-decoration", info.underline ? "none" : "underline")} className={btn(info.underline)} aria-pressed={info.underline} title="Underline" aria-label="Underline"><Underline className="w-4 h-4" /></button>
      {!side && sep}
      {([["left", AlignLeft], ["center", AlignCenter], ["right", AlignRight]] as const).map(([value, Icon]) => {
        const on = info.align === value || (value === "left" && info.align === "start") || (value === "right" && info.align === "end");
        return <button key={value} onClick={() => style("text-align", value)} className={btn(on)} aria-pressed={on} title={`Align ${value}`} aria-label={`Align ${value}`}><Icon className="w-4 h-4" /></button>;
      })}
    </>
  );
  const pictureControl = info?.img && (
    <>
      <button onClick={() => picker.current?.click()} className="flex items-center gap-1.5 px-2.5 h-8 rounded-md text-[12.5px] font-medium text-neutral-700 dark:text-white/80 hover:bg-neutral-100 dark:hover:bg-white/[0.08]"><ImageUp className="w-4 h-4" /> Replace picture</button>
      <input ref={picker} type="file" accept="image/*" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) void replaceImage(f); e.target.value = ""; }} />
    </>
  );
  const fillControl = info && (
    <label className="relative w-8 h-8 shrink-0 flex items-center justify-center rounded-md hover:bg-neutral-100 dark:hover:bg-white/[0.08] cursor-pointer" title="Background colour">
      <span
        className="w-5 h-5 rounded-md ring-1 ring-black/15 dark:ring-white/25"
        style={info.bg ? { background: info.bg } : { backgroundImage: "linear-gradient(45deg,#ccc 25%,transparent 25%,transparent 75%,#ccc 75%),linear-gradient(45deg,#ccc 25%,#fff 25%,#fff 75%,#ccc 75%)", backgroundSize: "8px 8px", backgroundPosition: "0 0,4px 4px" }}
      />
      <input type="color" aria-label="Background colour" value={info.bg || "#ffffff"} onChange={(e) => style("background-color", e.target.value)} className="absolute inset-0 opacity-0 cursor-pointer" />
    </label>
  );
  const number = (label: string, value: number, max: number, prop: string) => (
    <label className="flex items-center gap-2 text-[12px] text-neutral-500 dark:text-white/50">
      <span className="w-[86px] shrink-0">{label}</span>
      <input aria-label={label} type="number" min={0} max={max} value={value} onChange={(e) => { const n = Number(e.target.value); if (n >= 0 && n <= max) style(prop, `${n}px`); }} className={`${field} w-16 text-center tabular-nums`} />
    </label>
  );
  const removeButton = info && <button onClick={remove} className={`${btn()} hover:!bg-red-50 hover:!text-red-600 dark:hover:!bg-red-500/15`} title="Delete this element" aria-label="Delete this element"><Trash2 className="w-4 h-4" /></button>;
  const history_ = (
    <div className="flex items-center gap-1 shrink-0">
      <button onClick={undo} disabled={!canUndo} className="flex items-center gap-1 px-2 py-1 rounded-md hover:bg-black/[0.05] dark:hover:bg-white/[0.08] disabled:opacity-35 disabled:cursor-not-allowed" title="Undo the last change"><Undo2 className="w-3.5 h-3.5" /> Undo</button>
      <button onClick={reset} disabled={!edited} className="flex items-center gap-1 px-2 py-1 rounded-md hover:bg-black/[0.05] dark:hover:bg-white/[0.08] disabled:opacity-35 disabled:cursor-not-allowed" title="Go back to the page as it was written"><RotateCcw className="w-3.5 h-3.5" /> Reset</button>
    </div>
  );
  const hint = !info ? "Click anything on the page to edit it" : info.editing ? "Typing — press Esc when done" : info.img ? "Picture selected" : info.wordy ? "Selected — click it again to change the words" : "Section selected — click a text inside it to change the words";
  const heading = "mb-2 text-[11.5px] font-semibold text-neutral-500 dark:text-white/45";
  const askBox = onAsk && (
    <div className={side ? "mt-auto border-t border-neutral-200 dark:border-white/[0.08] p-3" : "flex items-center gap-2 px-2 py-1.5 border-b border-neutral-200 dark:border-white/[0.08] bg-neutral-50 dark:bg-ink-850"}>
      {side && <p className={heading}>{info ? `Ask tatAI about this ${kind}` : "Ask tatAI about the page"}</p>}
      <div className={`flex gap-1.5 ${side ? "items-end" : "flex-1 items-center"}`}>
        <textarea
          value={ask}
          onChange={(e) => setAsk(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); sendAsk(); } }}
          rows={side ? 3 : 1}
          aria-label={info ? `Tell tatAI what to change about this ${kind}` : "Tell tatAI what to change on the page"}
          placeholder={info ? "What should change here?" : "What should change?"}
          className="flex-1 min-w-0 resize-none rounded-lg border border-neutral-200 dark:border-white/[0.12] bg-white dark:bg-white/[0.04] px-2.5 py-1.5 text-[13px] text-neutral-900 dark:text-white placeholder:text-neutral-400 dark:placeholder:text-white/30 outline-none focus:border-brand-500"
        />
        <button onClick={sendAsk} disabled={!ask.trim()} className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-brand-500 text-white hover:bg-brand-600 disabled:opacity-35 disabled:cursor-not-allowed" title="Ask tatAI" aria-label="Ask tatAI"><Send className="w-3.5 h-3.5" /></button>
      </div>
    </div>
  );

  return (
    <div className={`relative flex flex-col ${className ?? ""}`}>
      {!side && (
        <>
          {/* The bar is docked above the page, never on top of it: the page must stay clickable everywhere. */}
          <div className="flex items-center gap-2 h-11 px-2 border-b border-neutral-200 dark:border-white/[0.08] bg-neutral-50 dark:bg-ink-850 text-[12px] text-neutral-600 dark:text-white/60">
            {info ? (
              <div role="toolbar" aria-label="Edit the selected element" className="flex items-center gap-0.5 min-w-0 overflow-x-auto">
                {pictureControl}
                {textControls}
                {sep}
                {fillControl}
                {removeButton}
                <button onClick={() => { tell({ cmd: "deselect" }); setInfo(null); }} className={btn()} title="Deselect" aria-label="Deselect"><X className="w-4 h-4" /></button>
              </div>
            ) : (
              <span className="px-1 truncate text-neutral-400 dark:text-white/35">Nothing selected</span>
            )}
            <div className="ml-auto">{history_}</div>
          </div>
          {askBox}
          <p className="px-3 py-1 border-b border-neutral-200 dark:border-white/[0.08] bg-brand-50/60 dark:bg-brand-500/[0.08] text-[11.5px] text-neutral-600 dark:text-white/60 truncate" role="status">{hint}</p>
        </>
      )}

      <div className="flex flex-1 min-h-0">
        {/* The canvas: the page as an artboard, zoomed to fit. */}
        <div className="relative flex-1 min-w-0">
          <div ref={stage} className="absolute inset-0 overflow-auto bg-neutral-200/70 dark:bg-ink-950">
            <div className="mx-auto px-6 pt-3 pb-16" style={{ width: boardW * scale + 48 }}>
              <p className="mb-1.5 flex items-center gap-1.5 text-[11.5px] text-neutral-500 dark:text-white/45">
                {device === "phone" ? <Smartphone className="w-3.5 h-3.5" /> : <Monitor className="w-3.5 h-3.5" />}
                <span className="truncate">{title}</span>
                <span className="tabular-nums text-neutral-400 dark:text-white/30">{boardW} wide</span>
              </p>
              <div className="overflow-hidden rounded-[3px] bg-white shadow-[0_2px_14px_rgba(0,0,0,0.16)] ring-1 ring-black/10" style={{ width: boardW * scale, height: boardH * scale }}>
                <iframe ref={frame} srcDoc={session.frameDoc} title={`Editing ${title}`} sandbox="allow-scripts" className="block border-0 bg-white" style={{ width: boardW, height: boardH, transform: scale === 1 ? undefined : `scale(${scale})`, transformOrigin: "0 0" }} />
              </div>
            </div>
          </div>
          <div className="absolute bottom-3 left-1/2 -translate-x-1/2 flex items-center gap-0.5 rounded-xl bg-white dark:bg-ink-850 px-1 py-1 shadow-md ring-1 ring-black/[0.06] dark:ring-white/[0.08] text-neutral-600 dark:text-white/70">
            <button onClick={() => setDevice("desktop")} className={btn(device === "desktop")} aria-pressed={device === "desktop"} title="Desktop" aria-label="Desktop size"><Monitor className="w-4 h-4" /></button>
            <button onClick={() => setDevice("phone")} className={btn(device === "phone")} aria-pressed={device === "phone"} title="Phone" aria-label="Phone size"><Smartphone className="w-4 h-4" /></button>
            {sep}
            <button onClick={() => zoomBy(-0.1)} className={btn()} title="Zoom out" aria-label="Zoom out" disabled={scale <= 0.2}><Minus className="w-3.5 h-3.5" /></button>
            <button onClick={() => setZoom(null)} className="w-12 h-8 rounded-md text-[12px] tabular-nums hover:bg-neutral-100 dark:hover:bg-white/[0.08]" title="Fit to the panel" aria-label={`Zoom ${Math.round(scale * 100)} percent. Fit to the panel`}>{Math.round(scale * 100)}%</button>
            <button onClick={() => zoomBy(0.1)} className={btn()} title="Zoom in" aria-label="Zoom in" disabled={scale >= 1.5}><Plus className="w-3.5 h-3.5" /></button>
          </div>
          {note && <p role="status" className="absolute bottom-16 left-1/2 -translate-x-1/2 z-10 px-3 py-1.5 rounded-lg bg-neutral-900 text-white text-[12px] shadow-lg">{note}</p>}
        </div>

        {side && (
          <aside aria-label="Properties" className="flex w-[236px] shrink-0 flex-col overflow-y-auto border-l border-neutral-200 dark:border-white/[0.08] bg-white dark:bg-ink-850 text-neutral-700 dark:text-white/75">
            <div className="flex items-center justify-between gap-2 border-b border-neutral-200 dark:border-white/[0.08] px-3 py-2 text-[12px]">
              <span className="font-semibold text-neutral-900 dark:text-white capitalize truncate">{info ? kind : "Properties"}</span>
              {history_}
            </div>
            {info ? (
              <>
                <p className="px-3 pt-2.5 text-[11.5px] tabular-nums text-neutral-400 dark:text-white/35">{info.w} × {info.h}{info.text ? ` · “${info.text.slice(0, 26)}${info.text.length > 26 ? "…" : ""}”` : ""}</p>
                {info.img ? (
                  <section className="px-3 py-3"><p className={heading}>Picture</p>{pictureControl}</section>
                ) : (
                  <section className="px-3 py-3">
                    <p className={heading}>Text</p>
                    <div className="flex flex-wrap items-center gap-1">{textControls}</div>
                  </section>
                )}
                <section className="border-t border-neutral-200 dark:border-white/[0.08] px-3 py-3">
                  <p className={heading}>Fill</p>
                  <div className="flex items-center gap-2 text-[12px] text-neutral-500 dark:text-white/50">{fillControl}<span className="tabular-nums">{info.bg || "None"}</span></div>
                </section>
                <section className="border-t border-neutral-200 dark:border-white/[0.08] px-3 py-3 space-y-2">
                  <p className={heading}>Layout</p>
                  {number("Padding", info.pad, 200, "padding")}
                  {number("Corner radius", info.radius, 200, "border-radius")}
                </section>
                <section className="flex items-center gap-1 border-t border-neutral-200 dark:border-white/[0.08] px-3 py-2">
                  {removeButton}
                  <button onClick={() => { tell({ cmd: "deselect" }); setInfo(null); }} className="px-2 h-8 rounded-md text-[12px] hover:bg-neutral-100 dark:hover:bg-white/[0.08]">Deselect</button>
                </section>
              </>
            ) : (
              <p className="px-3 py-6 text-center text-[12.5px] leading-relaxed text-neutral-400 dark:text-white/35">Nothing selected.<br />Click anything on the page to see and change its properties.</p>
            )}
            <p className="px-3 pb-2 text-[11.5px] text-neutral-400 dark:text-white/35" role="status">{info ? hint : ""}</p>
            {askBox}
          </aside>
        )}
      </div>
    </div>
  );
}
