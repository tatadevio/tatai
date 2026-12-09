"use client";

import { isValidElement, useEffect, useMemo, useState, type ReactNode } from "react";
import Link from "next/link";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { TataILogo } from "@/components/Logo";
import { Check, Copy, Eye, Link2, Printer } from "lucide-react";
import { signedInHeader } from "@/components/SharePageButton";

/**
 * A shared document: one reply or message from a chat, laid out as a page for
 * someone else to read. Title, date, a row of section links, then the text.
 */

const slug = (text: string) =>
  "s-" + text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "").slice(0, 60);

/** The plain text inside rendered markdown children (headings may hold bold or code). */
function textOf(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  if (isValidElement<{ children?: ReactNode }>(node)) return textOf(node.props.children);
  return "";
}
const plain = (markdown: string) => markdown.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1").replace(/[*_`~]/g, "").trim();

/** Split the text into its title (a leading "# Heading") and body, and list the section headings. */
function outline(content: string, fallbackTitle: string) {
  const lines = content.split("\n");
  const first = lines.findIndex((l) => l.trim());
  let title = fallbackTitle;
  let body = content;
  if (first >= 0 && /^#\s+/.test(lines[first])) {
    title = plain(lines[first].replace(/^#\s+/, ""));
    body = lines.slice(first + 1).join("\n");
  }
  const sections: { level: number; text: string }[] = [];
  let fenced = false;
  for (const line of body.split("\n")) {
    if (/^\s*```/.test(line)) fenced = !fenced;
    const m = !fenced && line.match(/^(#{2,3})\s+(.+?)\s*#*$/);
    if (m) sections.push({ level: m[1].length, text: plain(m[2]) });
  }
  const top = sections.some((s) => s.level === 2) ? 2 : 3;
  return { title, body, sections: sections.filter((s) => s.level === top).slice(0, 12) };
}

type Audience = { views: number; live: number; owner?: boolean; who?: string[]; guests?: number };

/** Tells the server this tab is open, every 15 seconds while it is visible, and returns the counts. */
function useAudience(id: string): Audience | null {
  const [audience, setAudience] = useState<Audience | null>(null);
  useEffect(() => {
    let viewer = sessionStorage.getItem("tatai_viewer") ?? "";
    if (!viewer) {
      viewer = Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, "0")).join("");
      sessionStorage.setItem("tatai_viewer", viewer);
    }
    let stopped = false;
    const beat = async () => {
      if (document.visibilityState !== "visible") return;
      try {
        const res = await fetch("/api/share/view", {
          method: "POST",
          headers: { "Content-Type": "application/json", ...(await signedInHeader()) },
          body: JSON.stringify({ id, viewer }),
        });
        if (res.ok && !stopped) setAudience(await res.json());
      } catch { /* the counts simply stay as they were */ }
    };
    void beat();
    const timer = setInterval(beat, 15_000);
    document.addEventListener("visibilitychange", beat);
    return () => { stopped = true; clearInterval(timer); document.removeEventListener("visibilitychange", beat); };
  }, [id]);
  return audience;
}

export function DocView({ id, content, title, createdAt }: { id: string; content: string; title: string; createdAt?: number }) {
  const audience = useAudience(id);
  const doc = useMemo(() => outline(content, title), [content, title]);
  const [copied, setCopied] = useState<"link" | "text" | null>(null);
  const copy = (what: "link" | "text") => {
    void navigator.clipboard.writeText(what === "link" ? window.location.href : content);
    setCopied(what);
    setTimeout(() => setCopied(null), 2000);
  };
  const date = createdAt ? new Date(createdAt).toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" }) : "";

  const components = useMemo<Components>(() => {
    const heading = (Tag: "h2" | "h3", cls: string) =>
      function Heading({ children }: { children?: ReactNode }) {
        return <Tag id={slug(textOf(children))} className={`${cls} scroll-mt-20`}>{children}</Tag>;
      };
    return {
      h1: ({ children }) => <h2 className="mt-10 mb-3 text-[24px] font-bold tracking-tight">{children}</h2>,
      h2: heading("h2", "mt-11 mb-3 text-[22px] font-bold tracking-tight"),
      h3: heading("h3", "mt-8 mb-2 text-[18px] font-semibold tracking-tight"),
      h4: ({ children }) => <h4 className="mt-6 mb-2 text-[16px] font-semibold">{children}</h4>,
      p: ({ children }) => <p className="my-4 leading-[1.75]">{children}</p>,
      ul: ({ children }) => <ul className="my-4 list-disc ps-6 space-y-2">{children}</ul>,
      ol: ({ children }) => <ol className="my-4 list-decimal ps-6 space-y-2">{children}</ol>,
      li: ({ children }) => <li className="leading-[1.7] ps-1">{children}</li>,
      strong: ({ children }) => <strong className="font-semibold text-neutral-950 dark:text-white">{children}</strong>,
      a: ({ href, children }) => <a href={href} target="_blank" rel="noopener noreferrer nofollow" className="text-brand-600 dark:text-brand-400 underline underline-offset-2">{children}</a>,
      hr: () => <hr className="my-8 border-neutral-200 dark:border-white/10" />,
      blockquote: ({ children }) => <blockquote className="my-5 border-s-[3px] border-brand-400 ps-4 text-neutral-600 dark:text-white/60">{children}</blockquote>,
      pre: ({ children }) => <pre className="my-5 overflow-x-auto rounded-xl bg-neutral-100 dark:bg-white/[0.06] px-4 py-3.5 text-[13px] leading-relaxed [&>code]:bg-transparent [&>code]:p-0 [&>code]:border-0">{children}</pre>,
      code: ({ children }) => <code className="rounded-md bg-neutral-100 dark:bg-white/[0.08] px-1.5 py-0.5 font-mono text-[0.86em]">{children}</code>,
      table: ({ children }) => <div className="my-5 overflow-x-auto rounded-xl border border-neutral-200 dark:border-white/10"><table className="w-full border-collapse text-[14.5px]">{children}</table></div>,
      th: ({ children }) => <th className="border-b border-neutral-200 dark:border-white/10 bg-neutral-50 dark:bg-white/[0.04] px-4 py-2.5 text-start font-semibold">{children}</th>,
      td: ({ children }) => <td className="border-b border-neutral-100 dark:border-white/[0.06] px-4 py-2.5 align-top">{children}</td>,
    };
  }, []);

  const action = "inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[13px] text-neutral-600 dark:text-white/65 hover:bg-neutral-100 dark:hover:bg-white/[0.08] transition-colors";

  return (
    <div className="min-h-screen bg-[#fbfbfa] dark:bg-ink-900 text-neutral-800 dark:text-neutral-200">
      <header className="sticky top-0 z-10 flex items-center gap-3 border-b border-neutral-200 dark:border-white/[0.08] bg-[#fbfbfa]/90 dark:bg-ink-900/90 px-4 py-2.5 backdrop-blur print:hidden">
        <Link href="/" className="shrink-0" aria-label="tatAI home"><TataILogo className="w-7 h-7" /></Link>
        <p className="min-w-0 truncate text-[14px] font-medium text-neutral-900 dark:text-white">{doc.title}</p>
        <p className="hidden shrink-0 text-[12.5px] text-neutral-400 dark:text-white/35 sm:block">Shared page. Written with AI: check important details.</p>
        <div className="ms-auto flex shrink-0 items-center gap-0.5">
          <button onClick={() => copy("text")} className={action}>{copied === "text" ? <Check className="w-4 h-4 text-green-500" /> : <Copy className="w-4 h-4" />}<span className="hidden sm:inline">{copied === "text" ? "Copied" : "Copy text"}</span></button>
          <button onClick={() => window.print()} className={action}><Printer className="w-4 h-4" /><span className="hidden sm:inline">Print or PDF</span></button>
          <button onClick={() => copy("link")} className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[13px] font-medium bg-neutral-900 text-white hover:bg-neutral-700 dark:bg-white dark:text-neutral-900 dark:hover:bg-white/85 transition-colors">{copied === "link" ? <Check className="w-4 h-4" /> : <Link2 className="w-4 h-4" />}{copied === "link" ? "Link copied" : "Copy link"}</button>
        </div>
      </header>

      <article dir="auto" className="mx-auto w-full max-w-[820px] px-5 pb-24 pt-10 text-[16.5px] sm:px-8 sm:pt-14">
        <h1 className="text-[30px] font-bold leading-[1.15] tracking-tight text-neutral-950 dark:text-white sm:text-[36px]">{doc.title}</h1>
        <p className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-[14.5px] text-neutral-500 dark:text-white/45 print:hidden">
          {date && <span>{date}</span>}
          {audience && (
            <>
              <span className="inline-flex items-center gap-1.5"><Eye className="w-4 h-4" /> {audience.views} {audience.views === 1 ? "view" : "views"}</span>
              <span className="inline-flex items-center gap-1.5" role="status">
                <span className="relative flex h-2 w-2"><span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-60 motion-reduce:hidden" /><span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-500" /></span>
                {audience.live} viewing now
              </span>
            </>
          )}
        </p>
        {/* Only the person who shared the page sees who else has it open. */}
        {audience?.owner && (
          <p className="mt-2 rounded-xl bg-brand-500/10 px-3.5 py-2.5 text-[14px] text-brand-800 dark:text-brand-200 print:hidden">
            {(audience.who?.length ?? 0) + (audience.guests ?? 0) === 0
              ? "You shared this page. Nobody else has it open right now."
              : `Reading now besides you: ${[...(audience.who ?? []), ...(audience.guests ? [`${audience.guests} ${audience.guests === 1 ? "guest" : "guests"} (not signed in)`] : [])].join(", ")}.`}
            <span className="block text-[12.5px] opacity-70">Only you see this line.</span>
          </p>
        )}
        {doc.sections.length >= 2 && (
          <nav aria-label="Sections" className="mt-5 flex flex-wrap gap-2 print:hidden">
            {doc.sections.map((s) => (
              <a key={s.text} href={`#${slug(s.text)}`} className="rounded-full bg-brand-500/10 px-3.5 py-1.5 text-[14px] font-medium text-brand-700 dark:text-brand-300 hover:bg-brand-500/20 transition-colors">
                {s.text}
              </a>
            ))}
          </nav>
        )}
        <div className="mt-6">
          <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>{doc.body}</ReactMarkdown>
        </div>
      </article>

      <footer className="border-t border-neutral-200 dark:border-white/[0.08] py-6 text-center text-[13px] text-neutral-500 dark:text-white/40 print:hidden">
        Made with <Link href="/" className="font-medium text-brand-600 dark:text-brand-400 hover:underline">tatAI</Link>. Free to try.
      </footer>
    </div>
  );
}
