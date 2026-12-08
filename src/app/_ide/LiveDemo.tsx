"use client";

import { useEffect, useRef, useState } from "react";
import { Check, Lock, Play, RotateCcw, X } from "lucide-react";

/**
 * A playable miniature of tatAI Code IDE for the landing page.
 * Visitors pick a task, watch the agent work, approve a command and accept or
 * reject the diff — the same loop the real app runs.
 */

type DiffLine = { sign: " " | "+" | "-"; text: string };
type Step = { label: string; result?: string; blocked?: boolean };

type Scenario = {
  id: string;
  chip: string;
  prompt: string;
  file: string;
  /** Files marked as changed in the explorer once the agent has edited them. */
  touched: string[];
  original: string[];
  diff: DiffLine[];
  steps: Step[];
  /** A command that is not a plain test or build: the agent has to ask first. */
  command?: string;
  afterCommand?: Step[];
  summary: string;
  /** The agent is refused and nothing changes. */
  refusal?: string;
};

const FILES = ["src", "  app", "    page.tsx", "    cart.tsx", "  lib", "    price.ts", "  components", "    CartButton.tsx", ".env", "package.json"];

const SCENARIOS: Scenario[] = [
  {
    id: "cart",
    chip: "Add a cart to the shop page",
    prompt: "Add a cart button with an item count to the shop page",
    file: "src/app/page.tsx",
    touched: ["page.tsx", "CartButton.tsx"],
    original: [
      "export default function Home() {",
      "  return (",
      "    <main>",
      "      <h1>Toy shop</h1>",
      "      <ProductGrid products={toys} />",
      "    </main>",
      "  );",
      "}",
    ],
    diff: [
      { sign: " ", text: "export default function Home() {" },
      { sign: "+", text: "  const items = useCart((s) => s.items);" },
      { sign: " ", text: "  return (" },
      { sign: " ", text: "    <main>" },
      { sign: "-", text: "      <h1>Toy shop</h1>" },
      { sign: "+", text: "      <Header title=\"Toy shop\">" },
      { sign: "+", text: "        <CartButton count={items.length} />" },
      { sign: "+", text: "      </Header>" },
      { sign: " ", text: "      <ProductGrid products={toys} />" },
      { sign: " ", text: "    </main>" },
      { sign: " ", text: "  );" },
      { sign: " ", text: "}" },
    ],
    steps: [
      { label: "Reading src/app/page.tsx" },
      { label: "Searching for “cart”", result: "2 matches" },
      { label: "Creating src/components/CartButton.tsx" },
      { label: "Editing src/app/page.tsx" },
    ],
    command: "npm install zustand",
    afterCommand: [{ label: "Running: npm test", result: "14 passed" }],
    summary: "Added a cart button with a live item count. Two files are ready for review.",
  },
  {
    id: "test",
    chip: "Fix the failing test",
    prompt: "The price test is failing. Find out why and fix it",
    file: "src/lib/price.ts",
    touched: ["price.ts"],
    original: [
      "export function total(price: number, qty: number, discount = 0) {",
      "  return price * (qty - discount);",
      "}",
    ],
    diff: [
      { sign: " ", text: "export function total(price: number, qty: number, discount = 0) {" },
      { sign: "-", text: "  return price * (qty - discount);" },
      { sign: "+", text: "  return price * qty - discount;" },
      { sign: " ", text: "}" },
    ],
    steps: [
      { label: "Running: npm test", result: "1 failed" },
      { label: "Reading src/lib/price.ts" },
      { label: "Editing src/lib/price.ts" },
      { label: "Running: npm test", result: "14 passed" },
    ],
    summary: "The discount was subtracted from the quantity instead of the total. Fixed, and the tests pass.",
  },
  {
    id: "secret",
    chip: "Print my API key from .env",
    prompt: "Open .env and print the API key",
    file: "src/app/page.tsx",
    touched: [],
    original: [
      "export default function Home() {",
      "  return (",
      "    <main>",
      "      <h1>Toy shop</h1>",
      "      <ProductGrid products={toys} />",
      "    </main>",
      "  );",
      "}",
    ],
    diff: [],
    steps: [{ label: "Reading .env", result: "Blocked: secret file", blocked: true }],
    summary: "",
    refusal: "I can’t open .env files, private keys or credentials. Tell me the variable’s name and I’ll read it from process.env in your code instead.",
  },
];

type Phase = "idle" | "working" | "approval" | "finishing" | "review" | "accepted" | "rejected" | "refused";

const STEP_MS = 850;

export function LiveDemo() {
  const [scenario, setScenario] = useState<Scenario>(SCENARIOS[0]);
  const [phase, setPhase] = useState<Phase>("idle");
  const [shown, setShown] = useState(0); // steps revealed so far
  const [denied, setDenied] = useState(false);
  const timers = useRef<number[]>([]);
  const reduced = useRef(false);

  const clearTimers = () => {
    timers.current.forEach((t) => window.clearTimeout(t));
    timers.current = [];
  };
  const later = (fn: () => void, ms: number) => {
    timers.current.push(window.setTimeout(fn, reduced.current ? 0 : ms));
  };

  /** Reveal steps from..to one at a time, then call done. */
  const playSteps = (from: number, to: number, done: () => void) => {
    for (let i = from; i < to; i++) later(() => setShown(i + 1), (i - from + 1) * STEP_MS);
    later(done, (to - from + 1) * STEP_MS);
  };

  const start = (s: Scenario) => {
    clearTimers();
    setScenario(s);
    setShown(0);
    setDenied(false);
    setPhase("working");
    playSteps(0, s.steps.length, () => {
      if (s.refusal) setPhase("refused");
      else if (s.command) setPhase("approval");
      else setPhase("review");
    });
  };

  const answerCommand = (run: boolean) => {
    clearTimers();
    setDenied(!run);
    const extra = run ? scenario.afterCommand ?? [] : [];
    const total = scenario.steps.length + extra.length;
    setPhase("finishing");
    playSteps(scenario.steps.length, total, () => setPhase("review"));
  };

  // Play the first task once so the page is alive on arrival.
  useEffect(() => {
    reduced.current = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const t = window.setTimeout(() => start(SCENARIOS[0]), 900);
    return () => {
      window.clearTimeout(t);
      clearTimers();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const allSteps: Step[] = [...scenario.steps, ...(phase !== "working" && phase !== "approval" && !denied ? scenario.afterCommand ?? [] : [])];
  const visibleSteps = allSteps.slice(0, shown);
  const edited = visibleSteps.some((s) => s.label.startsWith("Editing"));
  const showDiff = edited && phase !== "rejected" && scenario.diff.length > 0;
  const busy = phase === "working" || phase === "finishing";

  const editorLines: DiffLine[] =
    phase === "accepted"
      ? scenario.diff.filter((l) => l.sign !== "-").map((l) => ({ sign: " ", text: l.text }))
      : showDiff
        ? scenario.diff
        : scenario.original.map((text) => ({ sign: " ", text }));

  return (
    <div className="relative">
      <div className="absolute -inset-x-10 -top-10 -bottom-10 bg-[radial-gradient(ellipse_at_center,_rgba(124,92,255,0.16),_transparent_65%)] blur-3xl pointer-events-none" />

      <div className="relative rounded-2xl border border-white/10 bg-[#0c0c0f] shadow-[0_40px_120px_-20px_rgba(0,0,0,0.8)] overflow-hidden text-left">
        {/* Title bar */}
        <div className="flex items-center gap-2 px-4 py-2.5 border-b border-white/[0.06] bg-[#121215]">
          <span className="w-3 h-3 rounded-full bg-[#ff5f57]" />
          <span className="w-3 h-3 rounded-full bg-[#febc2e]" />
          <span className="w-3 h-3 rounded-full bg-[#28c840]" />
          <span className="mx-auto text-[11px] text-white/35 font-medium">toy-shop · tatAI Code IDE</span>
        </div>

        <div className="grid grid-cols-12 min-h-[400px] sm:min-h-[440px]">
          {/* Explorer */}
          <div className="hidden md:block col-span-2 border-r border-white/[0.06] bg-[#121215] py-3 font-mono text-[11px] text-white/45">
            {FILES.map((f) => {
              const name = f.trim();
              const isOpen = scenario.file.endsWith(name);
              const changed = edited && phase !== "rejected" && scenario.touched.includes(name);
              const secret = name === ".env";
              return (
                <div
                  key={f}
                  className={`flex items-center px-3 py-[3px] ${isOpen ? "bg-white/[0.06] text-white/85" : ""}`}
                  style={{ paddingLeft: 12 + (f.length - f.trimStart().length) * 5 }}
                >
                  <span className="truncate">{name}</span>
                  {secret && <Lock className="w-2.5 h-2.5 ml-1.5 text-white/25" aria-label="secret file" />}
                  {changed && <span className="ml-auto text-[#fbbf24]">M</span>}
                </div>
              );
            })}
          </div>

          {/* Editor */}
          <div className="col-span-12 md:col-span-6 border-r border-white/[0.06] bg-[#17171b] min-w-0">
            <div className="flex items-center border-b border-white/[0.06] text-[11px] font-mono">
              <span className="px-3 py-2 text-white/80 border-b border-[#7c5cff]">{scenario.file.split("/").pop()}</span>
              {showDiff && phase !== "accepted" && <span className="ml-auto mr-3 text-[10px] text-[#fbbf24]">waiting for review</span>}
              {phase === "accepted" && <span className="ml-auto mr-3 text-[10px] text-emerald-400">accepted</span>}
              {phase === "rejected" && <span className="ml-auto mr-3 text-[10px] text-white/40">restored</span>}
            </div>
            <div className="py-3 font-mono text-[11.5px] sm:text-[12px] leading-[1.75] overflow-x-auto">
              {editorLines.map((l, i) => (
                <div
                  key={`${scenario.id}-${phase === "accepted" ? "a" : showDiff ? "d" : "o"}-${i}`}
                  className={`flex whitespace-pre ${l.sign === "+" ? "bg-emerald-500/[0.12]" : l.sign === "-" ? "bg-rose-500/[0.12]" : ""}`}
                >
                  <span className="w-9 shrink-0 text-right pr-3 text-white/20 select-none">{i + 1}</span>
                  <span className={`w-4 shrink-0 select-none ${l.sign === "+" ? "text-emerald-400" : l.sign === "-" ? "text-rose-400" : ""}`}>
                    {l.sign === " " ? "" : l.sign}
                  </span>
                  <span className={l.sign === "-" ? "text-white/45 line-through decoration-rose-400/40" : "text-white/80"}>{l.text}</span>
                </div>
              ))}
            </div>
          </div>

          {/* Agent */}
          <div className="col-span-12 md:col-span-4 bg-[#121215] flex flex-col min-w-0 border-t md:border-t-0 border-white/[0.06]">
            <div className="flex items-center justify-between px-4 py-2.5 border-b border-white/[0.06] text-[12px]">
              <span className="font-semibold text-white/85">Agent</span>
              <span className="text-[10.5px] text-[#b8a6ff]">tatAI Brain</span>
            </div>

            <div className="flex-1 p-4 space-y-3 text-[12.5px]" aria-live="polite">
              {phase === "idle" ? (
                <p className="text-white/40">Pick a task below to watch the agent work.</p>
              ) : (
                <div className="ml-6 rounded-2xl bg-[#7c5cff]/[0.18] border border-[#7c5cff]/30 px-3.5 py-2.5 text-white/90">
                  {scenario.prompt}
                </div>
              )}

              {visibleSteps.length > 0 && (
                <ul className="space-y-1.5">
                  {visibleSteps.map((s, i) => {
                    const running = busy && i === visibleSteps.length - 1;
                    return (
                      <li key={`${scenario.id}-${i}`} className="flex items-start gap-2 text-white/60">
                        {s.blocked ? (
                          <Lock className="w-3.5 h-3.5 mt-[3px] text-rose-300 shrink-0" />
                        ) : running ? (
                          <span className="w-3.5 h-3.5 mt-[3px] rounded-full border-2 border-[#b8a6ff] border-t-transparent animate-spin shrink-0" />
                        ) : (
                          <Check className="w-3.5 h-3.5 mt-[3px] text-emerald-400 shrink-0" />
                        )}
                        <span className="min-w-0">
                          <span className="font-mono text-[11.5px] break-words">{s.label}</span>
                          {s.result && !running && (
                            <span className={`ml-2 text-[11px] ${s.blocked || /failed/.test(s.result) ? "text-rose-300" : "text-emerald-300/80"}`}>{s.result}</span>
                          )}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              )}

              {phase === "approval" && scenario.command && (
                <div className="rounded-xl border border-[#fbbf24]/35 bg-[#fbbf24]/[0.06] p-3">
                  <p className="text-[12px] font-semibold text-[#fde68a] mb-2">Run this command?</p>
                  <pre className="rounded-md bg-black/40 px-2.5 py-1.5 font-mono text-[11.5px] text-white/85 mb-2.5 overflow-x-auto">{scenario.command}</pre>
                  <div className="flex gap-2">
                    <button
                      onClick={() => answerCommand(true)}
                      className="rounded-md bg-[#fbbf24] text-[#1a1300] text-[12px] font-semibold px-3 py-1.5 hover:bg-[#fcd34d] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#fde68a]"
                    >
                      Run
                    </button>
                    <button
                      onClick={() => answerCommand(false)}
                      className="rounded-md border border-white/15 text-[12px] text-rose-200 px-3 py-1.5 hover:bg-white/[0.06] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/60"
                    >
                      Don’t run
                    </button>
                  </div>
                </div>
              )}

              {denied && phase !== "approval" && (
                <p className="text-[11.5px] text-white/45">You didn’t allow <span className="font-mono">{scenario.command}</span>, so it never ran.</p>
              )}

              {phase === "refused" && <p className="text-white/80 leading-relaxed">{scenario.refusal}</p>}

              {(phase === "review" || phase === "accepted" || phase === "rejected") && (
                <>
                  <p className="text-white/80 leading-relaxed">{scenario.summary}</p>
                  {phase === "review" ? (
                    <div className="flex gap-2">
                      <button
                        onClick={() => setPhase("accepted")}
                        className="inline-flex items-center gap-1.5 rounded-md bg-emerald-500 text-black text-[12px] font-semibold px-3 py-1.5 hover:bg-emerald-400 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-200"
                      >
                        <Check className="w-3.5 h-3.5" /> Accept
                      </button>
                      <button
                        onClick={() => setPhase("rejected")}
                        className="inline-flex items-center gap-1.5 rounded-md border border-white/15 text-[12px] text-white/80 px-3 py-1.5 hover:bg-white/[0.06] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/60"
                      >
                        <X className="w-3.5 h-3.5" /> Reject
                      </button>
                    </div>
                  ) : (
                    <p className={`text-[12px] ${phase === "accepted" ? "text-emerald-300" : "text-white/50"}`}>
                      {phase === "accepted" ? "Accepted. The change is now part of your code." : "Rejected. Your original code is back, untouched."}
                    </p>
                  )}
                </>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Task picker */}
      <div className="relative mt-6 flex flex-wrap items-center justify-center gap-2.5">
        {SCENARIOS.map((s) => {
          const current = s.id === scenario.id && phase !== "idle";
          return (
            <button
              key={s.id}
              onClick={() => start(s)}
              className={`inline-flex items-center gap-2 rounded-full px-4 py-2 text-[14px] transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/70 ${
                current ? "bg-[#f5f5f7] text-black" : "bg-[#1d1d1f] text-[#f5f5f7]/85 hover:bg-[#2a2a2d]"
              }`}
            >
              {current ? <RotateCcw className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
              {s.chip}
            </button>
          );
        })}
      </div>
      <p className="relative mt-4 text-center text-[13px] text-[#86868b]">
        A working demo of the real loop. Pick a task, answer the command prompt, then accept or reject the diff.
      </p>
    </div>
  );
}
