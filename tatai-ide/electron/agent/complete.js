/**
 * Inline code completion for the editor.
 * Cloud: tatai.cloud /api/agent/complete (needs a signed-in user).
 * Local: Ollama fill-in-the-middle, which runs on this machine and costs nothing.
 *
 * Only the newest request matters while someone is typing, so starting a new
 * one cancels the one before it.
 */
const { OLLAMA_BASE, DEFAULT_LOCAL_MODEL } = require("./ollama");

const API_BASE = process.env.TATAI_API_BASE || "https://www.tatai.cloud";
const MAX_PREFIX_CHARS = 6000;
const MAX_SUFFIX_CHARS = 2000;
const MAX_LINES = 12;
const MAX_CHARS = 800;

/** @type {AbortController | null} */
let inFlight = null;

/** Same rules as src/lib/complete.ts on the server. */
function cleanCompletion(raw, prefix, suffix) {
  let text = String(raw ?? "").replace(/\r\n/g, "\n");
  const fence = text.match(/^\s*```[\w+-]*\n([\s\S]*?)\n?```\s*$/);
  if (fence) text = fence[1];
  text = text.replace(/<CURSOR>/g, "");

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

  const nl = suffix.indexOf("\n");
  const lineSuffix = suffix.slice(0, nl === -1 ? suffix.length : nl).trim();
  if (lineSuffix && text.trimEnd().endsWith(lineSuffix)) text = text.trimEnd().slice(0, -lineSuffix.length);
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

/**
 * @param {{ prefix: string, suffix: string, language?: string, path?: string, token?: string, provider?: string, model?: string }} req
 * @returns {Promise<{ ok: boolean, completion?: string, error?: string }>}
 */
async function requestCompletion(req) {
  const prefix = String(req?.prefix ?? "").slice(-MAX_PREFIX_CHARS);
  const suffix = String(req?.suffix ?? "").slice(0, MAX_SUFFIX_CHARS);
  if (prefix.trim().length < 3) return { ok: true, completion: "" };

  inFlight?.abort();
  const ctrl = new AbortController();
  inFlight = ctrl;
  const timer = setTimeout(() => ctrl.abort(), 15000);

  try {
    const local = req.provider === "ollama" || req.provider === "local";
    if (local) {
      const res = await fetch(`${OLLAMA_BASE}/api/generate`, {
        method: "POST",
        signal: ctrl.signal,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model: req.model || DEFAULT_LOCAL_MODEL,
          prompt: prefix,
          suffix,
          stream: false,
          options: { temperature: 0, num_predict: 120, stop: ["\n\n\n"] },
        }),
      });
      if (!res.ok) return { ok: false, error: `ollama_http_${res.status}` };
      const data = await res.json();
      return { ok: true, completion: cleanCompletion(data.response || "", prefix, suffix) };
    }

    if (!req.token) return { ok: false, error: "login_required" };
    const res = await fetch(`${API_BASE}/api/agent/complete`, {
      method: "POST",
      signal: ctrl.signal,
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${req.token}`,
        "X-TatAI-Client": "desktop-ide",
      },
      body: JSON.stringify({ prefix, suffix, language: req.language, path: req.path }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      return { ok: false, error: err?.code || err?.error || `http_${res.status}` };
    }
    const data = await res.json();
    // Cleaned on the server already; cleaning again is harmless and covers older servers.
    return { ok: true, completion: cleanCompletion(data.completion || "", prefix, suffix) };
  } catch (e) {
    return { ok: false, error: ctrl.signal.aborted ? "cancelled" : "network_error" };
  } finally {
    clearTimeout(timer);
    if (inFlight === ctrl) inFlight = null;
  }
}

module.exports = { requestCompletion, cleanCompletion };
