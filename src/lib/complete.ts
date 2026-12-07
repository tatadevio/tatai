/**
 * Inline code completion: prompt building and cleaning of the model's reply.
 * Kept free of I/O so it can be tested on its own. The desktop IDE carries the
 * same cleaning rules in tatai-ide/electron/agent/complete.js for local models.
 */

export const MAX_PREFIX_CHARS = 6000;
export const MAX_SUFFIX_CHARS = 2000;
const MAX_LINES = 12;
const MAX_CHARS = 800;

const SYSTEM = `You are a code completion engine inside an editor.
You receive a file with the marker <CURSOR> at the caret. Reply with ONLY the text to insert at the marker.

Rules:
- No explanations, no markdown, no code fences, no <CURSOR> marker.
- Never repeat text that is already before or after the marker.
- Continue exactly from the caret: keep the file's indentation, naming and style.
- Complete the current statement or block: usually one to six lines, never more than twelve.
- If the code after the marker already finishes the statement, or nothing useful can be added, reply with nothing at all.`;

export function buildCompletionMessages(input: { prefix: string; suffix: string; language?: string; path?: string }) {
  const prefix = input.prefix.slice(-MAX_PREFIX_CHARS);
  const suffix = input.suffix.slice(0, MAX_SUFFIX_CHARS);
  const header = [input.path && `File: ${input.path}`, input.language && `Language: ${input.language}`].filter(Boolean).join("\n");
  return [
    { role: "system" as const, content: SYSTEM },
    { role: "user" as const, content: `${header ? header + "\n\n" : ""}${prefix}<CURSOR>${suffix}` },
  ];
}

/** Turn a raw model reply into text that is safe to show as a ghost suggestion. */
export function cleanCompletion(raw: string, prefix: string, suffix: string): string {
  let text = String(raw ?? "").replace(/\r\n/g, "\n");

  // A fenced block despite the instructions: keep only what is inside it.
  const fence = text.match(/^\s*```[\w+-]*\n([\s\S]*?)\n?```\s*$/);
  if (fence) text = fence[1];
  text = text.replace(/<CURSOR>/g, "");

  // The model restarted the current line instead of continuing it.
  const linePrefix = prefix.slice(prefix.lastIndexOf("\n") + 1);
  const caretAtLineEnd = suffix === "" || suffix.startsWith("\n");
  // The line is already a finished statement: adding to its end only makes "a;b;".
  if (caretAtLineEnd && /[;}]\s*$/.test(linePrefix) && linePrefix.trim() && !text.startsWith("\n")) return "";
  // The caret already sits at the right indentation; don't indent a second time.
  if (linePrefix && !linePrefix.trim()) text = text.replace(/^[ \t]+/, "");
  if (linePrefix.trim()) {
    if (text.startsWith(linePrefix)) text = text.slice(linePrefix.length);
    else if (text.startsWith(linePrefix.trimStart())) text = text.slice(linePrefix.trimStart().length);
  }

  // It re-typed what already follows the caret (the classic doubled bracket).
  const lineSuffix = suffix.slice(0, suffix.indexOf("\n") === -1 ? suffix.length : suffix.indexOf("\n")).trim();
  if (lineSuffix && text.trimEnd().endsWith(lineSuffix)) {
    text = text.trimEnd().slice(0, -lineSuffix.length);
  }
  const ahead = suffix.trimStart();
  for (let k = Math.min(ahead.length, text.length); k >= 8; k--) {
    if (text.endsWith(ahead.slice(0, k))) { text = text.slice(0, -k); break; }
  }

  // Closing lines that already follow the caret (same text, same indentation),
  // such as the "}" of the function being filled in.
  const nextLines = suffix.split("\n").map((l) => l.trimEnd()).filter((l) => l.trim());
  const mine = text.split("\n").map((l) => l.trimEnd());
  let dup = 0;
  while (dup < nextLines.length && dup < mine.length - 1) {
    const tail = mine.slice(mine.length - (dup + 1));
    if (tail.every((l, i) => l === nextLines[i])) dup += 1;
    else break;
  }
  if (dup > 0) text = mine.slice(0, mine.length - dup).join("\n");

  const lines = text.split("\n");
  if (lines.length > MAX_LINES) text = lines.slice(0, MAX_LINES).join("\n");
  if (text.length > MAX_CHARS) text = text.slice(0, MAX_CHARS);
  return text.trim() ? text.replace(/\s+$/, "") : "";
}
