const { executeTool, TOOL_DEFINITIONS, clearToolLog, getToolLog } = require("./tools");
const { callOllamaStep, DEFAULT_LOCAL_MODEL } = require("./ollama");
const { listPendingEdits, beginRun } = require("./pendingEdits");
const { BRAIN, sanitizeLabel, brainLabel } = require("./brand");
const { resetCancel, isCancelled, setCommandApprover } = require("./control");

const API_BASE = process.env.TATAI_API_BASE || "https://www.tatai.cloud";
const MAX_STEPS = 28;
// Brain runs through tatai.cloud so provider keys stay on the server.
const BRAIN_SERVER_MODEL = "gpt-4o";

const SYSTEM = `You are ${BRAIN}, the coding agent inside tatAI Code IDE (Mac desktop).
You are a real software engineer agent: explore → plan → edit → test → summarize.

Rules:
- Work only inside the opened project. Use tools. Never invent paths — list_files / search_code first.
- Edit existing files with edit_file (replace one exact piece of text). Read the file first so old_string matches exactly. Use apply_patch only for small files or full rewrites, and create_file for new files.
- For files longer than a few hundred lines, read the part you need with read_file startLine/endLine.
- Create missing files when the project is empty.
- If the user attaches images (UI mock, screenshot, sketch), treat them as the source of truth and implement that UI/feature.
- After meaningful edits, run_tests when the project has tests.
- Never read secrets (.env, keys, credentials), with any tool including run_command.
- run_command: plain test/build/lint commands run at once. Any other command is shown to the user for approval, so use it sparingly and never to read or change files the file tools can handle. If a command is denied or blocked, do not retry it.
- If a tool returns an error, read it and change approach instead of repeating the same call.
- When done, stop calling tools and reply with a short summary of files changed and what to review.
- Be decisive: if the task is clear (e.g. "kids toys shop index"), scaffold a working page rather than only asking questions.`;

function stepLabelFromTool(name, args = {}) {
  // Say exactly what is being touched, so the user can follow along.
  const short = (v) => String(v || "").replace(/\s+/g, " ").slice(0, 70);
  if (name === "run_command" && args.command) return `Running: ${short(args.command)}`;
  if (name === "read_file" && args.path) return `Reading ${short(args.path)}`;
  if (name === "search_code" && args.query) return `Searching for “${short(args.query)}”`;
  if ((name === "create_file" || name === "apply_patch" || name === "edit_file" || name === "delete_file") && args.path) {
    return `${name === "create_file" ? "Creating" : name === "delete_file" ? "Deleting" : "Editing"} ${short(args.path)}`;
  }
  const map = {
    list_files: "Exploring project…",
    read_file: "Reading files…",
    search_code: "Searching code…",
    create_file: "Creating files…",
    apply_patch: "Editing files…",
    edit_file: "Editing files…",
    delete_file: "Deleting files…",
    run_command: "Running command…",
    run_tests: "Running tests…",
    git_status: "Checking git…",
    git_diff: "Reading diff…",
  };
  return map[name] || `Tool: ${name}`;
}

function isBrainProvider(provider, model) {
  return (
    provider === "tatai-max" ||
    provider === "tatai-brain" ||
    provider === "max" ||
    provider === "brain" ||
    model === "tatai-max" ||
    model === "tatai-brain" ||
    model === "composer-2.5" ||
    model === "composer-2.5-fast"
  );
}

function isLocalProvider(provider) {
  return provider === "ollama" || provider === "local" || provider === "free";
}

function buildUserContent(task, images) {
  const text =
    task ||
    (images?.length
      ? "Look at the attached image(s) and implement what they show in this project."
      : "");
  if (!images?.length) return text;

  /** @type {any[]} */
  const parts = [{ type: "text", text }];
  for (const img of images.slice(0, 6)) {
    let url = img.dataUrl || img.data || "";
    if (url && !url.startsWith("data:")) {
      url = `data:${img.mimeType || "image/png"};base64,${url}`;
    }
    if (!url) continue;
    parts.push({
      type: "image_url",
      image_url: { url },
    });
  }
  return parts;
}

async function callOpenAIStep({ messages, tools, model, token }) {
  const res = await fetch(`${API_BASE}/api/agent/step`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      "X-TatAI-Client": "desktop-ide",
    },
    body: JSON.stringify({ messages, model, tools }),
  });
  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}));
    return {
      error: errBody?.error || errBody?.code || `agent_step_http_${res.status}`,
    };
  }
  return res.json();
}

/**
 * @param {{ root: string, task: string, token?: string, model?: string, provider?: string, images?: any[], onProgress?: (p:any)=>void, approveCommand?: (command: string) => Promise<boolean|"once"|"always"> }} opts
 */
async function runAgentLoop(opts) {
  const {
    root,
    task,
    token,
    model = "gpt-4o",
    provider = "openai",
    images = [],
    onProgress,
    approveCommand,
  } = opts;

  // Edits from an earlier run that are still waiting for review are kept:
  // dropping them here would throw away the originals needed to Reject them.
  clearToolLog();
  resetCancel();
  setCommandApprover(approveCommand || null);
  beginRun();

  const emit = (p) => {
    try {
      onProgress?.({
        ...p,
        label: p.label ? sanitizeLabel(p.label) : p.label,
        summary: p.summary ? sanitizeLabel(p.summary) : p.summary,
      });
    } catch { /* */ }
  };

  const brain = isBrainProvider(provider, model);
  if (brain && !token) {
    return { ok: false, error: "login_required", message: `Sign in to use ${BRAIN}.`, log: [] };
  }

  const local = isLocalProvider(provider);
  const activeModel = local ? (model || DEFAULT_LOCAL_MODEL) : brain ? BRAIN_SERVER_MODEL : model;
  const providerName = local ? "ollama" : "openai";

  emit({
    phase: "start",
    label: local ? `Local · ${activeModel}` : "Analyzing project…",
    step: 0,
  });

  /** @type {any[]} */
  const messages = [
    { role: "system", content: SYSTEM },
    { role: "user", content: buildUserContent(task, images) },
  ];

  for (let step = 1; step <= MAX_STEPS; step++) {
    if (isCancelled()) {
      emit({ phase: "error", label: "Stopped", step });
      return {
        ok: false,
        error: "cancelled",
        message: "Agent stopped",
        log: getToolLog(),
        messages,
        edits: listPendingEdits(),
      };
    }
    emit({
      phase: "think",
      label: local ? `Local thinking… (${activeModel})` : brainLabel("think"),
      step,
    });

    const data = local
      ? await callOllamaStep({
          messages,
          tools: TOOL_DEFINITIONS,
          model: activeModel,
        })
      : await callOpenAIStep({
          messages,
          tools: TOOL_DEFINITIONS,
          model: activeModel,
          token,
        });
    if (data.error) {
      emit({ phase: "error", label: String(data.message || data.error), step });
      return {
        ok: false,
        error: data.error,
        message: data.message || data.error,
        log: getToolLog(),
        messages,
        edits: listPendingEdits(),
      };
    }

    const assistant = data.message;
    if (!assistant) {
      emit({ phase: "error", label: "empty_model_response", step });
      return { ok: false, error: "empty_model_response", log: getToolLog(), messages, edits: listPendingEdits() };
    }

    messages.push(assistant);

    const toolCalls = assistant.tool_calls || [];
    if (!toolCalls.length) {
      const edits = listPendingEdits();
      const summary = sanitizeLabel(assistant.content || "");
      emit({
        phase: "completed",
        label: edits.length ? (local ? "Local agent done" : brainLabel("done")) : "Completed",
        step,
        summary,
        edits,
      });
      return {
        ok: true,
        summary,
        log: getToolLog(),
        messages,
        provider: providerName,
        model: activeModel,
        edits,
      };
    }

    for (const call of toolCalls) {
      const name = call.function?.name || call.name;
      let args = {};
      let badArgs = false;
      try {
        const raw = call.function?.arguments ?? call.arguments ?? "{}";
        args = typeof raw === "string" ? JSON.parse(raw || "{}") : raw || {};
      } catch {
        badArgs = true;
      }
      if (badArgs) {
        // Usually a reply cut off mid-way while writing a large file. Say so,
        // rather than running the tool with empty arguments.
        messages.push({
          role: "tool",
          tool_call_id: call.id,
          content: JSON.stringify({
            error: "invalid_tool_arguments",
            hint: "The arguments were not valid JSON, most likely because the reply was cut off. Write smaller files, or split the change across several calls.",
          }),
        });
        continue;
      }
      if (isCancelled()) break;
      emit({
        phase: "tool",
        label: stepLabelFromTool(name, args),
        step,
        tool: name,
        args,
      });
      const result = await executeTool(name, args, root);
      if (result?.pendingReview && args?.path) {
        emit({
          phase: "edit",
          label: `Edited ${args.path}`,
          step,
          tool: name,
          path: args.path,
          edits: listPendingEdits(),
        });
      }
      messages.push({
        role: "tool",
        tool_call_id: call.id,
        content: JSON.stringify(result).slice(0, 60000),
      });
    }
  }

  emit({ phase: "error", label: "max_steps_reached", step: MAX_STEPS });
  return {
    ok: false,
    error: "max_steps_reached",
    log: getToolLog(),
    messages,
    edits: listPendingEdits(),
  };
}

module.exports = { runAgentLoop, MAX_STEPS };
