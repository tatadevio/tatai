import type { Monaco } from "@monaco-editor/react";
import type { CancellationToken, Position, editor, languages } from "monaco-editor";
import type { TataIIdeBridge } from "./bridge";

/** What the provider needs to know right now; the app keeps this up to date. */
export type CompletionSettings = {
  enabled: boolean;
  /** "ollama" runs on this Mac; "cloud" needs a signed-in user. null = nothing available. */
  backend: "cloud" | "ollama" | null;
  model?: string;
  getToken: () => Promise<string | undefined>;
  /** Called with a short reason when completions cannot run (shown in the status bar). */
  onProblem?: (reason: string) => void;
};

const DEBOUNCE_MS = 320;
const PREFIX_CHARS = 6000;
const SUFFIX_CHARS = 2000;


const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Grey "ghost text" suggestions as you type; Tab accepts, Esc dismisses.
 * Registered once for every language.
 */
export function registerInlineCompletions(
  monaco: Monaco,
  desktop: Pick<TataIIdeBridge, "complete">,
  settings: () => CompletionSettings,
) {
  // Monaco asks again for the same spot as the caret settles; answer those from memory.
  const cache = new Map<string, string>();
  const remember = (key: string, value: string) => {
    cache.set(key, value);
    if (cache.size > 40) cache.delete(cache.keys().next().value as string);
  };
  let pausedUntil = 0;

  const provide = async (
    model: editor.ITextModel,
    position: Position,
    _context: languages.InlineCompletionContext,
    token: CancellationToken,
  ): Promise<languages.InlineCompletions> => {
      const none = { items: [] };
      const s = settings();
      if (!s.enabled || !s.backend || !desktop.complete || Date.now() < pausedUntil) return none;

      const full = model.getValue();
      const offset = model.getOffsetAt(position);
      const prefix = full.slice(Math.max(0, offset - PREFIX_CHARS), offset);
      const suffix = full.slice(offset, offset + SUFFIX_CHARS);
      if (prefix.trim().length < 3) return none;
      // End of a finished statement: nothing useful to add on this line.
      const lineStart = prefix.slice(prefix.lastIndexOf("\n") + 1);
      if ((suffix === "" || suffix.startsWith("\n")) && /[;}]\s*$/.test(lineStart)) return none;
      // Mid-word (letters right after the caret): a suggestion here is almost always noise.
      if (/^[\w$]/.test(suffix)) return none;

      const key = `${model.uri.toString()}\u0000${prefix.slice(-400)}\u0000${suffix.slice(0, 80)}`;
      let text = cache.get(key);
      if (text === undefined) {
        await wait(DEBOUNCE_MS);
        if (token.isCancellationRequested) return none;
        const authToken = s.backend === "cloud" ? await s.getToken() : undefined;
        if (s.backend === "cloud" && !authToken) return none;
        const r = await desktop.complete({
          prefix,
          suffix,
          language: model.getLanguageId(),
          path: model.uri.path.split("/").slice(-3).join("/"),
          token: authToken,
          provider: s.backend,
          model: s.model,
        });
        if (!r.ok) {
          if (r.error === "free_limit_reached" || r.error === "rate_limited") {
            pausedUntil = Date.now() + 10 * 60 * 1000;
            s.onProblem?.(r.error === "free_limit_reached" ? "Autocomplete paused: hourly free limit reached" : "Autocomplete paused: too many requests");
          } else if (r.error === "login_required") {
            pausedUntil = Date.now() + 60 * 1000;
          }
          return none;
        }
        text = r.completion ?? "";
        remember(key, text);
      }
      if (!text || token.isCancellationRequested) return none;

      return {
        items: [{
          insertText: text,
          range: new monaco.Range(position.lineNumber, position.column, position.lineNumber, position.column),
        }],
      };
  };

  return monaco.languages.registerInlineCompletionsProvider({ pattern: "**" }, {
    provideInlineCompletions: provide,
    // Monaco renamed this hook between versions; provide both spellings.
    freeInlineCompletions() {},
    disposeInlineCompletions() {},
  } as unknown as languages.InlineCompletionsProvider);
}
