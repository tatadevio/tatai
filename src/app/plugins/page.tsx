"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowLeft, Check, Plug, Plus, X } from "lucide-react";
import { TataILogo } from "@/components/Logo";
import { useAuth } from "@/context/AuthContext";
import { toast } from "@/components/Toast";

type Plugin = {
  id: "gmail" | "vercel" | "figma";
  name: string;
  summary: string;
  can: string[];
  available: boolean;
  connected: boolean;
  account: string;
};

/** A connector the person added themselves: their own remote MCP server. */
type Custom = { id: string; name: string; host: string; hasToken: boolean; tools: { name: string; description: string }[] };

const ADD_FAILED: Record<string, string> = {
  bad_url: "Enter a full https address of a public server, for example https://mcp.example.com/mcp.",
  limit: "You can have up to 5 connectors. Remove one to add another.",
  duplicate: "This server is already added.",
  unreachable: "The server did not answer. Check the address and that it is online.",
  sign_in: "The server asks for sign-in. Add an access token for it below and try again.",
  not_mcp: "There is no MCP server at this address. Check the address, including the path (often /mcp).",
  no_tools: "The server answered but offers no tools, so there is nothing to add.",
  not_available: "Connectors cannot be added right now. Try again later.",
  rate_limited: "Too many tries. Wait a little and try again.",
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
  const { user, loading, setShowLogin } = useAuth();
  const [plugins, setPlugins] = useState<Plugin[]>(CATALOG);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState<Plugin["id"] | null>(null);
  const [confirming, setConfirming] = useState<Plugin["id"] | null>(null);
  const [custom, setCustom] = useState<Custom[]>([]);
  const [adding, setAdding] = useState(false);
  const [url, setUrl] = useState("");
  const [token, setToken] = useState("");
  const [withToken, setWithToken] = useState(false);
  const [addError, setAddError] = useState("");
  const [saving, setSaving] = useState(false);
  const [removing, setRemoving] = useState<string | null>(null);
  const [openTools, setOpenTools] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!user) return;
    try {
      const res = await fetch("/api/plugins", { headers: { Authorization: `Bearer ${await user.getIdToken()}` } });
      if (res.ok) {
        const data = await res.json();
        setPlugins(data.plugins);
        setCustom(Array.isArray(data.custom) ? data.custom : []);
      }
    } finally {
      setLoaded(true);
    }
  }, [user]);

  useEffect(() => {
    if (loading) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (!user) { setPlugins(CATALOG); setCustom([]); setLoaded(true); return; }
    void load();
  }, [user, loading, load]);

  // Coming back from a service's permission screen.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const added = params.get("added");
    const failed = params.get("failed");
    if (!added && !failed) return;
    const name = CATALOG.find((p) => p.id === added)?.name;
    if (name) toast(`${name} added. Ask about it in any chat.`);
    else toast(FAILED[failed ?? ""] ?? FAILED.error, "bad");
    window.history.replaceState(null, "", "/plugins");
  }, []);

  async function add(id: Plugin["id"]) {
    if (!user || busy) return;
    setBusy(id);
    try {
      const res = await fetch("/api/plugins", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${await user.getIdToken()}` },
        body: JSON.stringify({ id }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && typeof data.url === "string") { window.location.assign(data.url); return; }
      toast(res.status === 429 ? "Too many tries. Wait a little and try again." : "This plugin cannot be added right now.", "bad");
    } catch {
      toast("No connection. Check your internet and try again.", "bad");
    }
    setBusy(null);
  }

  async function remove(id: Plugin["id"]) {
    if (!user || busy) return;
    setBusy(id);
    try {
      await fetch(`/api/plugins?id=${id}`, { method: "DELETE", headers: { Authorization: `Bearer ${await user.getIdToken()}` } });
      const name = plugins.find((p) => p.id === id)?.name ?? "Plugin";
      toast(`${name} removed. tatAI can no longer read it.`);
      await load();
    } catch {
      toast("No connection. Check your internet and try again.", "bad");
    }
    setConfirming(null);
    setBusy(null);
  }

  const signedOut = !loading && !user;

  function closeAdd() {
    if (saving) return;
    setAdding(false); setUrl(""); setToken(""); setWithToken(false); setAddError("");
  }

  useEffect(() => {
    if (!adding) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") closeAdd(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [adding, saving]);

  async function addCustom(e: React.FormEvent) {
    e.preventDefault();
    if (!user || saving || !url.trim()) return;
    setSaving(true);
    setAddError("");
    try {
      const res = await fetch("/api/plugins", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${await user.getIdToken()}` },
        body: JSON.stringify({ url: url.trim(), token: withToken ? token.trim() : "" }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.ok) {
        const n = data.connector.tools.length;
        toast(`${data.connector.name} added with ${n} tool${n === 1 ? "" : "s"}. Ask about it in any chat.`);
        setSaving(false);
        closeAddNow();
        await load();
        return;
      }
      if (data.error === "sign_in") setWithToken(true);
      setAddError(ADD_FAILED[data.error] ?? ADD_FAILED.not_available);
    } catch {
      setAddError("No connection. Check your internet and try again.");
    }
    setSaving(false);
  }

  function closeAddNow() {
    setAdding(false); setUrl(""); setToken(""); setWithToken(false); setAddError("");
  }

  async function removeCustom(c: Custom) {
    if (!user) return;
    try {
      await fetch(`/api/plugins?custom=${c.id}`, { method: "DELETE", headers: { Authorization: `Bearer ${await user.getIdToken()}` } });
      toast(`${c.name} removed. tatAI can no longer use it.`);
      await load();
    } catch {
      toast("No connection. Check your internet and try again.", "bad");
    }
    setRemoving(null);
  }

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


        {signedOut && (
          <div className="mt-6 flex flex-wrap items-center gap-3 rounded-xl border border-neutral-200 dark:border-white/[0.08] px-4 py-3">
            <p className="text-sm text-neutral-600 dark:text-white/65 flex-1 min-w-[200px]">Sign in to add plugins. They are kept with your account.</p>
            <button onClick={() => setShowLogin(true)} className="px-4 h-9 rounded-full bg-neutral-900 text-white dark:bg-white dark:text-neutral-900 text-sm font-medium">
              Sign in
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
                    onClick={() => (signedOut ? setShowLogin(true) : add(p.id))}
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

        <section className="mt-14" aria-labelledby="own-connectors">
          <div className="flex flex-wrap items-end gap-x-4 gap-y-3">
            <div className="flex-1 min-w-[240px]">
              <h2 id="own-connectors" className="text-[22px] font-semibold tracking-[-0.02em]">Your own connectors</h2>
              <p className="mt-1 text-sm text-neutral-500 dark:text-white/55 max-w-xl">
                Connect tatAI to a tool that is not in the list above, like your company&apos;s own software or a server you are building. It needs the address of a remote MCP server.
              </p>
            </div>
            <button
              onClick={() => (signedOut ? setShowLogin(true) : setAdding(true))}
              disabled={!loaded}
              className="inline-flex items-center gap-1.5 px-4 h-9 rounded-full bg-neutral-900 text-white dark:bg-white dark:text-neutral-900 text-sm font-medium disabled:opacity-60"
            >
              <Plus className="w-4 h-4" /> Add your own
            </button>
          </div>

          {custom.length > 0 && (
            <ul className="mt-6 divide-y divide-neutral-200/80 dark:divide-white/[0.07] border-y border-neutral-200/80 dark:border-white/[0.07]">
              {custom.map((c) => (
                <li key={c.id} className="py-5 flex items-start gap-4">
                  <div className="shrink-0 w-11 h-11 rounded-xl border border-neutral-200 dark:border-white/[0.1] bg-white dark:bg-white/[0.04] flex items-center justify-center">
                    <Plug className="w-5 h-5 text-neutral-500 dark:text-white/60" aria-hidden />
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex flex-wrap items-baseline gap-x-2">
                      <h3 className="text-[17px] font-medium [overflow-wrap:anywhere]">{c.name}</h3>
                      <span className="text-sm text-neutral-500 dark:text-white/50 truncate">{c.host}</span>
                    </div>
                    <button
                      onClick={() => setOpenTools(openTools === c.id ? null : c.id)}
                      aria-expanded={openTools === c.id}
                      className="mt-0.5 text-sm text-neutral-500 dark:text-white/55 underline underline-offset-4 hover:text-neutral-900 dark:hover:text-white"
                    >
                      {c.tools.length} tool{c.tools.length === 1 ? "" : "s"} tatAI can use
                    </button>
                    {openTools === c.id && (
                      <ul className="mt-2.5 space-y-1.5 text-sm">
                        {c.tools.map((t) => (
                          <li key={t.name} className="[overflow-wrap:anywhere]">
                            <span className="font-mono text-[13px] text-neutral-800 dark:text-white/85">{t.name}</span>
                            {t.description && <span className="text-neutral-500 dark:text-white/50"> {t.description}</span>}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                  <div className="shrink-0 pt-0.5 text-right">
                    {removing === c.id ? (
                      <div className="flex items-center gap-2">
                        <button onClick={() => setRemoving(null)} className="px-3 h-9 rounded-full text-sm text-neutral-600 dark:text-white/70 hover:bg-neutral-100 dark:hover:bg-white/[0.06]">Keep</button>
                        <button onClick={() => removeCustom(c)} className="px-3.5 h-9 rounded-full text-sm font-medium bg-red-600 text-white hover:bg-red-700">Remove</button>
                      </div>
                    ) : (
                      <div className="flex flex-col items-end gap-1.5">
                        <span className="inline-flex items-center gap-1.5 text-sm font-medium text-emerald-700 dark:text-emerald-300"><Check className="w-4 h-4" /> Added</span>
                        <button onClick={() => setRemoving(c.id)} className="text-sm text-neutral-500 dark:text-white/50 underline underline-offset-4 hover:text-neutral-900 dark:hover:text-white">Remove</button>
                      </div>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      </main>

      {adding && (
        <div className="fixed inset-0 z-[300] flex items-end sm:items-center justify-center bg-black/50 p-0 sm:p-4" onMouseDown={(e) => { if (e.target === e.currentTarget) closeAdd(); }}>
          <form
            onSubmit={addCustom}
            role="dialog"
            aria-modal="true"
            aria-labelledby="add-connector-title"
            className="w-full sm:max-w-[560px] rounded-t-2xl sm:rounded-2xl bg-white dark:bg-ink-850 border border-neutral-200 dark:border-white/[0.08] shadow-2xl p-6"
          >
            <div className="flex items-start gap-3">
              <h2 id="add-connector-title" className="flex-1 text-[20px] font-semibold tracking-[-0.01em]">Add your own connector</h2>
              <button type="button" onClick={closeAdd} aria-label="Close" className="w-8 h-8 -mr-1.5 -mt-1 rounded-lg flex items-center justify-center text-neutral-500 dark:text-white/50 hover:bg-neutral-100 dark:hover:bg-white/[0.07]">
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="mt-2 text-sm text-neutral-600 dark:text-white/65">
              tatAI will ask the server which tools it offers and can then use them in your chats.
            </p>

            <label htmlFor="connector-url" className="block mt-5 text-sm font-medium">Server address</label>
            <input
              id="connector-url"
              type="url"
              inputMode="url"
              autoFocus
              required
              value={url}
              onChange={(e) => { setUrl(e.target.value); setAddError(""); }}
              placeholder="https://mcp.example.com/mcp"
              autoComplete="off"
              spellCheck={false}
              className="mt-1.5 w-full h-11 px-3.5 rounded-xl bg-neutral-100 dark:bg-white/[0.06] border border-transparent focus:border-brand-500 outline-none text-[15px] placeholder:text-neutral-400 dark:placeholder:text-white/30"
            />

            {withToken ? (
              <>
                <label htmlFor="connector-token" className="block mt-4 text-sm font-medium">Access token</label>
                <input
                  id="connector-token"
                  type="password"
                  value={token}
                  onChange={(e) => { setToken(e.target.value); setAddError(""); }}
                  placeholder="Only if the server needs one"
                  autoComplete="off"
                  spellCheck={false}
                  className="mt-1.5 w-full h-11 px-3.5 rounded-xl bg-neutral-100 dark:bg-white/[0.06] border border-transparent focus:border-brand-500 outline-none text-[15px] placeholder:text-neutral-400 dark:placeholder:text-white/30"
                />
                <p className="mt-1.5 text-[13px] text-neutral-500 dark:text-white/45">Kept encrypted and sent only to this server.</p>
              </>
            ) : (
              <button type="button" onClick={() => setWithToken(true)} className="mt-3 text-sm text-neutral-500 dark:text-white/55 underline underline-offset-4 hover:text-neutral-900 dark:hover:text-white">
                The server needs an access token
              </button>
            )}

            {addError && <p role="alert" className="mt-4 text-sm text-red-600 dark:text-red-300">{addError}</p>}

            <p className="mt-5 text-[13px] leading-5 text-neutral-500 dark:text-white/50">
              Only add servers from developers you trust. tatAI does not check them: a connector sees what tatAI sends to its tools, and its tools may change things in that service, not only read.
            </p>

            <div className="mt-6 flex justify-end gap-2">
              <button type="button" onClick={closeAdd} disabled={saving} className="px-4 h-10 rounded-full text-sm font-medium border border-neutral-300 dark:border-white/20 hover:bg-neutral-100 dark:hover:bg-white/[0.06] disabled:opacity-60">Cancel</button>
              <button type="submit" disabled={saving || !url.trim()} className="px-4 h-10 rounded-full text-sm font-medium bg-neutral-900 text-white dark:bg-white dark:text-neutral-900 disabled:opacity-50">
                {saving ? "Connecting…" : "Add connector"}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
