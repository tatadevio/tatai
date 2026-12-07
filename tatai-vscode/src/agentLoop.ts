import * as vscode from "vscode";
import {
  TOOL_DEFINITIONS,
  executeWorkspaceTool,
} from "./workspaceTools";

const MAX_STEPS = 16;

type Msg = {
  role: string;
  content?: string | unknown;
  tool_calls?: {
    id: string;
    function: { name: string; arguments: string };
  }[];
  tool_call_id?: string;
};

function cfg() {
  const c = vscode.workspace.getConfiguration("tatai");
  return {
    apiBase: (c.get<string>("apiBase") || "https://www.tatai.cloud").replace(/\/$/, ""),
    token: c.get<string>("authToken") || "",
    model: c.get<string>("defaultModel") || "gpt-4o",
  };
}

async function callStep(messages: Msg[], token: string, model: string, apiBase: string) {
  const res = await fetch(`${apiBase}/api/agent/step`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      "X-TatAI-Client": "vscode-extension",
    },
    body: JSON.stringify({
      messages,
      model,
      tools: TOOL_DEFINITIONS,
    }),
  });
  const body = (await res.json().catch(() => ({}))) as {
    error?: string;
    message?: string | Msg;
    code?: string;
  };
  if (!res.ok) {
    return {
      error: body.error || body.code || `http_${res.status}`,
      message: typeof body.message === "string" ? body.message : undefined,
    };
  }
  return body as { message?: Msg; error?: string };
}

export type AgentProgress = { phase: string; label: string };

/**
 * Lightweight agent loop for the VS Code extension.
 * Same cloud step API as the Mac IDE; tools run via VS Code FS APIs.
 */
export async function runAgentInWorkspace(
  task: string,
  onProgress?: (p: AgentProgress) => void,
): Promise<{ ok: boolean; summary?: string; error?: string; filesTouched: string[] }> {
  const { apiBase, token, model } = cfg();
  if (!vscode.workspace.workspaceFolders?.length) {
    return { ok: false, error: "Open a folder first", filesTouched: [] };
  }
  if (!token) {
    return {
      ok: false,
      error: "Set auth token: Command Palette → “tatAI: Set Auth Token” (Firebase ID token from tatai.cloud)",
      filesTouched: [],
    };
  }

  const filesTouched: string[] = [];
  const system = `You are tatAI Brain inside VS Code.
Use tools to explore and edit the workspace. Prefer small correct edits via apply_patch/create_file.
When done, stop calling tools and give a short summary.`;

  const messages: Msg[] = [
    { role: "system", content: system },
    { role: "user", content: task },
  ];

  onProgress?.({ phase: "start", label: "Analyzing workspace…" });

  for (let step = 1; step <= MAX_STEPS; step++) {
    onProgress?.({ phase: "think", label: `Thinking… (${step}/${MAX_STEPS})` });
    const data = await callStep(messages, token, model, apiBase);
    if (data.error) {
      return { ok: false, error: String(data.message || data.error), filesTouched };
    }
    const raw = data.message;
    const assistant: Msg | undefined =
      raw && typeof raw === "object" ? (raw as Msg) : undefined;
    if (!assistant) {
      return { ok: false, error: "empty_model_response", filesTouched };
    }
    messages.push(assistant);

    const toolCalls = assistant.tool_calls || [];
    if (!toolCalls.length) {
      const summary = String(assistant.content || "Done.");
      onProgress?.({ phase: "completed", label: "Done" });
      return { ok: true, summary, filesTouched };
    }

    for (const call of toolCalls) {
      const name = call.function?.name || "";
      let args: Record<string, unknown> = {};
      try {
        args = JSON.parse(call.function?.arguments || "{}");
      } catch {
        args = {};
      }
      onProgress?.({ phase: "tool", label: `Tool: ${name}` });
      const result = await executeWorkspaceTool(name, args);
      if (
        (name === "apply_patch" || name === "create_file") &&
        result.ok &&
        typeof args.path === "string"
      ) {
        filesTouched.push(args.path);
      }
      messages.push({
        role: "tool",
        tool_call_id: call.id,
        content: JSON.stringify(result).slice(0, 60000),
      });
    }
  }

  return { ok: false, error: "max_steps_reached", filesTouched };
}
