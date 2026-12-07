import * as vscode from "vscode";
import { runAgentInWorkspace } from "./agentLoop";

export class AgentViewProvider implements vscode.WebviewViewProvider {
  public static readonly viewType = "tatai.agentView";
  private view?: vscode.WebviewView;

  constructor(private readonly extensionUri: vscode.Uri) {}

  resolveWebviewView(
    webviewView: vscode.WebviewView,
    _context: vscode.WebviewViewResolveContext,
    _token: vscode.CancellationToken,
  ) {
    this.view = webviewView;
    webviewView.webview.options = {
      enableScripts: true,
      localResourceRoots: [this.extensionUri],
    };
    webviewView.webview.html = this.html(webviewView.webview);

    webviewView.webview.onDidReceiveMessage(async (msg) => {
      if (msg?.type === "run") {
        const task = String(msg.task || "").trim();
        if (!task) return;
        this.post({ type: "status", text: "Starting…" });
        this.post({ type: "user", text: task });
        try {
          const result = await runAgentInWorkspace(task, (p) => {
            this.post({ type: "status", text: p.label });
          });
          if (result.ok) {
            this.post({
              type: "assistant",
              text:
                (result.summary || "Done.") +
                (result.filesTouched.length
                  ? `\n\nFiles: ${result.filesTouched.join(", ")}`
                  : ""),
            });
            this.post({ type: "status", text: "Ready" });
            if (result.filesTouched.length) {
              void vscode.window.showInformationMessage(
                `tatAI updated ${result.filesTouched.length} file(s). Review in the editor.`,
              );
            }
          } else {
            this.post({ type: "error", text: result.error || "Agent failed" });
            this.post({ type: "status", text: "Error" });
          }
        } catch (e: unknown) {
          this.post({ type: "error", text: (e as Error)?.message || String(e) });
        }
      }
    });
  }

  private post(payload: Record<string, unknown>) {
    void this.view?.webview.postMessage(payload);
  }

  private html(webview: vscode.Webview): string {
    const csp = [
      "default-src 'none'",
      `style-src ${webview.cspSource} 'unsafe-inline'`,
      `script-src ${webview.cspSource} 'unsafe-inline'`,
    ].join("; ");

    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy" content="${csp}" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>tatAI Agent</title>
  <style>
    :root {
      color-scheme: light dark;
      --bg: var(--vscode-sideBar-background);
      --fg: var(--vscode-foreground);
      --muted: var(--vscode-descriptionForeground);
      --input: var(--vscode-input-background);
      --border: var(--vscode-input-border, rgba(127,127,127,.35));
      --btn: var(--vscode-button-background);
      --btnFg: var(--vscode-button-foreground);
      --err: var(--vscode-errorForeground);
    }
    body {
      padding: 10px;
      margin: 0;
      font: 13px/1.45 var(--vscode-font-family);
      color: var(--fg);
      background: var(--bg);
    }
    h1 { font-size: 13px; margin: 0 0 8px; font-weight: 600; }
    .hint { color: var(--muted); font-size: 11px; margin-bottom: 10px; }
    #log {
      display: flex; flex-direction: column; gap: 8px;
      min-height: 120px; max-height: 55vh; overflow: auto;
      margin-bottom: 10px;
    }
    .bubble {
      padding: 8px 10px; border-radius: 8px;
      white-space: pre-wrap; word-break: break-word;
    }
    .user { background: color-mix(in srgb, var(--btn) 25%, transparent); }
    .assistant { background: transparent; border: 1px solid var(--border); }
    .error { color: var(--err); border: 1px solid color-mix(in srgb, var(--err) 40%, transparent); border-radius: 8px; padding: 8px; }
    .status { font-size: 11px; color: var(--muted); margin-bottom: 6px; }
    textarea {
      width: 100%; box-sizing: border-box; min-height: 64px;
      resize: vertical; border-radius: 8px; border: 1px solid var(--border);
      background: var(--input); color: var(--fg); padding: 8px; font: inherit;
    }
    button {
      margin-top: 8px; width: 100%; border: none; border-radius: 8px;
      padding: 8px; background: var(--btn); color: var(--btnFg);
      font-weight: 600; cursor: pointer;
    }
    button:disabled { opacity: 0.5; cursor: default; }
  </style>
</head>
<body>
  <h1>tatAI Agent</h1>
  <div class="hint">VS Code path toward Cursor-class IDE. Open a folder, set token, then run a task.</div>
  <div class="status" id="status">Ready</div>
  <div id="log"></div>
  <textarea id="task" placeholder="e.g. Add a README explaining this project"></textarea>
  <button id="run">Run Agent</button>
  <script>
    const vscode = acquireVsCodeApi();
    const log = document.getElementById('log');
    const status = document.getElementById('status');
    const task = document.getElementById('task');
    const run = document.getElementById('run');

    function add(cls, text) {
      const d = document.createElement('div');
      d.className = cls;
      d.textContent = text;
      log.appendChild(d);
      log.scrollTop = log.scrollHeight;
    }

    run.addEventListener('click', () => {
      const t = task.value.trim();
      if (!t) return;
      run.disabled = true;
      vscode.postMessage({ type: 'run', task: t });
      task.value = '';
    });

    window.addEventListener('message', (e) => {
      const m = e.data || {};
      if (m.type === 'user') add('bubble user', m.text);
      if (m.type === 'assistant') { add('bubble assistant', m.text); run.disabled = false; }
      if (m.type === 'error') { add('error', m.text); run.disabled = false; }
      if (m.type === 'status') status.textContent = m.text || '';
    });
  </script>
</body>
</html>`;
  }
}
