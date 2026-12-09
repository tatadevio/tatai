"use client";

import { useSyncExternalStore } from "react";
import { AlertCircle, Check, X } from "lucide-react";

/**
 * The one way the app tells you something happened: a small message at the
 * bottom of the screen that goes away by itself. Call toast() from anywhere.
 */
type Tone = "good" | "bad" | "plain";
type Item = { id: number; text: string; tone: Tone };

const NONE: Item[] = [];
let items: Item[] = NONE;
let nextId = 1;
const listeners = new Set<() => void>();
const publish = () => listeners.forEach((fn) => fn());
const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
};

function dismiss(id: number) {
  items = items.filter((t) => t.id !== id);
  publish();
}

export function toast(text: string, tone: Tone = "good") {
  const id = nextId++;
  // The same message twice in a row is shown once; at most three are on screen.
  items = [...items.filter((t) => t.text !== text), { id, text, tone }].slice(-3);
  publish();
  // Problems stay a little longer: they usually need reading twice.
  setTimeout(() => dismiss(id), tone === "bad" ? 7000 : 4500);
}

export function Toaster() {
  // Read from the shared list, so a message raised before this mounted is still shown.
  const shown = useSyncExternalStore(subscribe, () => items, () => NONE);

  return (
    <div
      aria-live="polite"
      className="pointer-events-none fixed inset-x-0 bottom-0 z-[10000] flex flex-col items-center gap-2 px-4 pb-[max(1.25rem,env(safe-area-inset-bottom))]"
    >
      {shown.map((t) => (
        <div
          key={t.id}
          role={t.tone === "bad" ? "alert" : "status"}
          className="toast-in pointer-events-auto flex max-w-[min(92vw,440px)] items-start gap-2.5 rounded-2xl bg-neutral-900 py-3 pl-3.5 pr-2.5 text-[14px] leading-snug text-white shadow-[0_8px_30px_rgba(0,0,0,0.28)] ring-1 ring-white/10 dark:bg-white dark:text-neutral-900 dark:ring-black/5"
        >
          {t.tone === "good" && <Check className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400 dark:text-emerald-600" aria-hidden />}
          {t.tone === "bad" && <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-400 dark:text-red-600" aria-hidden />}
          <span className="min-w-0 flex-1">{t.text}</span>
          <button
            onClick={() => dismiss(t.id)}
            aria-label="Dismiss"
            className="-my-0.5 shrink-0 rounded-full p-1 text-white/50 hover:text-white dark:text-neutral-900/45 dark:hover:text-neutral-900"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      ))}
    </div>
  );
}
