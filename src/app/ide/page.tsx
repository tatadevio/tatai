"use client";

import Link from "next/link";
import { useState } from "react";
import {
  Check, ChevronDown, Cpu, Download, FolderOpen, GitBranch,
  History, Image as ImageIcon, Laptop, ListOrdered, Lock, Sparkles,
  Terminal, Wand2, X,
} from "lucide-react";
import { TataILogo } from "@/components/Logo";
import { LiveDemo } from "./LiveDemo";

const APP_VERSION = "1.0.8";
const MAC_DOWNLOAD = `/downloads/tatAI-Code-IDE-mac.zip?v=${APP_VERSION}`;

const MODELS = [
  "tatAI Brain", "Flash", "Nova", "Orion", "Qwen Coder", "GLM-4", "DeepSeek Coder", "Llama 3.2", "Code Llama", "Mistral",
];

const GRID_FEATURES = [
  {
    icon: Wand2,
    title: "⌘L — ask about selected code",
    desc: "Select lines, press ⌘L, and they go to the agent with the file and line numbers attached.",
  },
  {
    icon: FolderOpen,
    title: "⌘P Quick Open + ⇧⌘P commands",
    desc: "Fuzzy file finder, a command palette for every action, and :42 to jump to a line.",
  },
  {
    icon: Sparkles,
    title: "Search and jump",
    desc: "⇧⌘F searches every file in the project. F12 goes to a definition, ⇧F12 finds every reference.",
  },
  {
    icon: Terminal,
    title: "Answers you can run",
    desc: "Code in a reply has Copy, Insert at cursor and Run in terminal. File names in a reply open the file.",
  },
  {
    icon: ListOrdered,
    title: "Explain, fix or test a file",
    desc: "One command asks the agent to explain the open file, find its bugs, or write tests for it.",
  },
  {
    icon: ImageIcon,
    title: "Screenshot to code",
    desc: "Drop or paste a picture of a screen. The agent builds it in your project.",
  },
  {
    icon: History,
    title: "Chat history per project",
    desc: "Every agent conversation is saved with the project, so you can pick up later.",
  },
  {
    icon: Terminal,
    title: "Real terminal + Run",
    desc: "A full terminal built in, plus one-click Run for JS/TS, Python, Go and shell.",
  },
  {
    icon: GitBranch,
    title: "Open, clone, SSH",
    desc: "Open a local folder, clone a Git repo, or connect to a server over SSH.",
  },
];

const FAQ = [
  {
    q: "Mac says “Not Opened” or “Apple could not verify…”. What do I do?",
    a: (
      <>
        This is macOS Gatekeeper. We are not Apple-notarized yet. Unzip, drag the app to Applications, then
        double-click <code className="text-violet-300">Open-tatAI-Code-IDE.command</code> from the ZIP. If it is
        still blocked, go to <strong>System Settings → Privacy &amp; Security</strong> and click{" "}
        <strong>Open Anyway</strong>. Don&apos;t click “Move to Trash”.
      </>
    ),
  },
  {
    q: "Is it free?",
    a: (
      <>
        Yes. The app is free to download. Local models run on your Mac at no cost and need no account.
        Cloud AI (tatAI Brain, Flash, Nova) has a free limit, and Pro removes it.
      </>
    ),
  },
  {
    q: "What are Free · Local models?",
    a: (
      <>
        Open models like Qwen Coder, GLM-4 and DeepSeek that run on your own Mac through{" "}
        <a href="https://ollama.com/download" className="text-violet-400 hover:underline" target="_blank" rel="noreferrer">Ollama</a>.
        Install Ollama once, pick a model in the agent picker and click Pull. Your code stays on your machine.
      </>
    ),
  },
  {
    q: "Does the agent change my files without asking?",
    a: (
      <>
        No. Every edit shows up as a diff. You Accept or Reject each file before it is kept.
      </>
    ),
  },
  {
    q: "What is the agent not allowed to do?",
    a: (
      <>
        Its file tools cannot read or write outside the folder you opened, and cannot open{" "}
        <code className="text-violet-300">.env</code> files, private keys or credential files. Plain test, build and lint
        commands run on their own; any other command is shown to you first and only runs if you allow it.{" "}
        <code className="text-violet-300">sudo</code> and disk-erasing commands never run. File changes still wait for your Accept.
      </>
    ),
  },
  {
    q: "Is there a Windows or Linux version?",
    a: <>Not yet. tatAI Code IDE is Mac only today.</>,
  },
  {
    q: "Which Macs are supported?",
    a: <>Universal build for Apple Silicon (M1–M4) and Intel Macs, macOS 11 or later.</>,
  },
  {
    q: "Where does my code go when I use cloud models?",
    a: (
      <>
        Prompts and the code context the agent reads are sent to our AI providers to generate replies. Details are
        in the <Link href="/privacy" className="text-violet-400 hover:underline">Privacy Policy</Link>. Use Free ·
        Local if you want everything to stay on your Mac.
      </>
    ),
  },
];

function FeatureRow({
  eyebrow, title, desc, bullets, visual, flip,
}: {
  eyebrow: string;
  title: string;
  desc: string;
  bullets: string[];
  visual: React.ReactNode;
  flip?: boolean;
}) {
  return (
    <div className={`rounded-[32px] bg-[#101012] p-7 sm:p-12 lg:p-16 grid lg:grid-cols-2 gap-10 lg:gap-16 items-center ${flip ? "lg:[&>*:first-child]:order-2" : ""}`}>
      <div>
        <p className="text-[17px] font-semibold text-violet-400 mb-3">{eyebrow}</p>
        <h3 className="text-[34px] sm:text-[48px] font-semibold tracking-[-0.03em] leading-[1.06] mb-5">{title}</h3>
        <p className="text-[17px] sm:text-[19px] text-[#a1a1a6] leading-[1.45] mb-7">{desc}</p>
        <ul className="space-y-3">
          {bullets.map((b) => (
            <li key={b} className="flex items-start gap-3 text-[15px] text-[#f5f5f7]/85">
              <Check className="w-4 h-4 text-violet-400 mt-1 shrink-0" />
              {b}
            </li>
          ))}
        </ul>
      </div>
      <div className="rounded-3xl bg-black/60 border border-white/[0.07] p-5 sm:p-7">
        {visual}
      </div>
    </div>
  );
}

export default function IdeLandingPage() {
  const [dlNote, setDlNote] = useState("");

  function onDownload() {
    setDlNote(`Downloading v${APP_VERSION}… Unzip, then run Open-tatAI-Code-IDE.command.`);
  }

  return (
    <div
      className="min-h-screen bg-black text-[#f5f5f7] overflow-x-hidden antialiased"
      // A Mac app's page, set in the Mac's own typeface.
      style={{ fontFamily: '-apple-system, BlinkMacSystemFont, "SF Pro Display", "SF Pro Text", "Helvetica Neue", Helvetica, Arial, sans-serif' }}
    >
      {/* Nav */}
      <nav className="sticky top-0 z-40 bg-black/70 backdrop-blur-xl backdrop-saturate-150 border-b border-white/[0.08]">
        <div className="max-w-5xl mx-auto px-6 h-12 flex items-center justify-between">
          <Link href="/" className="flex items-center gap-2">
            <TataILogo className="w-5 h-5" />
            <span className="text-[15px] font-semibold tracking-tight">tatAI Code IDE</span>
          </Link>
          <div className="hidden md:flex items-center gap-8 text-xs text-white/70">
            <a href="#features" className="hover:text-white">Features</a>
            <a href="#models" className="hover:text-white">Models</a>
            <a href="#pricing" className="hover:text-white">Pricing</a>
            <a href="#faq" className="hover:text-white">FAQ</a>
          </div>
          <a
            href={MAC_DOWNLOAD}
            onClick={onDownload}
            className="inline-flex items-center gap-1.5 text-xs font-medium px-3 py-1 rounded-full bg-[#f5f5f7] text-black hover:bg-white transition-colors"
          >
            <Download className="w-3.5 h-3.5" /> Download
          </a>
        </div>
      </nav>

      {/* Hero */}
      <section className="max-w-6xl mx-auto px-4 sm:px-6 pt-14 sm:pt-20 text-center">
        <p className="text-lg sm:text-xl font-semibold text-[#f5f5f7] mb-3">tatAI Code IDE</p>
        <h1 className="text-[52px] sm:text-[88px] lg:text-[104px] font-semibold tracking-[-0.045em] leading-[0.98] mb-7">
          tatAI writes the code.
          <br />
          <span className="bg-gradient-to-r from-violet-300 via-violet-200 to-emerald-200 bg-clip-text text-transparent">
            You have the final say.
          </span>
        </h1>

        <p className="text-xl sm:text-[26px] text-[#a1a1a6] max-w-3xl mx-auto mb-9 leading-[1.3] font-medium tracking-[-0.01em]">
          Describe what you want. The agent reads your project, edits the files and runs the tests, then shows you
          every change before anything is kept. Free on Mac, with models that can run on your own machine.
        </p>

        <div className="flex flex-col sm:flex-row items-center justify-center gap-x-7 gap-y-4">
          <a
            href={MAC_DOWNLOAD}
            onClick={onDownload}
            className="inline-flex items-center gap-2.5 px-6 py-3 rounded-full bg-[#f5f5f7] text-black font-medium text-[17px] hover:bg-white transition-colors"
          >
            <Laptop className="w-4 h-4" />
            Download for Mac
          </a>
          <a
            href="#pricing"
            className="inline-flex items-center gap-1 text-[17px] text-violet-400 hover:underline underline-offset-4"
          >
            See pricing <ChevronDown className="w-4 h-4 -rotate-90" />
          </a>
        </div>
        <p className="mt-5 text-xs text-[#86868b]">
          {dlNote || <>Free. Apple Silicon and Intel, macOS 11 or later. <a href="#install" className="text-violet-400 hover:underline">Install help</a></>}
        </p>

        <div className="mt-12 sm:mt-16">
          <LiveDemo />
        </div>
      </section>

      {/* Models strip */}
      <section id="models" className="max-w-4xl mx-auto px-6 pt-28 pb-10 text-center scroll-mt-16">
        <h2 className="text-3xl sm:text-5xl font-semibold tracking-[-0.03em] mb-4">Ten models. One picker.</h2>
        <p className="text-lg text-[#a1a1a6] mb-9">Cloud models for the hard tasks, local models for the private ones.</p>
        <div className="flex flex-wrap justify-center gap-2.5">
          {MODELS.map((m) => (
            <span
              key={m}
              className="rounded-full bg-[#1d1d1f] px-4 py-2 text-[15px] text-[#f5f5f7]/85"
            >
              {m}
            </span>
          ))}
        </div>
      </section>

      {/* Big feature rows */}
      <section id="features" className="max-w-6xl mx-auto px-4 sm:px-6 py-16 space-y-5 scroll-mt-16">
        <FeatureRow
          eyebrow="Agent"
          title="Describe the change. Brain does the work."
          desc="tatAI Brain reads the files it needs, searches the codebase, and edits several files in one task. Then it runs your tests to check its own work."
          bullets={[
            "Reads and searches the project before it edits anything",
            "Creates, edits and deletes files across the project in one task",
            "Runs your tests with npm test, pytest or cargo test",
            "Stop it at any time, or queue follow-ups while it works",
          ]}
          visual={
            <div className="space-y-2.5 font-mono text-[12px]">
              {[
                ["Exploring project…", "done"],
                ["Searching for cart logic…", "done"],
                ["Editing src/app/cart.tsx", "done"],
                ["Creating components/Header.tsx", "done"],
                ["Running tests…", "run"],
              ].map(([label, st]) => (
                <div key={label} className="flex items-center gap-3 rounded-lg border border-white/[0.06] bg-black/30 px-3 py-2">
                  {st === "done" ? (
                    <Check className="w-3.5 h-3.5 text-emerald-400" />
                  ) : (
                    <span className="w-3.5 h-3.5 rounded-full border-2 border-violet-400/30 border-t-violet-300 animate-spin" />
                  )}
                  <span className={st === "done" ? "text-white/60" : "text-violet-200"}>{label}</span>
                </div>
              ))}
            </div>
          }
        />

        <FeatureRow
          flip
          eyebrow="Autocomplete"
          title="It finishes the line you started."
          desc="Pause for a moment and a suggestion appears in grey, right where you are typing. Press Tab to keep it, or keep typing to ignore it."
          bullets={[
            "Works in every language the editor opens",
            "Runs on your Mac with a local model, or in the cloud when you are signed in",
            "Has its own hourly allowance, so it never uses up your chat messages",
          ]}
          visual={
            <div className="rounded-xl border border-white/10 bg-[#17171b] p-4 font-mono text-[12.5px] leading-[1.8]">
              <div className="text-white/80"><span className="text-violet-300">export function</span> total(items: Item[]) {"{"}</div>
              <div className="text-white/80">
                {"  "}<span className="text-violet-300">return</span> items.
                <span className="text-white/30">reduce((sum, item) =&gt; sum + item.price * item.qty, 0);</span>
                <span className="ml-2 inline-flex items-center rounded border border-white/20 px-1.5 text-[10px] font-sans text-white/60 align-middle">Tab</span>
              </div>
              <div className="text-white/80">{"}"}</div>
            </div>
          }
        />

        <FeatureRow
          eyebrow="Review"
          title="Every edit is a diff you approve."
          desc="The agent never overwrites your code silently. Changed files wait in a review panel, where you accept the good ones and reject the rest."
          bullets={[
            "Side-by-side diff for each file",
            "Accept or Reject per file, or all at once",
            "Rejected changes restore your original code",
          ]}
          visual={
            <div className="space-y-2">
              {[
                ["src/app/page.tsx", "+24 −3", true],
                ["src/app/cart.tsx", "+41 −0", true],
                ["components/Header.tsx", "+18 −0", false],
              ].map(([file, stat, accepted]) => (
                <div key={String(file)} className="flex items-center gap-3 rounded-lg border border-white/[0.06] bg-black/30 px-3 py-2.5 text-[12px]">
                  <span className="font-mono text-white/70 flex-1 truncate">{String(file)}</span>
                  <span className="font-mono text-emerald-300/80">{String(stat)}</span>
                  {accepted ? (
                    <span className="rounded-md bg-emerald-500/15 border border-emerald-500/30 px-2 py-0.5 text-[11px] text-emerald-300 flex items-center gap-1">
                      <Check className="w-3 h-3" /> Accepted
                    </span>
                  ) : (
                    <span className="flex gap-1.5">
                      <span className="rounded-md bg-emerald-500/15 border border-emerald-500/30 px-2 py-0.5 text-[11px] text-emerald-300">Accept</span>
                      <span className="rounded-md bg-rose-500/10 border border-rose-500/25 px-2 py-0.5 text-[11px] text-rose-300 flex items-center gap-1">
                        <X className="w-3 h-3" /> Reject
                      </span>
                    </span>
                  )}
                </div>
              ))}
            </div>
          }
        />

        <FeatureRow
          flip
          eyebrow="Guardrails"
          title="Your secrets and your system stay out of reach."
          desc="The agent’s file access stops at the folder you opened. It cannot open secret files, and it asks you before running any command that is not a plain test or build."
          bullets={[
            "Never opens .env files, private keys or credentials",
            "Shows you every other command and waits for Run or Don’t run",
            "Never runs sudo, disk-erasing commands or a download piped into a shell",
            "Cannot read or write outside the project, even through a symlink",
          ]}
          visual={
            <div className="rounded-xl border border-white/10 bg-[#0c1016] p-4 space-y-2 font-mono text-[12px]">
              {[
                ["read .env.local", "Blocked: secret file", false],
                ["read ../other-project/api.ts", "Blocked: outside project", false],
                ["run sudo …", "Never runs", false],
                ["run rm -rf build", "Asks you first", false],
                ["run npm test", "Runs", true],
                ["edit src/app/cart.tsx", "Waits for your Accept", true],
              ].map(([action, verdict, ok]) => (
                <div key={String(action)} className="flex items-center gap-3 rounded-lg border border-white/[0.06] bg-white/[0.02] px-3 py-2">
                  {ok ? <Check className="w-3.5 h-3.5 text-emerald-400 shrink-0" /> : <Lock className="w-3.5 h-3.5 text-rose-300/80 shrink-0" />}
                  <span className="text-white/70 truncate">{String(action)}</span>
                  <span className={`ml-auto shrink-0 font-sans text-[11px] ${ok ? "text-emerald-300/80" : "text-rose-300/80"}`}>{String(verdict)}</span>
                </div>
              ))}
            </div>
          }
        />
        <FeatureRow
          eyebrow="Free · Local"
          title="Run open models on your Mac. $0."
          desc="Pick Qwen Coder, GLM-4, DeepSeek or Llama and click Pull. The agent then runs entirely on your machine, with no account and no bill."
          bullets={[
            "Runs on Ollama, which you install once",
            "Works offline after the model downloads",
            "Switch to cloud Brain any time for harder tasks",
          ]}
          visual={
            <div className="space-y-2 text-[12px]">
              {[
                ["Qwen Coder 7B", "4.7 GB", "Installed", true],
                ["GLM-4 9B", "5.5 GB", "Installed", true],
                ["DeepSeek Coder V2", "8.9 GB", "Pull", false],
                ["Llama 3.2 3B", "2 GB", "Pull", false],
              ].map(([name, size, st, ok]) => (
                <div key={String(name)} className="flex items-center gap-3 rounded-lg border border-white/[0.06] bg-black/30 px-3 py-2.5">
                  <Cpu className="w-4 h-4 text-white/35" />
                  <span className="text-white/75 flex-1">{String(name)}</span>
                  <span className="text-white/35 font-mono">{String(size)}</span>
                  <span
                    className={`rounded-md px-2 py-0.5 text-[11px] border ${
                      ok
                        ? "bg-emerald-500/10 border-emerald-500/25 text-emerald-300"
                        : "bg-white/[0.04] border-white/10 text-white/60"
                    }`}
                  >
                    {String(st)}
                  </span>
                </div>
              ))}
            </div>
          }
        />
      </section>

      {/* Feature grid */}
      <section className="max-w-6xl mx-auto px-4 sm:px-6 pt-20 pb-24">
        <h2 className="text-4xl sm:text-6xl font-semibold tracking-[-0.035em] leading-[1.04] text-center mb-5 max-w-3xl mx-auto">Editor, terminal and agent in one app</h2>
        <p className="text-lg sm:text-xl text-[#a1a1a6] text-center mb-14 max-w-xl mx-auto">
          Nothing to configure and no plugins to install. Open a folder and start.
        </p>
        <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-5">
          {GRID_FEATURES.map(({ icon: Icon, title, desc }) => (
            <div key={title} className="rounded-[28px] bg-[#101012] p-8">
              <Icon className="w-7 h-7 text-[#f5f5f7] mb-6" strokeWidth={1.6} />
              <h3 className="text-[21px] font-semibold tracking-[-0.01em] leading-snug mb-2">{title}</h3>
              <p className="text-[15px] text-[#a1a1a6] leading-[1.5]">{desc}</p>
            </div>
          ))}
        </div>
      </section>

      {/* How it works */}
      <section className="max-w-5xl mx-auto px-6 pb-28">
        <div className="grid md:grid-cols-3 gap-10">
          {[
            { n: "1", t: "Download", d: "Get the free Mac app and open a project folder." },
            { n: "2", t: "Ask", d: "Type what you want, or drop a screenshot of the UI." },
            { n: "3", t: "Review and run", d: "Accept the diffs you want, then run the project in the built-in terminal." },
          ].map(({ n, t, d }) => (
            <div key={n} className="border-t border-white/15 pt-6">
              <p className="text-[64px] font-semibold tracking-[-0.04em] leading-none text-white/25 mb-5">{n}</p>
              <h3 className="text-[24px] font-semibold tracking-[-0.015em] mb-2">{t}</h3>
              <p className="text-[17px] text-[#a1a1a6] leading-[1.45]">{d}</p>
            </div>
          ))}
        </div>
      </section>

      {/* Pricing */}
      <section id="pricing" className="max-w-4xl mx-auto px-6 pb-24 scroll-mt-20">
        <h2 className="text-4xl sm:text-6xl font-semibold tracking-[-0.035em] text-center mb-5">The app is free</h2>
        <p className="text-lg sm:text-xl text-[#a1a1a6] text-center mb-14 max-w-xl mx-auto">
          Local models cost nothing. Pay only if you want more cloud AI.
        </p>
        <div className="grid sm:grid-cols-2 gap-5">
          <div className="rounded-[28px] bg-[#101012] p-8 sm:p-10 flex flex-col">
            <p className="text-[17px] font-semibold text-[#a1a1a6] mb-3">Hobby</p>
            <p className="text-[56px] font-semibold tracking-[-0.03em] leading-none mb-2">$0</p>
            <p className="text-[15px] text-[#86868b] mb-7">Free forever</p>
            <ul className="space-y-3 text-[15px] text-[#f5f5f7]/80 mb-9 flex-1">
              {[
                "Full Mac IDE",
                "Unlimited Free · Local models",
                "Limited cloud AI (about 10 messages / 5 hours)",
                "Terminal, Run, Git clone, SSH",
              ].map((t) => (
                <li key={t} className="flex gap-2.5">
                  <Check className="w-4 h-4 text-white/40 shrink-0 mt-0.5" />
                  {t}
                </li>
              ))}
            </ul>
            <a
              href={MAC_DOWNLOAD}
              onClick={onDownload}
              className="inline-flex w-full items-center justify-center rounded-full bg-[#2a2a2d] py-3 text-[15px] font-medium hover:bg-[#333336] transition-colors"
            >
              Download free
            </a>
          </div>
          <div className="rounded-[28px] bg-[#161618] ring-1 ring-white/15 p-8 sm:p-10 flex flex-col">
            <p className="text-[17px] font-semibold text-violet-400 mb-3">Pro</p>
            <p className="text-[56px] font-semibold tracking-[-0.03em] leading-none mb-2">
              $9.99<span className="text-lg font-medium text-[#86868b] tracking-normal"> /month</span>
            </p>
            <p className="text-[15px] text-[#86868b] mb-7">or $79.99 a year. Pay with PayPal, cancel anytime.</p>
            <ul className="space-y-3 text-[15px] text-[#f5f5f7]/90 mb-9 flex-1">
              {[
                "Everything in Hobby",
                "Unlimited cloud AI messages*",
                "Full tatAI Brain agent usage",
                "Orion reasoning model",
                "Same Pro on the web and in the IDE",
              ].map((t) => (
                <li key={t} className="flex gap-2.5">
                  <Check className="w-4 h-4 text-violet-400 shrink-0 mt-0.5" />
                  {t}
                </li>
              ))}
            </ul>
            <Link
              href="/upgrade"
              className="inline-flex w-full items-center justify-center rounded-full bg-[#f5f5f7] text-black py-3 text-[15px] font-medium hover:bg-white transition-colors"
            >
              Get Pro
            </Link>
          </div>
        </div>
        <p className="text-xs text-[#86868b] text-center mt-6">
          *Fair use applies. The <Link href="/upgrade" className="underline">upgrade page</Link> and{" "}
          <Link href="/terms" className="underline">Terms</Link> control final prices and limits.
        </p>
      </section>

      {/* Install */}
      <section id="install" className="max-w-4xl mx-auto px-6 pb-24 scroll-mt-20">
        <div className="rounded-[28px] bg-[#101012] p-8 sm:p-10">
          <h2 className="text-[28px] sm:text-[34px] font-semibold tracking-[-0.02em] mb-2">Install in 30 seconds</h2>
          <p className="text-[17px] text-[#a1a1a6] mb-7">
            We&apos;re not Apple-notarized yet, so macOS may show “Not Opened”. Do this once:
          </p>
          <div className="grid sm:grid-cols-3 gap-3 text-sm">
            {[
              ["Unzip & drag", "Move tatAI Code IDE.app into Applications."],
              ["Run the helper", "Double-click Open-tatAI-Code-IDE.command from the ZIP."],
              ["Still blocked?", "System Settings → Privacy & Security → Open Anyway."],
            ].map(([t, d], i) => (
              <div key={t} className="rounded-2xl bg-black/50 p-5">
                <p className="text-xs text-[#86868b] mb-1.5">Step {i + 1}</p>
                <p className="font-semibold mb-1">{t}</p>
                <p className="text-white/50 text-[13px]">{d}</p>
              </div>
            ))}
          </div>
          <p className="mt-6 text-xs text-[#86868b]">
            Terminal alternative:{" "}
            <code className="text-violet-300">xattr -cr &quot;/Applications/tatAI Code IDE.app&quot; &amp;&amp; open &quot;/Applications/tatAI Code IDE.app&quot;</code>
          </p>
        </div>
      </section>

      {/* FAQ */}
      <section id="faq" className="max-w-3xl mx-auto px-6 pb-24 scroll-mt-20">
        <h2 className="text-4xl sm:text-6xl font-semibold tracking-[-0.035em] text-center mb-12">Questions</h2>
        <div className="divide-y divide-white/[0.12] border-y border-white/[0.12]">
          {FAQ.map(({ q, a }) => (
            <details key={q} className="group py-6">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-4 text-[19px] font-semibold tracking-[-0.01em] text-[#f5f5f7] [&::-webkit-details-marker]:hidden">
                {q}
                <ChevronDown className="w-5 h-5 text-[#86868b] transition-transform group-open:rotate-180 shrink-0" />
              </summary>
              <p className="mt-4 text-[17px] text-[#a1a1a6] leading-[1.5] max-w-2xl">{a}</p>
            </details>
          ))}
        </div>
      </section>

      {/* Final CTA */}
      <section className="max-w-4xl mx-auto px-6 pt-10 pb-32 text-center">
        <h2 className="text-[44px] sm:text-[72px] font-semibold tracking-[-0.04em] leading-[1.02] mb-6">
          Open a project. Ask for your first change.
        </h2>
        <p className="text-xl text-[#a1a1a6] mb-9 max-w-xl mx-auto leading-[1.4]">
          The download is free and local models cost nothing. Upgrade only if you want more cloud AI.
        </p>
        <a
          href={MAC_DOWNLOAD}
          onClick={onDownload}
          className="inline-flex items-center gap-2.5 px-6 py-3 rounded-full bg-[#f5f5f7] text-black font-medium text-[17px] hover:bg-white transition-colors"
        >
          <Download className="w-4 h-4" /> Download for Mac
        </a>
        <p className="mt-4 text-xs text-[#86868b]">Version {APP_VERSION}. Apple Silicon and Intel, macOS 11 or later.</p>
      </section>

      {/* Footer */}
      <footer className="bg-[#101012] text-[#86868b]">
        <div className="max-w-5xl mx-auto px-6 py-12 grid sm:grid-cols-4 gap-8 text-xs">
          <div>
            <div className="flex items-center gap-2 mb-3">
              <TataILogo className="w-5 h-5" />
              <span className="font-semibold text-[#f5f5f7]">tatAI Code IDE</span>
            </div>
            <p className="text-xs leading-relaxed">
              © {new Date().getFullYear()} tatadev LLC. tatAI uses modern AI model providers under our brand names;
              we don&apos;t claim to have trained the base models.
            </p>
          </div>
          <div>
            <p className="text-[#f5f5f7] font-semibold mb-3">Product</p>
            <ul className="space-y-2.5">
              <li><a href="#features" className="hover:text-white">Features</a></li>
              <li><a href="#pricing" className="hover:text-white">Pricing</a></li>
            </ul>
          </div>
          <div>
            <p className="text-[#f5f5f7] font-semibold mb-3">Resources</p>
            <ul className="space-y-2.5">
              <li><a href="#install" className="hover:text-white">Install help</a></li>
              <li><a href="#faq" className="hover:text-white">FAQ</a></li>
              <li><Link href="/" className="hover:text-white">tatai.cloud</Link></li>
            </ul>
          </div>
          <div>
            <p className="text-[#f5f5f7] font-semibold mb-3">Company</p>
            <ul className="space-y-2.5">
              <li><Link href="/about" className="hover:text-white">About</Link></li>
              <li><Link href="/terms" className="hover:text-white">Terms</Link></li>
              <li><Link href="/privacy" className="hover:text-white">Privacy</Link></li>
              <li><Link href="/contact" className="hover:text-white">Contact</Link></li>
            </ul>
          </div>
        </div>
      </footer>
    </div>
  );
}
