"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowLeft, Download, ExternalLink, FileText, Globe, ImageIcon, PenTool, Presentation, Smartphone, Trash2, X } from "lucide-react";
import { TataILogo } from "@/components/Logo";
import { useAuth } from "@/context/AuthContext";
import { DesignBoard, bundle, isDesign, zip, type ProjectFile } from "@/components/ProjectArtifact";
import { deleteCreation, listCreations, setLibraryAuth, type Creation } from "@/lib/library";

/** What you can start from here. Each opens a new chat with that request. */
const STARTERS = [
  { key: "website", label: "Website", hint: "Pages, styles and scripts as real files", icon: Globe, tint: "bg-brand-500/15 text-brand-600 dark:text-brand-300" },
  { key: "design", label: "App design", hint: "Screens of a flow, side by side", icon: Smartphone, tint: "bg-violet-500/15 text-violet-600 dark:text-violet-300" },
  { key: "logo", label: "Logo", hint: "A mark and lettering for your name", icon: PenTool, tint: "bg-rose-500/15 text-rose-600 dark:text-rose-300" },
  { key: "image", label: "Image", hint: "Illustrations, posters, banners", icon: ImageIcon, tint: "bg-amber-500/15 text-amber-600 dark:text-amber-300" },
  { key: "slides", label: "Presentation", hint: "Slides you can click through", icon: Presentation, tint: "bg-emerald-500/15 text-emerald-600 dark:text-emerald-300" },
  { key: "document", label: "Document", hint: "Reports, plans, letters", icon: FileText, tint: "bg-sky-500/15 text-sky-600 dark:text-sky-300" },
] as const;

const KIND_LABEL: Record<Creation["kind"], string> = { site: "Website", page: "Page", image: "Image" };

function when(ms: number) {
  const mins = Math.round((Date.now() - ms) / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins} min ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours} h ago`;
  return new Date(ms).toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

/** The runnable HTML of a website or page. */
function documentOf(item: Creation): string {
  if (item.kind === "page") return item.html ?? "";
  if (item.kind !== "site" || !item.files) return "";
  const files: ProjectFile[] = item.files.map((f) => ({ ...f, done: true }));
  const pages = files.filter((f) => /\.html?$/.test(f.path));
  const entry = pages.find((f) => /(^|\/)index\.html?$/.test(f.path))?.path ?? pages[0]?.path ?? "";
  return entry ? bundle(files, entry) : "";
}

function Thumbnail({ item }: { item: Creation }) {
  const doc = useMemo(() => documentOf(item), [item]);
  if (item.kind === "image") {
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={item.url} alt="" loading="lazy" className="absolute inset-0 w-full h-full object-cover" />;
  }
  // The page at a quarter of its size: a 1200px-wide view inside the card.
  return (
    <iframe
      srcDoc={doc}
      title=""
      tabIndex={-1}
      aria-hidden
      sandbox="allow-scripts"
      className="absolute top-0 left-0 w-[400%] h-[400%] origin-top-left scale-[0.25] border-0 bg-white pointer-events-none"
    />
  );
}

export default function LibraryPage() {
  const router = useRouter();
  const { user, loading } = useAuth();
  const [items, setItems] = useState<Creation[] | null>(null);
  const [filter, setFilter] = useState<"all" | "site" | "image">("all");
  const [open, setOpen] = useState<Creation | null>(null);
  const token = useRef<string | null>(null);

  useEffect(() => {
    if (loading) return;
    let stale = false;
    (async () => {
      token.current = user ? await user.getIdToken().catch(() => null) : null;
      setLibraryAuth(() => token.current);
      const list = await listCreations();
      if (!stale) setItems(list.sort((a, b) => b.createdAt - a.createdAt));
    })();
    return () => { stale = true; };
  }, [user, loading]);

  // Close the viewer with Escape.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(null); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  const shown = (items ?? []).filter((c) => filter === "all" || (filter === "site" ? c.kind !== "image" : c.kind === "image"));

  async function remove(item: Creation) {
    if (!window.confirm(`Delete “${item.title}” from your library? This cannot be undone.`)) return;
    setItems((list) => (list ?? []).filter((c) => c.id !== item.id));
    setOpen(null);
    await deleteCreation(item.id);
  }

  function download(item: Creation) {
    const name = item.title.replace(/[^\w-]+/g, "-").replace(/^-|-$/g, "").toLowerCase() || "tatai";
    let blob: Blob | null = null;
    let file = name;
    if (item.kind === "site" && item.files) { blob = zip(item.files); file += ".zip"; }
    else if (item.kind === "page") { blob = new Blob([item.html ?? ""], { type: "text/html" }); file += ".html"; }
    if (!blob) { if (item.url) window.open(item.url, "_blank", "noopener"); return; }
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = file; a.click();
    URL.revokeObjectURL(url);
  }

  function openTab(item: Creation) {
    if (item.kind === "image") { if (item.url) window.open(item.url, "_blank", "noopener"); return; }
    const escaped = documentOf(item).replace(/&/g, "&amp;").replace(/"/g, "&quot;");
    const shell = `<!doctype html><meta charset="utf-8"><title>${item.title.replace(/</g, "")}</title><style>html,body,iframe{margin:0;border:0;width:100%;height:100%}</style><iframe sandbox="allow-scripts allow-forms allow-modals" srcdoc="${escaped}"></iframe>`;
    window.open(URL.createObjectURL(new Blob([shell], { type: "text/html" })), "_blank", "noopener");
  }

  const tabClass = (active: boolean) =>
    `px-3.5 py-1.5 rounded-full text-sm font-medium transition-colors ${
      active ? "bg-neutral-900 text-white dark:bg-white dark:text-neutral-900" : "text-neutral-500 dark:text-white/50 hover:text-neutral-900 dark:hover:text-white"
    }`;

  return (
    <div className="min-h-screen bg-white dark:bg-ink-950 text-neutral-900 dark:text-white">
      <header className="flex items-center px-4 sm:px-6 h-14 border-b border-neutral-200/70 dark:border-white/[0.06]">
        <button onClick={() => router.push("/")} className="flex items-center gap-2 text-sm text-neutral-500 dark:text-white/50 hover:text-neutral-900 dark:hover:text-white w-24">
          <ArrowLeft className="w-4 h-4" /> Chat
        </button>
        <div className="flex items-center gap-2 mx-auto">
          <TataILogo className="w-6 h-6" />
          <span className="font-semibold tracking-tight">tatAI</span>
        </div>
        <div className="w-24" />
      </header>

      <main className="max-w-6xl mx-auto px-4 sm:px-6 pt-10 sm:pt-14 pb-20">
        <h1 className="text-[34px] sm:text-[44px] font-semibold tracking-[-0.03em] leading-[1.05]">Library</h1>
        <p className="mt-2 text-neutral-500 dark:text-white/55 max-w-xl">
          Everything you make in chat is kept here: websites, pages and images. Open one to view it, download it or delete it.
        </p>

        <section className="mt-9" aria-labelledby="start-title">
          <h2 id="start-title" className="text-sm font-medium text-neutral-500 dark:text-white/45 mb-3">Start something new</h2>
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
            {STARTERS.map(({ key, label, hint, icon: Icon, tint }) => (
              <button
                key={key}
                onClick={() => router.push(`/?start=${key}`)}
                className="group text-left rounded-2xl border border-neutral-200 dark:border-white/[0.08] p-4 hover:border-neutral-300 dark:hover:border-white/20 hover:bg-neutral-50 dark:hover:bg-white/[0.03] transition-colors"
              >
                <span className={`inline-flex w-10 h-10 rounded-xl items-center justify-center ${tint}`}><Icon className="w-5 h-5" /></span>
                <span className="block mt-3 text-[15px] font-semibold">{label}</span>
                <span className="block mt-0.5 text-[12.5px] leading-snug text-neutral-500 dark:text-white/45">{hint}</span>
              </button>
            ))}
          </div>
        </section>

        <section className="mt-12" aria-labelledby="items-title">
          <div className="flex flex-wrap items-center gap-3 mb-5">
            <h2 id="items-title" className="text-xl font-semibold tracking-tight mr-2">Your creations</h2>
            <div className="inline-flex gap-1" role="tablist" aria-label="Filter">
              <button role="tab" aria-selected={filter === "all"} onClick={() => setFilter("all")} className={tabClass(filter === "all")}>All</button>
              <button role="tab" aria-selected={filter === "site"} onClick={() => setFilter("site")} className={tabClass(filter === "site")}>Websites</button>
              <button role="tab" aria-selected={filter === "image"} onClick={() => setFilter("image")} className={tabClass(filter === "image")}>Images</button>
            </div>
          </div>

          {items === null ? (
            <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-5" aria-busy="true">
              {[0, 1, 2].map((i) => <div key={i} className="aspect-[16/11] rounded-2xl bg-neutral-100 dark:bg-white/[0.04] animate-pulse" />)}
            </div>
          ) : shown.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-neutral-300 dark:border-white/[0.12] px-6 py-14 text-center">
              <p className="text-[17px] font-semibold">{items.length === 0 ? "Nothing here yet" : "Nothing of this kind yet"}</p>
              <p className="mt-1.5 text-neutral-500 dark:text-white/50 max-w-md mx-auto">
                Ask for a website, a logo or an image in chat, or pick one of the starters above. It appears here as soon as it is finished.
              </p>
              {!user && !loading && (
                <p className="mt-3 text-[13px] text-neutral-400 dark:text-white/35">You are not signed in, so your library is kept in this browser only.</p>
              )}
            </div>
          ) : (
            <ul className="grid sm:grid-cols-2 lg:grid-cols-3 gap-5">
              {shown.map((item) => (
                <li key={item.id}>
                  <button onClick={() => setOpen(item)} className="group block w-full text-left">
                    <span className="relative block aspect-[16/11] rounded-2xl overflow-hidden border border-neutral-200 dark:border-white/[0.08] bg-neutral-100 dark:bg-white/[0.04] group-hover:border-neutral-300 dark:group-hover:border-white/25 transition-colors">
                      <Thumbnail item={item} />
                    </span>
                    <span className="block mt-2.5 text-[15px] font-semibold truncate">{item.title}</span>
                    <span className="block text-[13px] text-neutral-500 dark:text-white/45">
                      {KIND_LABEL[item.kind]}{item.kind === "site" && item.files ? `, ${item.files.length} files` : ""} · {when(item.createdAt)}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      </main>

      {open && (
        <div className="fixed inset-0 z-50 flex flex-col bg-white dark:bg-ink-900" role="dialog" aria-modal="true" aria-label={open.title}>
          <div className="flex items-center gap-2 min-w-0 px-3 sm:px-4 py-2.5 border-b border-neutral-200 dark:border-white/[0.08]">
            <span className="text-sm font-semibold truncate min-w-0">{open.title}</span>
            <span className="hidden sm:inline text-xs text-neutral-400 dark:text-white/40 shrink-0">{KIND_LABEL[open.kind]} · {when(open.createdAt)}</span>
            <div className="ml-auto flex items-center gap-1 shrink-0 text-[13px]">
              <button onClick={() => openTab(open)} aria-label="Open in a new tab" className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg hover:bg-neutral-100 dark:hover:bg-white/[0.08]"><ExternalLink className="w-4 h-4" /> <span className="hidden sm:inline">Open in tab</span></button>
              <button onClick={() => download(open)} aria-label="Download" className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg hover:bg-neutral-100 dark:hover:bg-white/[0.08]"><Download className="w-4 h-4" /> <span className="hidden sm:inline">{open.kind === "site" ? "Download ZIP" : "Download"}</span></button>
              <button onClick={() => void remove(open)} aria-label="Delete" className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-red-600 dark:text-red-300 hover:bg-red-50 dark:hover:bg-red-500/10"><Trash2 className="w-4 h-4" /> <span className="hidden sm:inline">Delete</span></button>
              <button onClick={() => setOpen(null)} className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg hover:bg-neutral-100 dark:hover:bg-white/[0.08]" aria-label="Close"><X className="w-4 h-4" /></button>
            </div>
          </div>
          {open.kind === "image" ? (
            <div className="flex-1 min-h-0 flex items-center justify-center p-6 bg-neutral-100 dark:bg-black/40">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={open.url} alt={open.prompt ?? open.title} className="max-w-full max-h-full rounded-xl shadow-2xl" />
            </div>
          ) : open.kind === "site" && open.files && isDesign(open.files.map((f) => ({ ...f, done: true }))) ? (
            <DesignBoard id={open.id} files={open.files.map((f) => ({ ...f, done: true }))} tall />
          ) : (
            <iframe srcDoc={documentOf(open)} title={open.title} sandbox="allow-scripts allow-forms allow-modals" className="flex-1 w-full border-0 bg-white" />
          )}
        </div>
      )}
    </div>
  );
}
