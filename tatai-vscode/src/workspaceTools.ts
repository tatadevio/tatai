import * as vscode from "vscode";
import * as path from "path";

export type ToolResult = { ok: boolean; data?: unknown; error?: string };

function rootFolder(): vscode.Uri | undefined {
  return vscode.workspace.workspaceFolders?.[0]?.uri;
}

function resolveInWorkspace(rel: string): vscode.Uri | undefined {
  const root = rootFolder();
  if (!root) return undefined;
  const clean = rel.replace(/^\/+/, "").replace(/\.\./g, "");
  return vscode.Uri.joinPath(root, clean);
}

/** Minimal tool surface — mirror of tatai-ide agent tools, VS Code APIs. */
export async function executeWorkspaceTool(
  name: string,
  args: Record<string, unknown>,
): Promise<ToolResult> {
  const root = rootFolder();
  if (!root) return { ok: false, error: "no_workspace" };

  try {
    switch (name) {
      case "list_files": {
        const dir = String(args.dir || ".");
        const uri = resolveInWorkspace(dir === "." ? "" : dir);
        if (!uri) return { ok: false, error: "bad_path" };
        const entries = await vscode.workspace.fs.readDirectory(uri);
        const items = entries
          .filter(([n]) => !n.startsWith(".") && n !== "node_modules")
          .map(([n, t]) => ({
            name: n,
            path: dir === "." ? n : `${dir.replace(/\/$/, "")}/${n}`,
            type: t === vscode.FileType.Directory ? "dir" : "file",
          }));
        return { ok: true, data: { items } };
      }
      case "read_file": {
        const rel = String(args.path || "");
        const uri = resolveInWorkspace(rel);
        if (!uri) return { ok: false, error: "bad_path" };
        const buf = await vscode.workspace.fs.readFile(uri);
        const text = Buffer.from(buf).toString("utf8");
        const max = Number(args.maxChars || 40000);
        return { ok: true, data: { path: rel, content: text.slice(0, max) } };
      }
      case "apply_patch":
      case "create_file": {
        const rel = String(args.path || "");
        const content = String(args.content ?? "");
        const uri = resolveInWorkspace(rel);
        if (!uri) return { ok: false, error: "bad_path" };
        const parent = vscode.Uri.file(path.dirname(uri.fsPath));
        try {
          await vscode.workspace.fs.createDirectory(parent);
        } catch {
          /* exists */
        }
        await vscode.workspace.fs.writeFile(uri, Buffer.from(content, "utf8"));
        return { ok: true, data: { path: rel, pendingReview: true } };
      }
      case "search_code": {
        const query = String(args.query || "");
        if (!query) return { ok: false, error: "missing_query" };
        const files = await vscode.workspace.findFiles(
          "**/*.{ts,tsx,js,jsx,py,go,rs,md,json,css,html,dart}",
          "**/node_modules/**",
          40,
        );
        const hits: { path: string; line: number; preview: string }[] = [];
        const q = query.toLowerCase();
        for (const f of files) {
          if (hits.length >= 30) break;
          try {
            const raw = await vscode.workspace.fs.readFile(f);
            const text = Buffer.from(raw).toString("utf8");
            const lines = text.split("\n");
            lines.forEach((line, i) => {
              if (hits.length >= 30) return;
              if (line.toLowerCase().includes(q)) {
                hits.push({
                  path: vscode.workspace.asRelativePath(f),
                  line: i + 1,
                  preview: line.trim().slice(0, 160),
                });
              }
            });
          } catch {
            /* skip */
          }
        }
        return { ok: true, data: { hits } };
      }
      default:
        return { ok: false, error: `unsupported_tool:${name}` };
    }
  } catch (e: unknown) {
    return { ok: false, error: (e as Error)?.message || String(e) };
  }
}

export const TOOL_DEFINITIONS = [
  {
    type: "function",
    function: {
      name: "list_files",
      description: "List files/dirs relative to workspace root",
      parameters: {
        type: "object",
        properties: { dir: { type: "string" } },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "read_file",
      description: "Read a text file",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string" },
          maxChars: { type: "number" },
        },
        required: ["path"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "search_code",
      description: "Search keyword in workspace",
      parameters: {
        type: "object",
        properties: { query: { type: "string" } },
        required: ["query"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "create_file",
      description: "Create a new file",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string" },
          content: { type: "string" },
        },
        required: ["path", "content"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "apply_patch",
      description: "Write/replace full file content",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string" },
          content: { type: "string" },
        },
        required: ["path", "content"],
      },
    },
  },
];
