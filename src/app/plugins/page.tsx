"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowLeft, Check, Plus } from "lucide-react";
import { TataILogo } from "@/components/Logo";
import { useAuth } from "@/context/AuthContext";

type Plugin = {
  id: "gmail" | "vercel" | "figma";
  name: string;
  summary: string;
  can: string[];
  available: boolean;
  connected: boolean;
  account: string;
};

/** Shown before the list has loaded, and to people who are not signed in. */
const CATALOG: Plugin[] = [
  { id: "gmail", name: "Gmail", summary: "Find and read your email", can: ["Search your inbox", "Read the messages you ask about"], available: false, connected: false, account: "" },
  { id: "vercel", name: "Vercel", summary: "Check your projects and deployments", can: ["List your projects", "See recent deployments and whether they succeeded", "Read a deployment's build log"], available: false, connected: false, account: "" },
  { id: "figma", name: "Figma", summary: "Read your design files and comments", can: ["Read the pages, frames and text of a file you link", "Read the comments on a file"], available: false, connected: false, account: "" },
];

const EXAMPLE: Record<Plugin["id"], string> = {
  gmail: "“Any unread email from my bank this week?”",
  vercel: "“Why did my last deployment fail?”",
  figma: "“Summarise the comments on this file” + its link",
};

const FAILED: Record<string, string> = {
  declined: "The connection was cancelled, so nothing was added.",
  expired: "That took too long or was opened in another browser. Start again from Add.",
  error: "The service did not complete the connection. Try again in a minute.",
};

function Mark({ id }: { id: Plugin["id"] }) {
  if (id === "gmail") {
    return (
      <svg viewBox="0 0 24 24" className="w-6 h-6" aria-hidden>
        <path fill="#4285F4" d="M2 6.5V18a1.5 1.5 0 0 0 1.5 1.5H6V10L2 6.5Z" />
        <path fill="#34A853" d="M18 19.5h2.5A1.5 1.5 0 0 0 22 18V6.5L18 10v9.5Z" />
        <path fill="#EA4335" d="M6 10V5.2l6 4.6 6-4.6V10l-6 4.6L6 10Z" />
        <path fill="#FBBC04" d="M18 5.2V10l4-3.5V6a2 2 0 0 0-3.2-1.6L18 5.2Z" />
        <path fill="#C5221F" d="M6 5.2V10L2 6.5V6a2 2 0 0 1 3.2-1.6L6 5.2Z" />
      </svg>
    );
  }
  if (id === "vercel") {
    return (
      <svg viewBox="0 0 24 24" className="w-5 h-5 text-neutral-900 dark:text-white" aria-hidden>
        <path fill="currentColor" d="M12 3.5 22 20.5H2L12 3.5Z" />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 24 24" className="w-6 h-6" aria-hidden>
      <path fill="#F24E1E" d="M8.5 2H12v6.67H8.5a3.33 3.33 0 1 1 0-6.67Z" />
      <path fill="#FF7262" d="M12 2h3.5a3.33 3.33 0 1 1 0 6.67H12V2Z" />
      <path fill="#A259FF" d="M8.5 8.67H12v6.66H8.5a3.33 3.33 0 1 1 0-6.66Z" />
      <path fill="#1ABCFE" d="M12 12a3.33 3.33 0 1 1 6.67 0A3.33 3.33 0 0 1 12 12Z" />
      <path fill="#0ACF83" d="M8.5 15.33H12v3.34a3.33 3.33 0 1 1-3.5-3.34Z" />
    </svg>
  );
}

export default function PluginsPage() {
  const router = useRouter();
  const { user, loading } = useAuth();
  const [plugins, setPlugins] = useState<Plugin[]>(CATALOG);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState<Plugin["id"] | null>(null);
  const [confirming, setConfirming] = useState<Plugin["id"] | null>(null);
  const [notice, setNotice] = useState<{ tone: "good" | "bad"; text: string } | null>(null);

  const load = useCallback(async () => {
    if (!user) return;
    try {
      const res = await fetch("/api/plugins", { headers: { Authorization: `Bearer ${await user.getIdToken()}` } });
      if (res.ok) setPlugins((await res.json()).plugins);
    } finally {
      setLoaded(true);
    }
  }, [user]);

  useEffect(() => {
    if (loading) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (!user) { setPlugins(CATALOG); setLoaded(true); return; }
    void load();
  }, [user, loading, load]);

  // Coming back from a service's permission screen.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const added = params.get("added");
    const failed = params.get("failed");
    if (!added && !failed) return;
    const name = CATALOG.find((p) => p.id === added)?.name;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setNotice(name ? { tone: "good", text: `${name} added. Ask about it in any chat.` } : { tone: "bad", text: FAILED[failed ?? ""] ?? FAILED.error });
    window.history.replaceState(null, "", "/plugins");
  }, []);

  async function add(id: Plugin["id"]) {
    if (!user || busy) return;
    setBusy(id);
    setNotice(null);
    try {
      const res = await fetch("/api/plugins", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${await user.getIdToken()}` },
        body: JSON.stringify({ id }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && typeof data.url === "string") { window.location.assign(data.url); return; }
      setNotice({ tone: "bad", text: res.status === 429 ? "Too many tries. Wait a little and try again." : "This plugin cannot be added right now." });
    } catch {
      setNotice({ tone: "bad", text: "No connection. Check your internet and try again." });
    }
    setBusy(null);
  }

  async function remove(id: Plugin["id"]) {
    if (!user || busy) return;
    setBusy(id);
    try {
      await fetch(`/api/plugins?id=${id}`, { method: "DELETE", headers: { Authorization: `Bearer ${await user.getIdToken()}` } });
      const name = plugins.find((p) => p.id === id)?.name ?? "Plugin";
      setNotice({ tone: "good", text: `${name} removed. tatAI can no longer read it.` });
      await load();
    } catch {
      setNotice({ tone: "bad", text: "No connection. Check your internet and try again." });
    }
    setConfirming(null);
    setBusy(null);
  }

  const signedOut = !loading && !user;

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

      <main className="max-w-4xl mx-auto px-4 sm:px-6 pt-10 sm:pt-14 pb-20">
        <h1 className="text-[34px] sm:text-[44px] font-semibold tracking-[-0.03em] leading-[1.05]">Plugins</h1>
        <p className="mt-2 text-neutral-500 dark:text-white/55 max-w-xl">
          Connect your accounts so tatAI can look things up for you while you chat. It can only read, and you can remove a plugin at any time.
        </p>

        {notice && (
          <p
            role="status"
            className={`mt-6 rounded-xl px-4 py-3 text-sm ${
              notice.tone === "good"
                ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                : "bg-red-500/10 text-red-700 dark:text-red-300"
            }`}
          >
            {notice.text}
          </p>
        )}

        {signedOut && (
          <div className="mt-6 flex flex-wrap items-center gap-3 rounded-xl border border-neutral-200 dark:border-white/[0.08] px-4 py-3">
            <p className="text-sm text-neutral-600 dark:text-white/65 flex-1 min-w-[200px]">Sign in to add plugins. They are kept with your account.</p>
            <button onClick={() => router.push("/")} className="px-4 h-9 rounded-full bg-neutral-900 text-white dark:bg-white dark:text-neutral-900 text-sm font-medium">
              Go to sign in
            </button>
          </div>
        )}

        <ul className="mt-8 divide-y divide-neutral-200/80 dark:divide-white/[0.07] border-y border-neutral-200/80 dark:border-white/[0.07]">
          {plugins.map((p) => (
            <li key={p.id} className="py-5 flex items-start gap-4">
              <div className="shrink-0 w-11 h-11 rounded-xl border border-neutral-200 dark:border-white/[0.1] bg-white dark:bg-white/[0.04] flex items-center justify-center">
                <Mark id={p.id} />
              </div>

              <div className="flex-1 min-w-0">
                <div className="flex flex-wrap items-baseline gap-x-2">
                  <h2 className="text-[17px] font-medium">{p.name}</h2>
                  {p.connected && p.account && <span className="text-sm text-neutral-500 dark:text-white/50 truncate">{p.account}</span>}
                </div>
                <p className="text-sm text-neutral-500 dark:text-white/55">{p.summary}</p>
                <ul className="mt-2.5 space-y-1 text-sm text-neutral-600 dark:text-white/65">
                  {p.can.map((line) => (
                    <li key={line} className="flex gap-2">
                      <Check className="w-4 h-4 mt-0.5 shrink-0 text-neutral-400 dark:text-white/35" />
                      {line}
                    </li>
                  ))}
                </ul>
                <p className="mt-2.5 text-sm text-neutral-400 dark:text-white/40">Try: {EXAMPLE[p.id]}</p>
              </div>

              <div className="shrink-0 pt-0.5 text-right">
                {p.connected ? (
                  confirming === p.id ? (
                    <div className="flex items-center gap-2">
                      <button onClick={() => setConfirming(null)} className="px-3 h-9 rounded-full text-sm text-neutral-600 dark:text-white/70 hover:bg-neutral-100 dark:hover:bg-white/[0.06]">
                        Keep
                      </button>
                      <button onClick={() => remove(p.id)} disabled={busy === p.id} className="px-3.5 h-9 rounded-full text-sm font-medium bg-red-600 text-white hover:bg-red-700 disabled:opacity-60">
                        {busy === p.id ? "Removing…" : "Remove"}
                      </button>
                    </div>
                  ) : (
                    <div className="flex flex-col items-end gap-1.5">
                      <span className="inline-flex items-center gap-1.5 text-sm font-medium text-emerald-700 dark:text-emerald-300">
                        <Check className="w-4 h-4" /> Added
                      </span>
                      <button onClick={() => setConfirming(p.id)} className="text-sm text-neutral-500 dark:text-white/50 underline underline-offset-4 hover:text-neutral-900 dark:hover:text-white">
                        Remove
                      </button>
                    </div>
                  )
                ) : !loaded ? (
                  <span className="inline-block w-20 h-9 rounded-full bg-neutral-100 dark:bg-white/[0.05] animate-pulse" />
                ) : signedOut || p.available ? (
                  <button
                    onClick={() => (signedOut ? router.push("/") : add(p.id))}
                    disabled={busy === p.id}
                    aria-label={`Add ${p.name}`}
                    className="inline-flex items-center gap-1.5 px-4 h-9 rounded-full border border-neutral-300 dark:border-white/20 text-sm font-medium hover:bg-neutral-100 dark:hover:bg-white/[0.06] disabled:opacity-60"
                  >
                    <Plus className="w-4 h-4" /> {busy === p.id ? "Opening…" : "Add"}
                  </button>
                ) : (
                  <span className="inline-block px-3 h-9 leading-9 rounded-full bg-neutral-100 dark:bg-white/[0.06] text-sm text-neutral-500 dark:text-white/50">Coming soon</span>
                )}
              </div>
            </li>
          ))}
        </ul>

        <p className="mt-6 text-sm text-neutral-400 dark:text-white/40 max-w-xl">
          tatAI reads from a plugin only when your question needs it. It cannot send email, deploy or change your designs.
        </p>
      </main>
    </div>
  );
}
