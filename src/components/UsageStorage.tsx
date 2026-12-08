"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import type { User } from "firebase/auth";
import { MODELS, MODEL_IDS } from "@/lib/plans";
import { Crown, MessageSquare, FolderOpen, Images, HardDrive, RefreshCw, Trash2 } from "lucide-react";

type Usage = {
  plan: "free" | "pro";
  billing: "monthly" | "yearly" | null;
  proExpiresAt: string | null;
  renews: boolean;
  messages: { used: number; limit: number | null; resetAt: number | null; windowHours: number; total: number };
  images: { used: number; limit: number; resetAt: number | null };
  models: string[];
  storage: {
    chats: { count: number; bytes: number; limit: number; keptDays: number };
    library: { count: number; bytes: number; limit: number };
    projects: { count: number; limit: number };
    avatarBytes: number;
    totalBytes: number;
  };
  memberSince: string | null;
};

const card = "bg-white dark:bg-ink-900 border border-neutral-200 dark:border-white/[0.07] rounded-2xl overflow-hidden";
const cardHead = "px-6 py-4 border-b border-neutral-100 dark:border-white/[0.05] flex items-center justify-between gap-3";
const heading = "font-semibold text-sm uppercase tracking-wider text-neutral-500 dark:text-white/40";
const muted = "text-xs text-neutral-400 dark:text-white/30";

function formatBytes(n: number) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)} KB`;
  return `${(n / 1024 / 1024).toFixed(n < 10 * 1024 * 1024 ? 2 : 1)} MB`;
}

function formatIn(ms: number) {
  const min = Math.max(1, Math.ceil(ms / 60000));
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m ? `${h} hr ${m} min` : `${h} hr`;
}

function formatDate(iso: string) {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

/** Space this browser uses for tatAI (saved chats, settings). Strings are stored as UTF-16. */
function deviceBytes() {
  let total = 0;
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key || !key.startsWith("tatai")) continue;
      total += (key.length + (localStorage.getItem(key)?.length ?? 0)) * 2;
    }
  } catch { /* storage blocked */ }
  return total;
}

function Bar({ value, max, label }: { value: number; max: number; label: string }) {
  const pct = max > 0 ? Math.min(100, (value / max) * 100) : 0;
  const tone = pct >= 100 ? "bg-red-500" : pct >= 80 ? "bg-amber-500" : "bg-brand-500";
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={max}
      aria-valuenow={Math.min(value, max)}
      className="h-2 rounded-full bg-neutral-100 dark:bg-white/[0.07] overflow-hidden"
    >
      <div className={`h-full rounded-full transition-[width] duration-500 ${tone}`} style={{ width: `${value > 0 ? Math.max(pct, 1.5) : 0}%` }} />
    </div>
  );
}

function Skeleton() {
  return (
    <div className="px-6 py-5 space-y-3" aria-hidden>
      <div className="h-4 w-40 rounded bg-neutral-100 dark:bg-white/[0.06] animate-pulse" />
      <div className="h-2 rounded-full bg-neutral-100 dark:bg-white/[0.06] animate-pulse" />
      <div className="h-3 w-56 rounded bg-neutral-100 dark:bg-white/[0.06] animate-pulse" />
    </div>
  );
}

export function UsageStorage({ user }: { user: User }) {
  const router = useRouter();
  const [data, setData] = useState<Usage | null>(null);
  const [failed, setFailed] = useState(false);
  const [refreshing, setRefreshing] = useState(true);
  const [updatedAt, setUpdatedAt] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const [device, setDevice] = useState(0);
  const [confirm, setConfirm] = useState<"chats" | "library" | null>(null);
  const [clearing, setClearing] = useState(false);
  const [clearError, setClearError] = useState("");

  const load = useCallback(async () => {
    try {
      const token = await user.getIdToken();
      const res = await fetch("/api/user/usage", { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" });
      if (!res.ok) throw new Error(String(res.status));
      setData(await res.json());
      setFailed(false);
      setUpdatedAt(Date.now());
    } catch {
      setFailed(true);
    } finally {
      setDevice(deviceBytes());
      setNow(Date.now());
      setRefreshing(false);
    }
  }, [user]);

  useEffect(() => {
    const first = setTimeout(load, 0);
    return () => clearTimeout(first);
  }, [load]);

  // Keep the countdown moving, and reload once the message window has reset.
  const resetAt = data?.messages.resetAt ?? null;
  useEffect(() => {
    const timer = setInterval(() => {
      const t = Date.now();
      setNow(t);
      if (resetAt && t >= resetAt) load();
    }, 30000);
    return () => clearInterval(timer);
  }, [resetAt, load]);

  async function clear(what: "chats" | "library") {
    setClearing(true);
    setClearError("");
    try {
      const token = await user.getIdToken();
      const res = await fetch(`/api/user/usage?what=${what}`, { method: "DELETE", headers: { Authorization: `Bearer ${token}` } });
      if (!res.ok) throw new Error(String(res.status));
      if (what === "chats") {
        // Remove this browser's copies too, then reload so no open chat is saved back.
        try {
          const keys: string[] = [];
          for (let i = 0; i < localStorage.length; i++) {
            const key = localStorage.key(i);
            if (key && (key === `tatai_sessions_${user.uid}` || key.startsWith(`tatai_msgs_${user.uid}_`) || key.startsWith("tatai_edit_"))) keys.push(key);
          }
          keys.forEach((key) => localStorage.removeItem(key));
        } catch { /* storage blocked */ }
        window.location.reload();
        return;
      }
      setConfirm(null);
      await load();
    } catch {
      setClearError("Couldn't delete. Check your connection and try again.");
    } finally {
      setClearing(false);
    }
  }

  const refresh = (
    <button
      onClick={() => { setRefreshing(true); load(); }}
      disabled={refreshing}
      aria-label="Refresh usage"
      className="w-7 h-7 rounded-lg flex items-center justify-center text-neutral-400 dark:text-white/30 hover:bg-neutral-100 dark:hover:bg-white/[0.08] transition-colors disabled:opacity-50"
    >
      <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? "animate-spin" : ""}`} />
    </button>
  );

  const errorRow = (
    <div className="px-6 py-5 flex items-center justify-between gap-4">
      <p className="text-sm text-neutral-500 dark:text-white/40">Couldn&apos;t load this right now.</p>
      <button onClick={load} className="text-xs font-semibold text-brand-600 dark:text-brand-400 border border-brand-200 dark:border-brand-500/30 rounded-lg px-4 py-2 hover:bg-brand-50 dark:hover:bg-brand-500/10 transition-colors shrink-0">
        Try again
      </button>
    </div>
  );

  const m = data?.messages;
  const s = data?.storage;
  const pro = data?.plan === "pro";
  const used = m?.used ?? 0;
  const limit = m?.limit ?? 0;
  const pct = limit > 0 ? Math.min(100, Math.round((used / limit) * 100)) : 0;
  const left = Math.max(0, limit - used);
  const resetsIn = m?.resetAt && m.resetAt > now ? formatIn(m.resetAt - now) : null;

  const rows = s
    ? [
        { icon: MessageSquare, name: "Chats", count: s.chats.count, limit: s.chats.limit, bytes: s.chats.bytes, note: `Kept for ${s.chats.keptDays} days after the last message` },
        { icon: Images, name: "Library", count: s.library.count, limit: s.library.limit, bytes: s.library.bytes, note: "Sites, pages and images you saved" },
        { icon: FolderOpen, name: "Projects", count: s.projects.count, limit: s.projects.limit, bytes: null, note: "Folders that group your chats" },
      ]
    : [];

  return (
    <>
      {/* Usage */}
      <section className={card} aria-labelledby="usage-heading">
        <div className={cardHead}>
          <h2 id="usage-heading" className={heading}>Usage</h2>
          <div className="flex items-center gap-2">
            {updatedAt > 0 && <span className={muted}>Updated {now - updatedAt < 60000 ? "just now" : `${formatIn(now - updatedAt)} ago`}</span>}
            {refresh}
          </div>
        </div>

        {!data && !failed && <Skeleton />}
        {!data && failed && errorRow}

        {data && m && (
          <div className="divide-y divide-neutral-100 dark:divide-white/[0.05]">
            {/* Plan */}
            <div className="px-6 py-4 flex items-center justify-between gap-4">
              <div className="flex items-center gap-3 min-w-0">
                <div className={`w-9 h-9 rounded-xl flex items-center justify-center flex-shrink-0 border ${pro ? "bg-amber-50 dark:bg-amber-400/10 border-amber-200 dark:border-amber-400/20" : "bg-neutral-50 dark:bg-white/[0.04] border-neutral-200 dark:border-white/[0.08]"}`}>
                  <Crown className={`w-4 h-4 ${pro ? "text-amber-500" : "text-neutral-400 dark:text-white/30"}`} />
                </div>
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-neutral-800 dark:text-white/80">{pro ? "Pro plan" : "Free plan"}</p>
                  <p className={`${muted} truncate`}>
                    {pro
                      ? data.proExpiresAt
                        ? `${data.renews ? "Renews" : "Ends"} ${formatDate(data.proExpiresAt)}${data.billing ? ` · billed ${data.billing}` : ""}`
                        : "Unlimited messages"
                      : `${limit} messages every ${m.windowHours} hours`}
                  </p>
                </div>
              </div>
              <button
                onClick={() => router.push("/upgrade")}
                className={`text-xs font-semibold rounded-lg px-4 py-2 transition-colors shrink-0 ${pro ? "text-neutral-600 dark:text-white/60 border border-neutral-200 dark:border-white/[0.1] hover:bg-neutral-50 dark:hover:bg-white/[0.05]" : "text-white bg-brand-500 hover:bg-brand-600"}`}
              >
                {pro ? "Manage" : "Upgrade"}
              </button>
            </div>

            {/* Messages */}
            <div className="px-6 py-5">
              {pro ? (
                <div className="flex items-baseline justify-between gap-4">
                  <p className="text-sm font-medium text-neutral-700 dark:text-white/70">Messages</p>
                  <p className="text-sm text-neutral-500 dark:text-white/40">Unlimited</p>
                </div>
              ) : (
                <>
                  <div className="flex items-baseline justify-between gap-4 mb-2.5">
                    <p className="text-sm font-medium text-neutral-700 dark:text-white/70">Current {m.windowHours}-hour window</p>
                    <p className="text-sm text-neutral-500 dark:text-white/40 tabular-nums">{pct}% used</p>
                  </div>
                  <Bar value={used} max={limit} label="Messages used in the current window" />
                  <div className="flex items-baseline justify-between gap-4 mt-2.5">
                    <p className={`${muted} tabular-nums`}>{used} of {limit} messages · {left} left</p>
                    <p className={muted}>
                      {resetsIn ? `Resets in ${resetsIn}` : used > 0 ? "Resets soon" : "Starts with your next message"}
                    </p>
                  </div>
                  {left === 0 && (
                    <p className="mt-3 text-xs text-red-500">
                      You&apos;ve used every message in this window.{resetsIn ? ` More in ${resetsIn}, or upgrade for unlimited.` : " Upgrade for unlimited."}
                    </p>
                  )}
                </>
              )}
            </div>

            {/* Images */}
            <div className="px-6 py-5">
              <div className="flex items-baseline justify-between gap-4 mb-2.5">
                <p className="text-sm font-medium text-neutral-700 dark:text-white/70">Images today</p>
                <p className="text-sm text-neutral-500 dark:text-white/40 tabular-nums">{data.images.limit > 0 ? Math.round((data.images.used / data.images.limit) * 100) : 0}% used</p>
              </div>
              <Bar value={data.images.used} max={data.images.limit} label="Images created today" />
              <div className="flex items-baseline justify-between gap-4 mt-2.5">
                <p className={`${muted} tabular-nums`}>{data.images.used} of {data.images.limit} images · {Math.max(0, data.images.limit - data.images.used)} left</p>
                <p className={muted}>{data.images.resetAt && data.images.resetAt > now ? `Resets in ${formatIn(data.images.resetAt - now)}` : "Resets a day after the first image"}</p>
              </div>
            </div>

            {/* Models */}
            <div className="px-6 py-4 flex items-center justify-between gap-4">
              <p className="text-sm font-medium text-neutral-700 dark:text-white/70">Models</p>
              <p className="text-sm text-neutral-500 dark:text-white/40 text-right">
                {MODEL_IDS.map((id) => `${MODELS[id].name}${data.models.includes(id) ? "" : " (Pro)"}`).join(" · ")}
              </p>
            </div>

            {/* Totals */}
            <div className="px-6 py-4 grid grid-cols-2 gap-4">
              <div>
                <p className={muted}>Messages sent, all time</p>
                <p className="text-lg font-semibold text-neutral-900 dark:text-white tabular-nums mt-0.5">{m.total.toLocaleString()}</p>
              </div>
              <div>
                <p className={muted}>Member since</p>
                <p className="text-lg font-semibold text-neutral-900 dark:text-white mt-0.5">{data.memberSince ? formatDate(data.memberSince) || "—" : "—"}</p>
              </div>
            </div>
          </div>
        )}
      </section>

      {/* Storage */}
      <section className={card} aria-labelledby="storage-heading">
        <div className={cardHead}>
          <h2 id="storage-heading" className={heading}>Storage</h2>
          {s && <span className={`${muted} tabular-nums`}>{formatBytes(s.totalBytes)} in your account</span>}
        </div>

        {!data && !failed && <Skeleton />}
        {!data && failed && errorRow}

        {s && (
          <div className="divide-y divide-neutral-100 dark:divide-white/[0.05]">
            {rows.map(({ icon: Icon, name, count, limit: max, bytes, note }) => (
              <div key={name} className="px-6 py-4">
                <div className="flex items-center justify-between gap-4 mb-2.5">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <Icon className="w-4 h-4 text-neutral-400 dark:text-white/30 flex-shrink-0" />
                    <p className="text-sm font-medium text-neutral-700 dark:text-white/70">{name}</p>
                  </div>
                  <p className="text-sm text-neutral-500 dark:text-white/40 tabular-nums shrink-0">
                    {count.toLocaleString()} of {max.toLocaleString()}
                    {bytes !== null && <span className="text-neutral-400 dark:text-white/30"> · {formatBytes(bytes)}</span>}
                  </p>
                </div>
                <Bar value={count} max={max} label={`${name} stored`} />
                <p className={`${muted} mt-2`}>
                  {count >= max ? `${name} is full. Delete some to save new ones.` : note}
                </p>
              </div>
            ))}

            {/* This device */}
            <div className="px-6 py-4 flex items-center justify-between gap-4">
              <div className="flex items-center gap-2.5 min-w-0">
                <HardDrive className="w-4 h-4 text-neutral-400 dark:text-white/30 flex-shrink-0" />
                <div className="min-w-0">
                  <p className="text-sm font-medium text-neutral-700 dark:text-white/70">On this device</p>
                  <p className={muted}>Copies kept in this browser so chats open fast</p>
                </div>
              </div>
              <p className="text-sm text-neutral-500 dark:text-white/40 tabular-nums shrink-0">{formatBytes(device)}</p>
            </div>

            {/* Manage */}
            <div className="px-6 py-4 flex flex-wrap items-center gap-2">
              <button
                onClick={() => router.push("/library")}
                className="text-xs font-semibold text-neutral-600 dark:text-white/60 border border-neutral-200 dark:border-white/[0.1] rounded-lg px-4 py-2 hover:bg-neutral-50 dark:hover:bg-white/[0.05] transition-colors"
              >
                Open library
              </button>
              <button
                onClick={() => { setClearError(""); setConfirm("chats"); }}
                disabled={s.chats.count === 0 && device === 0}
                className="inline-flex items-center gap-1.5 text-xs font-semibold text-red-500 border border-red-300 dark:border-red-500/30 rounded-lg px-4 py-2 hover:bg-red-50 dark:hover:bg-red-500/10 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
              >
                <Trash2 className="w-3.5 h-3.5" /> Delete all chats
              </button>
              <button
                onClick={() => { setClearError(""); setConfirm("library"); }}
                disabled={s.library.count === 0}
                className="inline-flex items-center gap-1.5 text-xs font-semibold text-red-500 border border-red-300 dark:border-red-500/30 rounded-lg px-4 py-2 hover:bg-red-50 dark:hover:bg-red-500/10 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
              >
                <Trash2 className="w-3.5 h-3.5" /> Empty library
              </button>
            </div>
          </div>
        )}
      </section>

      {confirm && s && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4" role="dialog" aria-modal="true" aria-labelledby="clear-title">
          <div className="bg-white dark:bg-ink-850 rounded-2xl border border-neutral-200 dark:border-white/[0.08] p-6 w-full max-w-sm shadow-xl">
            <h3 id="clear-title" className="text-lg font-bold text-neutral-900 dark:text-white mb-2">
              {confirm === "chats" ? "Delete all chats?" : "Empty your library?"}
            </h3>
            <p className="text-sm text-neutral-500 dark:text-white/40 mb-4">
              {confirm === "chats"
                ? `This deletes ${s.chats.count === 1 ? "your 1 saved chat" : `all ${s.chats.count.toLocaleString()} saved chats`} from your account and this browser. Your library and plan stay. This can't be undone.`
                : `This deletes ${s.library.count === 1 ? "the 1 item" : `all ${s.library.count.toLocaleString()} items`} in your library. Your chats stay. This can't be undone.`}
            </p>
            {clearError && <p className="text-xs text-red-500 mb-3">{clearError}</p>}
            <div className="flex gap-3">
              <button
                onClick={() => setConfirm(null)}
                disabled={clearing}
                className="flex-1 py-2.5 rounded-xl text-sm font-semibold text-neutral-600 dark:text-white/50 bg-neutral-100 dark:bg-white/[0.05] hover:bg-neutral-200 dark:hover:bg-white/[0.08] transition-colors"
              >
                Cancel
              </button>
              <button
                onClick={() => clear(confirm)}
                disabled={clearing}
                className="flex-1 py-2.5 rounded-xl text-sm font-semibold text-white bg-red-500 hover:bg-red-600 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
              >
                {clearing ? "Deleting…" : confirm === "chats" ? "Delete chats" : "Empty library"}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
