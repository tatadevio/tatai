"use client";

import { useState } from "react";
import { Check, FileUp, Loader2 } from "lucide-react";
import { getFirebaseAuth } from "@/lib/firebase";

/** The signed-in person's token, if there is one (sharing also works signed out). */
export async function signedInHeader(): Promise<Record<string, string>> {
  try {
    const auth = getFirebaseAuth();
    await auth.authStateReady();
    const token = await auth.currentUser?.getIdToken();
    return token ? { Authorization: `Bearer ${token}` } : {};
  } catch {
    return {};
  }
}

/**
 * Turns one piece of text (a reply, or a long message the person wrote) into a
 * page with its own link: a clean document for someone else to read, without
 * the rest of the chat. The link is copied; where the device has a share
 * sheet, that opens instead.
 */
export function SharePageButton({ text, className, label }: { text: string; className?: string; label?: boolean }) {
  const [state, setState] = useState<"idle" | "working" | "copied" | "failed">("idle");

  async function share() {
    if (state === "working") return;
    setState("working");
    try {
      const res = await fetch("/api/share", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(await signedInHeader()) },
        body: JSON.stringify({ document: text }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.url) throw new Error("no link");
      const url = `${window.location.origin}${data.url}`;
      // Copy first, so the link is in hand whatever the share sheet does.
      await navigator.clipboard.writeText(url).catch(() => {});
      if (navigator.share && /Mobi|Android|iPhone|iPad/i.test(navigator.userAgent)) {
        navigator.share({ title: data.title ?? "Shared page", url }).catch(() => {});
      }
      setState("copied");
    } catch {
      setState("failed");
    }
    setTimeout(() => setState("idle"), 2600);
  }

  const hint = state === "copied" ? "Link copied" : state === "failed" ? "Could not create the link" : "Share as a page";
  return (
    <button onClick={share} title={hint} aria-label={hint} disabled={state === "working"} className={className}>
      {state === "copied" ? (
        <Check className="w-3.5 h-3.5 text-green-500" />
      ) : state === "working" ? (
        <Loader2 className="w-3.5 h-3.5 animate-spin" />
      ) : (
        <FileUp className="w-3.5 h-3.5" />
      )}
      {(label || state === "copied" || state === "failed") && <span className="text-[12px]">{hint}</span>}
    </button>
  );
}
