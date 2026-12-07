"use client";

import Image from "next/image";
import {
  FolderOpen, Globe, Monitor, Settings, ChevronRight,
} from "lucide-react";
import type { RecentProject } from "./types";

function GitHubIcon({ className, strokeWidth }: { className?: string; strokeWidth?: number }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden>
      <path d="M12 2C6.477 2 2 6.584 2 12.253c0 4.53 2.865 8.37 6.839 9.723.5.094.682-.222.682-.482 0-.237-.009-.866-.014-1.7-2.782.62-3.369-1.38-3.369-1.38-.454-1.18-1.11-1.495-1.11-1.495-.908-.636.069-.623.069-.623 1.004.072 1.532 1.057 1.532 1.057.892 1.566 2.341 1.114 2.91.852.092-.662.35-1.114.636-1.37-2.22-.259-4.555-1.142-4.555-5.084 0-1.122.39-2.04 1.029-2.76-.103-.26-.446-1.302.098-2.714 0 0 .84-.276 2.75 1.051A9.35 9.35 0 0 1 12 6.84c.85.004 1.705.118 2.504.346 1.909-1.327 2.747-1.051 2.747-1.051.546 1.412.203 2.454.1 2.714.64.72 1.028 1.638 1.028 2.76 0 3.952-2.339 4.822-4.566 5.076.359.317.679.943.679 1.902 0 1.372-.012 2.477-.012 2.814 0 .263.18.58.688.481A10.02 10.02 0 0 0 22 12.253C22 6.584 17.523 2 12 2Z" />
    </svg>
  );
}

type Props = {
  isDesktop: boolean;
  userLabel?: string | null;
  recents: RecentProject[];
  onOpen: () => void;
  onClone: () => void;
  onSsh: () => void;
  onGithub: () => void;
  onOpenRecent: (p: RecentProject) => void;
  onSignIn?: () => void;
};

const tiles = [
  { id: "open", label: "Open project", Icon: FolderOpen },
  { id: "clone", label: "Clone repo", Icon: Globe },
  { id: "ssh", label: "Connect via SSH", Icon: Monitor },
  { id: "github", label: "Connect GitHub", Icon: GitHubIcon },
] as const;

export function WelcomeScreen({
  isDesktop,
  userLabel,
  recents,
  onOpen,
  onClone,
  onSsh,
  onGithub,
  onOpenRecent,
  onSignIn,
}: Props) {
  function handleTile(id: (typeof tiles)[number]["id"]) {
    if (id === "open") onOpen();
    if (id === "clone") onClone();
    if (id === "ssh") onSsh();
    if (id === "github") onGithub();
  }

  return (
    <div className="h-full w-full bg-[#0b0f14] text-white flex flex-col relative overflow-hidden">
      <div
        className="pointer-events-none absolute inset-0 opacity-[0.35]"
        style={{
          background:
            "radial-gradient(ellipse 80% 50% at 50% -10%, rgba(61,139,253,0.18), transparent 55%), radial-gradient(ellipse 40% 30% at 80% 80%, rgba(255,255,255,0.03), transparent)",
        }}
      />

      <header className="relative z-10 h-11 shrink-0 flex items-center px-4 pl-20 gap-3 border-b border-white/[0.04]">
        <span className="text-[11px] text-white/25 tracking-wide">tatAI Code</span>
        <div className="flex-1" />
        {userLabel ? (
          <span className="text-[11px] text-white/40 truncate max-w-[160px]">{userLabel}</span>
        ) : onSignIn ? (
          <button
            onClick={onSignIn}
            className="text-[11px] text-white/50 hover:text-white/80 transition-colors"
          >
            Sign in
          </button>
        ) : null}
        <button className="text-white/30 hover:text-white/60 p-1" title="Settings" type="button">
          <Settings className="w-3.5 h-3.5" />
        </button>
      </header>

      <div className="relative z-10 flex-1 flex flex-col items-center justify-center px-6 pb-16">
        <div className="flex flex-col items-center mb-10">
          <Image
            src="/ide-icon-512.png"
            alt="tatAI Code"
            width={56}
            height={56}
            className="rounded-[14px] mb-5 shadow-lg shadow-black/40"
            priority
          />
          <h1 className="text-[28px] font-semibold tracking-[0.08em] text-white/95">
            tatAI
          </h1>
          <div className="mt-2 flex items-center gap-2 text-[12px] text-white/40">
            <span className="text-sky-400/90 font-medium">Code</span>
            <span className="text-white/20">·</span>
            <button
              type="button"
              onClick={onSignIn}
              className="hover:text-white/70 transition-colors"
            >
              Account
            </button>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3 w-full max-w-[420px]">
          {tiles.map(({ id, label, Icon }) => (
            <button
              key={id}
              type="button"
              onClick={() => handleTile(id)}
              className="group flex items-center gap-3 rounded-xl border border-white/[0.08] bg-white/[0.03] px-4 py-3.5 text-left hover:bg-white/[0.07] hover:border-white/[0.14] transition-all duration-200 active:scale-[0.98]"
            >
              <Icon className="w-[18px] h-[18px] text-white/55 group-hover:text-sky-300/90 transition-colors shrink-0" />
              <span className="text-[13px] text-white/80 font-medium tracking-tight">{label}</span>
            </button>
          ))}
        </div>

        {!isDesktop && (
          <p className="mt-4 text-[11px] text-amber-200/50 max-w-[420px] text-center leading-relaxed">
            Clone, SSH, and Run work best in the Mac app. Browser can open folders via Chrome/Edge.
          </p>
        )}

        <div className="mt-10 w-full max-w-[420px]">
          <div className="flex items-center justify-between mb-2 px-0.5">
            <span className="text-[12px] text-white/35">Recent projects</span>
            {recents.length > 0 && (
              <span className="text-[11px] text-white/25">View all ({recents.length})</span>
            )}
          </div>
          <div className="rounded-xl border border-white/[0.06] bg-white/[0.02] overflow-hidden divide-y divide-white/[0.04]">
            {recents.length === 0 ? (
              <p className="px-4 py-5 text-[12px] text-white/25 text-center">
                No recent projects yet
              </p>
            ) : (
              recents.slice(0, 6).map((p) => (
                <button
                  key={p.root}
                  type="button"
                  onClick={() => onOpenRecent(p)}
                  className="w-full flex items-center gap-2 px-4 py-2.5 text-left hover:bg-white/[0.04] transition-colors group"
                >
                  <FolderOpen className="w-3.5 h-3.5 text-white/30 shrink-0" />
                  <span className="flex-1 text-[13px] text-white/70 truncate group-hover:text-white/90">
                    {p.name}
                  </span>
                  <ChevronRight className="w-3 h-3 text-white/15 opacity-0 group-hover:opacity-100" />
                </button>
              ))
            )}
          </div>
        </div>
      </div>

    </div>
  );
}
