"use client";

import { useMemo, useState } from "react";
import { ArrowRight, Check, ListChecks } from "lucide-react";

/**
 * Clarifying questions as a card with clickable answers.
 *
 * The assistant writes a fenced block tagged `questions` holding JSON:
 *   {"title": "...", "questions": [{"label": "...", "hint": "...", "options": ["..."], "multi": false}]}
 * The chat renders that block with this component instead of as code. Picking
 * answers and pressing Continue sends them back as the user's next message.
 */

type Question = { label: string; hint?: string; options: string[]; multi: boolean };
type Parsed = { title: string; questions: Question[] };

// The markdown renderer puts code blocks inside <pre>; this puts the card back in the page's own typeface.
const PLAIN_TEXT = { fontFamily: "var(--font-plex), var(--font-plex-arabic), ui-sans-serif, system-ui, sans-serif" } as const;

type Draft = { picked: string[][]; typed: string[]; sent: boolean };
const drafts = new Map<string, Draft>();

const clip = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");

/** Accept only the shape we expect; anything else means "not ready" (for example, still streaming). */
export function parseQuestions(raw: string): Parsed | null {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!data || typeof data !== "object") return null;
  const list = (data as { questions?: unknown }).questions;
  if (!Array.isArray(list)) return null;
  const questions: Question[] = [];
  for (const item of list.slice(0, 6)) {
    if (!item || typeof item !== "object") continue;
    const q = item as { label?: unknown; hint?: unknown; options?: unknown; multi?: unknown };
    const label = clip(q.label, 60);
    const options = Array.isArray(q.options) ? q.options.map((o) => clip(o, 60)).filter(Boolean).slice(0, 8) : [];
    if (!label) continue;
    questions.push({ label, hint: clip(q.hint, 140) || undefined, options, multi: q.multi === true });
  }
  if (questions.length === 0) return null;
  return { title: clip((data as { title?: unknown }).title, 80) || "A few quick questions", questions };
}

/** The answers as the plain message that is sent back. */
export function formatAnswers(questions: Question[], picked: string[][], typed: string[]): string {
  const lines: string[] = [];
  questions.forEach((q, i) => {
    const parts = [...(picked[i] ?? []), ...(typed[i]?.trim() ? [typed[i].trim()] : [])];
    if (parts.length) lines.push(`${q.label}: ${parts.join(", ")}`);
  });
  return lines.join("\n");
}

export function QuestionCard({ raw, onAnswer }: { raw: string; onAnswer?: (text: string) => void }) {
  const parsed = useMemo(() => parseQuestions(raw), [raw]);
  // The chat re-creates this card whenever the page re-renders, so the answers
  // picked so far are kept outside the component, keyed by the card's content.
  const saved = drafts.get(raw);
  const [picked, setPickedState] = useState<string[][]>(saved?.picked ?? []);
  const [typed, setTypedState] = useState<string[]>(saved?.typed ?? []);
  const [sent, setSentState] = useState(saved?.sent ?? false);
  const remember = (patch: Partial<Draft>) => {
    drafts.set(raw, { picked, typed, sent, ...drafts.get(raw), ...patch });
    if (drafts.size > 50) drafts.delete(drafts.keys().next().value as string);
  };
  const setPicked = (update: (prev: string[][]) => string[][]) =>
    setPickedState((prev) => { const next = update(prev); remember({ picked: next }); return next; });
  const setTyped = (update: (prev: string[]) => string[]) =>
    setTypedState((prev) => { const next = update(prev); remember({ typed: next }); return next; });
  const setSent = (value: boolean) => { remember({ sent: value }); setSentState(value); };

  if (!parsed) {
    return (
      <div className="my-3 flex items-center gap-2 text-[13px] text-neutral-400 dark:text-white/40 whitespace-normal" role="status" style={PLAIN_TEXT}>
        <ListChecks className="w-4 h-4" />
        Preparing a few questions…
      </div>
    );
  }

  const { title, questions } = parsed;
  const interactive = !!onAnswer && !sent;
  const answers = formatAnswers(questions, picked, typed);

  const toggle = (qi: number, option: string) => {
    if (!interactive) return;
    setPicked((prev) => {
      const next = questions.map((_, i) => prev[i] ?? []);
      const current = next[qi];
      if (questions[qi].multi) {
        next[qi] = current.includes(option) ? current.filter((o) => o !== option) : [...current, option];
      } else {
        next[qi] = current.includes(option) ? [] : [option];
      }
      return next;
    });
  };

  const submit = (text: string) => {
    if (!interactive) return;
    setSent(true);
    onAnswer?.(text);
  };

  return (
    <div className="my-3 rounded-2xl border border-neutral-200 dark:border-white/[0.09] bg-neutral-50 dark:bg-white/[0.03] overflow-hidden whitespace-normal text-left" style={PLAIN_TEXT}>
      <div className="flex items-center gap-2 px-4 sm:px-5 py-3 border-b border-neutral-200 dark:border-white/[0.07] text-[13.5px] font-semibold text-neutral-800 dark:text-white/90">
        <ListChecks className="w-4 h-4 text-brand-600 dark:text-brand-400" />
        {title}
      </div>

      <div className="divide-y divide-neutral-200 dark:divide-white/[0.07]">
        {questions.map((q, qi) => (
          <fieldset key={`${qi}-${q.label}`} className="px-4 sm:px-5 py-4" disabled={!interactive}>
            <legend className="float-left w-full mb-1 text-[14px] font-semibold text-neutral-900 dark:text-white">
              {q.label}
              {q.multi && <span className="ml-2 text-[11.5px] font-normal text-neutral-400 dark:text-white/40">choose any</span>}
            </legend>
            {q.hint && <p className="clear-both text-[13px] text-neutral-500 dark:text-white/50 mb-2.5">{q.hint}</p>}
            <div className="clear-both flex flex-wrap gap-2 pt-1">
              {q.options.map((option) => {
                const on = (picked[qi] ?? []).includes(option);
                return (
                  <button
                    key={option}
                    type="button"
                    aria-pressed={on}
                    onClick={() => toggle(qi, option)}
                    className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-[13.5px] transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-500 ${
                      on
                        ? "border-brand-600 bg-brand-600 text-white dark:border-brand-400 dark:bg-brand-500/25 dark:text-white"
                        : "border-neutral-300 dark:border-white/[0.14] text-neutral-700 dark:text-white/75 enabled:hover:border-neutral-400 dark:enabled:hover:border-white/30"
                    } disabled:cursor-default ${!on && !interactive ? "opacity-50" : ""}`}
                  >
                    {on && <Check className="w-3.5 h-3.5" />}
                    {option}
                  </button>
                );
              })}
              {(interactive || typed[qi]) && (
                <input
                  type="text"
                  value={typed[qi] ?? ""}
                  onChange={(e) => setTyped((prev) => { const next = questions.map((_, i) => prev[i] ?? ""); next[qi] = e.target.value.slice(0, 200); return next; })}
                  onKeyDown={(e) => { if (e.key === "Enter" && answers) { e.preventDefault(); submit(answers); } }}
                  placeholder={q.options.length ? "Something else" : "Type your answer"}
                  aria-label={`${q.label}: your own answer`}
                  className="min-w-[150px] flex-1 rounded-lg border border-dashed border-neutral-300 dark:border-white/[0.14] bg-transparent px-3 py-1.5 text-[13.5px] text-neutral-800 dark:text-white placeholder:text-neutral-400 dark:placeholder:text-white/30 focus:outline-none focus:border-brand-500 focus:border-solid"
                />
              )}
            </div>
          </fieldset>
        ))}
      </div>

      {interactive && (
        <div className="flex items-center justify-between gap-3 px-4 sm:px-5 py-3 border-t border-neutral-200 dark:border-white/[0.07]">
          <button
            type="button"
            onClick={() => submit("Decide for me and start. Use sensible defaults.")}
            className="text-[13px] text-neutral-500 dark:text-white/50 hover:text-neutral-800 dark:hover:text-white underline-offset-2 hover:underline"
          >
            Skip, decide for me
          </button>
          <button
            type="button"
            disabled={!answers}
            onClick={() => submit(answers)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-brand-600 px-4 py-2 text-[13.5px] font-semibold text-white hover:bg-brand-700 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
          >
            Continue <ArrowRight className="w-4 h-4" />
          </button>
        </div>
      )}
    </div>
  );
}
