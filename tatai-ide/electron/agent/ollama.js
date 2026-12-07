/**
 * Local free models via Ollama (http://127.0.0.1:11434).
 * $0 API cost — runs on the user's machine.
 */

const OLLAMA_BASE = process.env.TATAI_OLLAMA_URL || "http://127.0.0.1:11434";

/** Curated free models we offer in the IDE. */
const FREE_LOCAL_MODELS = [
  { id: "qwen2.5-coder:7b", label: "Qwen Coder 7B", size: "~4.7 GB", coding: true, recommended: true },
  { id: "glm4:9b", label: "GLM-4 9B", size: "~5.5 GB", coding: true },
  { id: "glm-4.7-flash", label: "GLM-4.7 Flash", size: "~19 GB", coding: true },
  { id: "llama3.2:3b", label: "Llama 3.2 3B", size: "~2 GB", coding: false },
  { id: "codellama:7b", label: "Code Llama 7B", size: "~3.8 GB", coding: true },
  { id: "deepseek-coder-v2:16b", label: "DeepSeek Coder V2", size: "~8.9 GB", coding: true },
  { id: "mistral:7b", label: "Mistral 7B", size: "~4.1 GB", coding: false },
  { id: "phi3:mini", label: "Phi-3 Mini", size: "~2.3 GB", coding: false },
  { id: "gemma2:9b", label: "Gemma 2 9B", size: "~5.4 GB", coding: false },
  { id: "qwen2.5:7b", label: "Qwen 2.5 7B", size: "~4.7 GB", coding: false },
];

const DEFAULT_LOCAL_MODEL = "qwen2.5-coder:7b";

async function ollamaFetch(path, opts = {}) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), opts.timeoutMs || 120_000);
  try {
    const res = await fetch(`${OLLAMA_BASE}${path}`, {
      ...opts,
      signal: ctrl.signal,
      headers: {
        "Content-Type": "application/json",
        ...(opts.headers || {}),
      },
    });
    return res;
  } finally {
    clearTimeout(t);
  }
}

async function getOllamaStatus() {
  try {
    const res = await ollamaFetch("/api/tags", { method: "GET", timeoutMs: 4000 });
    if (!res.ok) {
      return { ok: false, running: false, error: `ollama_http_${res.status}`, models: [], catalog: FREE_LOCAL_MODELS };
    }
    const data = await res.json();
    const installed = (data.models || []).map((m) => ({
      name: m.name,
      size: m.size,
      modifiedAt: m.modified_at,
    }));
    const installedNames = new Set(installed.map((m) => m.name));
    // also match without tag variants (model:latest)
    const has = (id) =>
      installedNames.has(id) ||
      installedNames.has(`${id.split(":")[0]}:latest`) ||
      [...installedNames].some((n) => n === id || n.startsWith(`${id.split(":")[0]}:`));

    const catalog = FREE_LOCAL_MODELS.map((m) => ({
      ...m,
      installed: has(m.id),
    }));

    return {
      ok: true,
      running: true,
      baseUrl: OLLAMA_BASE,
      models: installed,
      catalog,
      defaultModel: DEFAULT_LOCAL_MODEL,
    };
  } catch (e) {
    return {
      ok: false,
      running: false,
      error: e?.name === "AbortError" ? "ollama_timeout" : "ollama_not_running",
      message: "Install Ollama from https://ollama.com then click Pull on a free model.",
      models: [],
      catalog: FREE_LOCAL_MODELS.map((m) => ({ ...m, installed: false })),
      defaultModel: DEFAULT_LOCAL_MODEL,
      baseUrl: OLLAMA_BASE,
    };
  }
}

/** Pull a model (blocking until done). */
async function pullOllamaModel(modelId, onProgress) {
  const id = modelId || DEFAULT_LOCAL_MODEL;
  const res = await ollamaFetch("/api/pull", {
    method: "POST",
    body: JSON.stringify({ name: id, stream: true }),
    timeoutMs: 3_600_000,
  });
  if (!res.ok) {
    const t = await res.text().catch(() => "");
    return { ok: false, error: `pull_failed_${res.status}`, message: t.slice(0, 300) };
  }

  const reader = res.body?.getReader?.();
  if (!reader) {
    // non-streaming fallback
    await res.text();
    return { ok: true, model: id };
  }

  const dec = new TextDecoder();
  let buf = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    const lines = buf.split("\n");
    buf = lines.pop() || "";
    for (const line of lines) {
      if (!line.trim()) continue;
      try {
        const j = JSON.parse(line);
        onProgress?.(j);
        if (j.error) return { ok: false, error: "pull_error", message: String(j.error) };
      } catch { /* */ }
    }
  }
  return { ok: true, model: id };
}

/**
 * OpenAI-style tools → Ollama tools (same shape works on recent Ollama).
 */
function toOllamaTools(toolDefs) {
  return (toolDefs || []).map((t) => ({
    type: "function",
    function: t.function || t,
  }));
}

/**
 * Normalize Ollama chat message → OpenAI-like assistant message with tool_calls.
 */
function normalizeAssistant(msg) {
  if (!msg) return null;
  const toolCalls = (msg.tool_calls || []).map((tc, i) => {
    const fn = tc.function || tc;
    let args = fn.arguments;
    if (typeof args === "object") args = JSON.stringify(args || {});
    return {
      id: tc.id || `call_${i}_${Date.now()}`,
      type: "function",
      function: {
        name: fn.name,
        arguments: typeof args === "string" ? args : "{}",
      },
    };
  });
  return {
    role: "assistant",
    content: msg.content || "",
    ...(toolCalls.length ? { tool_calls: toolCalls } : {}),
  };
}

/**
 * Convert our message list to Ollama format (tool results as role:tool).
 */
function toOllamaMessages(messages) {
  return messages.map((m) => {
    if (m.role === "tool") {
      return {
        role: "tool",
        content: typeof m.content === "string" ? m.content : JSON.stringify(m.content),
      };
    }
    if (m.role === "assistant" && m.tool_calls?.length) {
      return {
        role: "assistant",
        content: m.content || "",
        tool_calls: m.tool_calls.map((tc) => ({
          id: tc.id,
          type: "function",
          function: {
            name: tc.function?.name,
            arguments: (() => {
              try {
                return JSON.parse(tc.function?.arguments || "{}");
              } catch {
                return {};
              }
            })(),
          },
        })),
      };
    }
    // strip image parts for non-vision local models — keep text only
    if (Array.isArray(m.content)) {
      const text = m.content
        .filter((p) => p.type === "text")
        .map((p) => p.text)
        .join("\n");
      return { role: m.role, content: text || "(image attached — describe in text for local models)" };
    }
    return { role: m.role, content: m.content || "" };
  });
}

async function callOllamaStep({ messages, tools, model }) {
  const res = await ollamaFetch("/api/chat", {
    method: "POST",
    body: JSON.stringify({
      model: model || DEFAULT_LOCAL_MODEL,
      messages: toOllamaMessages(messages),
      tools: toOllamaTools(tools),
      stream: false,
      options: { temperature: 0.2 },
    }),
    timeoutMs: 300_000,
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    let errJson = {};
    try { errJson = JSON.parse(errText); } catch { /* */ }
    const msg = errJson.error || errText.slice(0, 200) || `ollama_http_${res.status}`;
    if (String(msg).toLowerCase().includes("not found")) {
      return { error: "model_not_installed", message: `Model not installed. Pull “${model}” first.` };
    }
    return { error: "ollama_error", message: String(msg) };
  }

  const data = await res.json();
  const assistant = normalizeAssistant(data.message);
  return { message: assistant };
}

module.exports = {
  FREE_LOCAL_MODELS,
  DEFAULT_LOCAL_MODEL,
  OLLAMA_BASE,
  getOllamaStatus,
  pullOllamaModel,
  callOllamaStep,
};
