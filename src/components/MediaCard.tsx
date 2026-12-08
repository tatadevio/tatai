"use client";

import { useEffect, useState } from "react";
import { creationId, saveCreation } from "@/lib/library";
import { Download, ImageIcon, Loader2, LogIn, RotateCcw } from "lucide-react";

/**
 * Images and videos the assistant creates.
 *
 * The assistant writes a fenced block tagged `image` or `video` holding JSON
 * ({"prompt": "...", "size": "1280x1280"}). The chat renders the block with
 * these cards, which ask the server to generate the media and then show it.
 *
 * The chat re-creates these components whenever the page re-renders, so the
 * work in progress and the results live outside them, keyed by the request.
 */

type ImageState = { status: "working" | "done" | "error"; url?: string; error?: string };

const images = new Map<string, ImageState>();
/** Image files that have finished downloading. */
const loaded = new Set<string>();
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());

/** The page sets this so requests carry the signed-in user's token. */
let getToken: () => string | null | undefined = () => null;
export function setMediaAuth(fn: () => string | null | undefined) {
  getToken = fn;
}
/** The page sets this so a card can open the sign-in dialog. */
let openSignIn: (() => void) | null = null;
export function setMediaSignIn(fn: () => void) {
  openSignIn = fn;
}
const needsSignIn = (code: unknown) => code === "login_required" || code === "unauthorized";
const authHeaders = (): Record<string, string> => {
  const token = getToken();
  return token ? { Authorization: `Bearer ${token}` } : {};
};

function useStore() {
  const [, bump] = useState(0);
  useEffect(() => {
    const l = () => bump((n) => n + 1);
    listeners.add(l);
    return () => { listeners.delete(l); };
  }, []);
}

function parse(raw: string): { prompt: string; size?: string; duration?: number } | null {
  try {
    const d = JSON.parse(raw);
    if (d && typeof d.prompt === "string" && d.prompt.trim().length >= 3) {
      return { prompt: d.prompt.trim(), size: typeof d.size === "string" ? d.size : undefined, duration: d.duration === 10 ? 10 : 5 };
    }
  } catch { /* still streaming */ }
  return null;
}

function explain(code: string | undefined, kind: "image" | "video", limit?: number) {
  switch (code) {
    case "login_required":
    case "unauthorized":
      return kind === "video" ? "Sign in to create videos." : "Sign in to create more images.";
    case "limit_reached":
      return `You have used today's ${kind}s${limit ? ` (${limit} a day on your plan)` : ""}. Upgrade to Pro for more, or try again tomorrow.`;
    case "not_configured":
    case "unavailable":
      return "Video creation is not available right now. Nothing was counted against your daily videos.";
    default:
      return kind === "video" ? "The video could not be created. Try again in a moment." : "The image could not be created. Try again in a moment.";
  }
}

// ── Image ───────────────────────────────────────────────────────────────────

async function createImage(raw: string, req: { prompt: string; size?: string }) {
  images.set(raw, { status: "working" });
  notify();
  try {
    const res = await fetch("/api/media/image", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...authHeaders() },
      body: JSON.stringify({ prompt: req.prompt, size: req.size }),
    });
    const data = await res.json().catch(() => ({}));
    images.set(raw, res.ok && data.url ? { status: "done", url: data.url } : { status: "error", error: explain(data.error, "image", data.limit) });
    // Stored images (not one-off data: links) go to the library.
    if (res.ok && typeof data.url === "string" && !data.url.startsWith("data:")) {
      void saveCreation({ id: creationId("image", data.url), kind: "image", title: req.prompt.slice(0, 80), url: data.url, prompt: req.prompt });
    }
  } catch {
    images.set(raw, { status: "error", error: explain(undefined, "image") });
  }
  notify();
}

export function ImageCard({ raw }: { raw: string }) {
  useStore();
  const req = parse(raw);
  const state = images.get(raw);

  // Start once per distinct request; the server also remembers finished images.
  useEffect(() => {
    if (req && !images.has(raw)) void createImage(raw, req);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [raw, !!req]);

  const frame = "my-3 rounded-2xl border border-neutral-200 dark:border-white/[0.09] overflow-hidden whitespace-normal text-left max-w-[520px]";

  if (!req || !state || state.status === "working") {
    return (
      <div className={`${frame} bg-neutral-50 dark:bg-white/[0.03]`} style={PLAIN_TEXT} role="status">
        <div className="aspect-square max-h-[320px] w-full flex flex-col items-center justify-center gap-3 text-neutral-400 dark:text-white/40">
          <ImageIcon className="w-7 h-7" />
          <span className="flex items-center gap-2 text-[13px]"><Loader2 className="w-3.5 h-3.5 animate-spin" /> Creating your image…</span>
        </div>
      </div>
    );
  }
  if (state.status === "error") {
    return (
      <div className={`${frame} bg-neutral-50 dark:bg-white/[0.03] px-4 py-3.5`} style={PLAIN_TEXT} role="alert">
        <p className="text-[13.5px] text-neutral-700 dark:text-white/75">{state.error}</p>
        <button onClick={() => void createImage(raw, req)} className="mt-2 inline-flex items-center gap-1.5 text-[13px] text-brand-600 dark:text-brand-400 hover:underline">
          <RotateCcw className="w-3.5 h-3.5" /> Try again
        </button>
      </div>
    );
  }
  // Reserve the picture's shape while the file downloads, so the card is never an empty strip.
  const [w, h] = (req.size ?? "1280x1280").split("x").map(Number);
  const shown = loaded.has(state.url ?? "");
  return (
    <figure className={frame} style={PLAIN_TEXT}>
      <div className="relative bg-neutral-100 dark:bg-white/[0.04]" style={{ aspectRatio: `${w || 1} / ${h || 1}` }}>
        {!shown && (
          <span className="absolute inset-0 flex items-center justify-center gap-2 text-[13px] text-neutral-400 dark:text-white/40" role="status">
            <Loader2 className="w-3.5 h-3.5 animate-spin" /> Loading the image…
          </span>
        )}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={state.url}
          alt={req.prompt.slice(0, 140)}
          onLoad={() => { loaded.add(state.url ?? ""); notify(); }}
          onError={() => { images.set(raw, { status: "error", error: explain(undefined, "image") }); notify(); }}
          className={`absolute inset-0 w-full h-full object-contain transition-opacity duration-300 ${shown ? "opacity-100" : "opacity-0"}`}
        />
      </div>
      <figcaption className="flex items-center justify-end px-3 py-2 border-t border-neutral-200 dark:border-white/[0.07]">
        <a href={state.url} target="_blank" rel="noopener noreferrer" download className="inline-flex items-center gap-1.5 text-[12.5px] text-brand-600 dark:text-brand-400 hover:underline">
          <Download className="w-3.5 h-3.5" /> Open full size
        </a>
      </figcaption>
    </figure>
  );
}

// ── Video ───────────────────────────────────────────────────────────────────

/** Video creation is switched off for now. Older chats may still hold a video request: say so plainly. */
export function VideoCard({ raw }: { raw: string }) {
  void raw;
  return (
    <div className="my-4 max-w-[520px] rounded-xl border border-neutral-200 dark:border-white/[0.08] bg-neutral-50 dark:bg-ink-850 px-4 py-3.5 text-[13px] text-neutral-500 dark:text-white/50 whitespace-normal" style={PLAIN_TEXT} role="status">
      Video creation is not available yet. It is coming soon.
    </div>
  );
}

const PLAIN_TEXT = { fontFamily: "var(--font-plex), var(--font-plex-arabic), ui-sans-serif, system-ui, sans-serif" } as const;
