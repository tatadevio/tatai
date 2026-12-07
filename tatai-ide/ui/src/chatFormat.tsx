import { useEffect, useMemo, useState, type ReactNode } from "react";
import { loader } from "@monaco-editor/react";
import { type IdeFile, LANG_LABEL, langFromFence, langFromName } from "./bridge";

export type WorkspaceInsight = {
  title: string;
  detail: string;
};

export type ChatSuggestion = {
  label: string;
  prompt: string;
};

/** Lightweight scan of the open project for the welcome card. */
export function analyzeWorkspace(files: IdeFile[], workspaceName: string): {
  insights: WorkspaceInsight[];
  suggestions: ChatSuggestion[];
} {
  const topDirs = new Set<string>();
  const topFiles = new Set<string>();
  let hasFlutter = false;
  let hasPackageJson = false;
  let hasPy = false;
  let hasRust = false;
  let hasGo = false;
  let hasVercel = false;
  let hasDocker = false;

  for (const f of files) {
    const p = f.path.replace(/\\/g, "/");
    const parts = p.split("/").filter(Boolean);
    if (parts.length === 1) topFiles.add(parts[0]);
    if (parts.length >= 2) topDirs.add(parts[0]);
    const lower = p.toLowerCase();
    if (lower.includes("pubspec.yaml") || lower.includes("flutter")) hasFlutter = true;
    if (parts[parts.length - 1] === "package.json") hasPackageJson = true;
    if (lower.endsWith(".py") || parts[parts.length - 1] === "requirements.txt") hasPy = true;
    if (lower.endsWith(".rs") || parts[parts.length - 1] === "Cargo.toml") hasRust = true;
    if (lower.endsWith(".go") || parts[parts.length - 1] === "go.mod") hasGo = true;
    if (parts[parts.length - 1] === "vercel.json") hasVercel = true;
    if (parts[parts.length - 1] === "Dockerfile" || parts[parts.length - 1] === "docker-compose.yml") {
      hasDocker = true;
    }
  }

  const insights: WorkspaceInsight[] = [];
  const name = workspaceName || "this project";

  const interestingDirs = [...topDirs]
    .filter((d) => !d.startsWith(".") && d !== "node_modules" && d !== "dist" && d !== "build")
    .slice(0, 6);

  for (const d of interestingDirs) {
    let detail = "Project folder";
    const dl = d.toLowerCase();
    if (dl.includes("flutter") || hasFlutter && dl === "lib") detail = "App / Flutter sources";
    else if (dl === "server" || dl === "api" || dl === "backend") detail = "Backend / API";
    else if (dl === "src" || dl === "app") detail = "Application source";
    else if (dl === "ios" || dl === "android" || dl === "macos" || dl === "web") detail = "Platform target";
    insights.push({ title: `${d}/`, detail });
  }

  const rootWeb = ["index.html", "main.js", "styles.css", "app.js"].filter((x) => topFiles.has(x));
  if (rootWeb.length) {
    insights.push({
      title: "Root web files",
      detail: rootWeb.map((x) => `\`${x}\``).join(", ") + (hasVercel ? " · Vercel ready" : ""),
    });
  }

  if (!insights.length) {
    insights.push({
      title: name,
      detail: files.length ? `${files.length} files indexed` : "Open a folder to analyze the workspace",
    });
  }

  if (hasFlutter) insights.push({ title: "Stack", detail: "Flutter multi-platform app detected" });
  else if (hasPackageJson) insights.push({ title: "Stack", detail: "Node / JavaScript project detected" });
  else if (hasPy) insights.push({ title: "Stack", detail: "Python project detected" });
  else if (hasRust) insights.push({ title: "Stack", detail: "Rust project detected" });
  else if (hasGo) insights.push({ title: "Stack", detail: "Go project detected" });
  if (hasDocker) insights.push({ title: "Docker", detail: "Container config found" });

  const suggestions: ChatSuggestion[] = [
    { label: "Fix a bug", prompt: "Find and fix the most likely bug in this project. Explain what you changed." },
    { label: "Add a feature", prompt: "Help me add a new feature. First summarize the codebase structure, then propose a plan." },
    { label: "Review code", prompt: "Review the main app code for bugs, security issues, and quick wins. List findings by priority." },
    { label: "Explain codebase", prompt: "Explain how this project is structured and how the main pieces connect." },
  ];
  if (hasVercel) {
    suggestions.push({
      label: "Deploy help",
      prompt: "Check vercel.json and tell me what I need to deploy this project successfully.",
    });
  }

  return { insights: insights.slice(0, 5), suggestions: suggestions.slice(0, 5) };
}

export type ChatActions = {
  /** Workspace-relative paths, used to turn `src/foo.ts` mentions into links. */
  filePaths?: string[];
  onOpenFile?: (path: string, line?: number) => void;
  onOpenSymbol?: (name: string, hint?: string) => void;
  onOpenUrl?: (url: string) => void;
  onInsertCode?: (code: string) => void;
  onRunInTerminal?: (command: string) => void;
};

type Block =
  | { type: "code"; lang: string; file?: string; code: string }
  | { type: "heading"; level: number; text: string }
  | { type: "hr" }
  | { type: "quote"; lines: string[] }
  | { type: "table"; head: string[]; rows: string[][] }
  | { type: "list"; items: { depth: number; marker: string; text: string }[] }
  | { type: "para"; lines: string[] };

const LIST_RE = /^(\s*)([-*+•]|\d+[.)])\s+(.*)$/;

/** Models often emit "...done. ### Next" on one line; split those so headings render. */
function normalizeProse(text: string) {
  return text
    .replace(/([^\n#])[ \t]+(#{2,4} )/g, "$1\n\n$2")
    .replace(/([.:!?)])[ \t]+(- \*\*)/g, "$1\n$2");
}

function parseBlocks(src: string): Block[] {
  const blocks: Block[] = [];
  const segments = src.replace(/\r\n/g, "\n").split(/(```[^\n]*\n[\s\S]*?(?:```|$))/g);

  for (const seg of segments) {
    if (!seg) continue;
    const fence = /^```([^\n]*)\n([\s\S]*?)(?:```)?$/.exec(seg);
    if (fence && seg.startsWith("```")) {
      const info = fence[1].trim();
      const [rawLang, ...rest] = info.split(/[\s:]+/);
      const file = rest.join(" ").trim() || (/[/.]/.test(rawLang) && rawLang.includes(".") ? rawLang : undefined);
      const lang = file && file === rawLang ? langFromName(file) : langFromFence(rawLang || "");
      blocks.push({ type: "code", lang, file, code: fence[2].replace(/\n$/, "") });
      continue;
    }

    const lines = normalizeProse(seg).split("\n");
    let i = 0;
    while (i < lines.length) {
      const line = lines[i];
      const trimmed = line.trim();
      if (!trimmed) { i++; continue; }

      const h = /^(#{1,6})\s+(.*?)\s*#*$/.exec(trimmed);
      if (h) {
        blocks.push({ type: "heading", level: Math.min(h[1].length, 4), text: h[2] });
        i++;
        continue;
      }
      if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
        blocks.push({ type: "hr" });
        i++;
        continue;
      }
      if (trimmed.startsWith(">")) {
        const q: string[] = [];
        while (i < lines.length && lines[i].trim().startsWith(">")) {
          q.push(lines[i].trim().replace(/^>\s?/, ""));
          i++;
        }
        blocks.push({ type: "quote", lines: q });
        continue;
      }
      if (trimmed.startsWith("|") && /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(lines[i + 1] || "")) {
        const cells = (l: string) => l.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
        const head = cells(line);
        const rows: string[][] = [];
        i += 2;
        while (i < lines.length && lines[i].trim().startsWith("|")) {
          rows.push(cells(lines[i]));
          i++;
        }
        blocks.push({ type: "table", head, rows });
        continue;
      }
      if (LIST_RE.test(line)) {
        const items: { depth: number; marker: string; text: string }[] = [];
        while (i < lines.length) {
          const m = LIST_RE.exec(lines[i]);
          if (m) {
            const depth = Math.min(3, Math.floor(m[1].replace(/\t/g, "  ").length / 2));
            items.push({ depth, marker: m[2], text: m[3] });
            i++;
          } else if (lines[i].trim() && /^\s{2,}/.test(lines[i]) && items.length) {
            items[items.length - 1].text += ` ${lines[i].trim()}`;
            i++;
          } else {
            break;
          }
        }
        blocks.push({ type: "list", items });
        continue;
      }
      const para: string[] = [];
      while (
        i < lines.length &&
        lines[i].trim() &&
        !LIST_RE.test(lines[i]) &&
        !/^\s*(#{1,6}\s|>|```)/.test(lines[i])
      ) {
        para.push(lines[i]);
        i++;
      }
      if (para.length) blocks.push({ type: "para", lines: para });
      else i++;
    }
  }
  return blocks;
}

function resolveFile(token: string, paths: Set<string>, list: string[]) {
  const m = /^([\w@~./-]+\.[\w]+)(?::(\d+))?(?::\d+)?$/.exec(token.trim());
  if (!m) return null;
  const p = m[1].replace(/^\.\//, "");
  const line = m[2] ? Number(m[2]) : undefined;
  if (paths.has(p)) return { path: p, line };
  if (!p.includes("/")) {
    const hits = list.filter((x) => x === p || x.endsWith(`/${p}`));
    if (hits.length === 1) return { path: hits[0], line };
  } else {
    const hit = list.find((x) => x.endsWith(`/${p}`));
    if (hit) return { path: hit, line };
  }
  return null;
}

const NOT_SYMBOLS = new Set([
  "true", "false", "null", "undefined", "nil", "none", "None", "this", "self", "super", "void",
  "async", "await", "return", "const", "let", "var", "final", "class", "import", "export",
  "string", "int", "bool", "double", "number", "String", "List", "Map", "Set", "Future",
  "Widget", "Object", "dynamic", "any", "npm", "git", "yarn", "flutter", "dart", "node",
]);

/** `Foo`, `foo()`, `Foo.bar` → jump target; the class part hints which file to prefer. */
function parseSymbol(raw: string): { name: string; hint?: string } | null {
  const s = raw.trim().replace(/\(\)$/, "");
  if (!/^[A-Za-z_$][\w$]*(\.[A-Za-z_$][\w$]*)?$/.test(s)) return null;
  const parts = s.split(".");
  const name = parts[parts.length - 1];
  if (name.length < 3 || NOT_SYMBOLS.has(name)) return null;
  // Plain lowercase words ("primary") are usually prose, not code, unless qualified.
  if (parts.length === 1 && /^[a-z]+$/.test(name)) return null;
  const hint = parts.length > 1
    ? parts[0].replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase()
    : undefined;
  return { name, hint };
}

function Inline({ text, ctx }: { text: string; ctx: InlineCtx }) {
  const parts: ReactNode[] = [];
  const re = /(`[^`\n]+`|\*\*[^*\n]+\*\*|__[^_\n]+__|\[[^\]\n]+\]\([^)\s]+\)|https?:\/\/[^\s)<>]+|(?<![\w*])\*[^*\n]+\*(?!\w)|~~[^~\n]+~~)/g;
  let last = 0;
  let k = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    if (m.index > last) parts.push(text.slice(last, m.index));
    const t = m[0];
    const key = k++;
    if (t.startsWith("`")) {
      const inner = t.slice(1, -1);
      const file = ctx.onOpenFile ? resolveFile(inner, ctx.pathSet, ctx.paths) : null;
      const symbol = !file && ctx.onOpenSymbol ? parseSymbol(inner) : null;
      parts.push(
        symbol ? (
          <button
            key={key}
            type="button"
            className="chat-symbol-link"
            title={`Go to definition of ${symbol.name}`}
            onClick={() => ctx.onOpenSymbol?.(symbol.name, symbol.hint)}
          >
            {inner}
          </button>
        ) : file ? (
          <button
            key={key}
            type="button"
            className="chat-file-link"
            title={`Open ${file.path}${file.line ? `:${file.line}` : ""}`}
            onClick={() => ctx.onOpenFile?.(file.path, file.line)}
          >
            {inner}
          </button>
        ) : (
          <code key={key} className="chat-inline-code">{inner}</code>
        ),
      );
    } else if (t.startsWith("**") || t.startsWith("__")) {
      parts.push(<strong key={key}><Inline text={t.slice(2, -2)} ctx={ctx} /></strong>);
    } else if (t.startsWith("~~")) {
      parts.push(<del key={key}>{t.slice(2, -2)}</del>);
    } else if (t.startsWith("[")) {
      const lm = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(t)!;
      parts.push(<LinkOut key={key} href={lm[2]} label={lm[1]} ctx={ctx} />);
    } else if (t.startsWith("http")) {
      parts.push(<LinkOut key={key} href={t} label={t} ctx={ctx} />);
    } else {
      parts.push(<em key={key}>{t.slice(1, -1)}</em>);
    }
    last = m.index + t.length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return <>{parts}</>;
}

function LinkOut({ href, label, ctx }: { href: string; label: string; ctx: InlineCtx }) {
  return (
    <a
      href={href}
      className="chat-link"
      onClick={(e) => {
        e.preventDefault();
        ctx.onOpenUrl?.(href);
      }}
    >
      {label}
    </a>
  );
}

type InlineCtx = {
  paths: string[];
  pathSet: Set<string>;
  onOpenFile?: (path: string, line?: number) => void;
  onOpenSymbol?: (name: string, hint?: string) => void;
  onOpenUrl?: (url: string) => void;
};

const SHELL_LANGS = new Set(["shell", "powershell", "bat"]);

function CodeBlock({
  lang, file, code, actions, ctx,
}: { lang: string; file?: string; code: string; actions: ChatActions; ctx: InlineCtx }) {
  const [html, setHtml] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let alive = true;
    if (lang === "plaintext" || code.length > 40_000) return;
    loader
      .init()
      .then((monaco) => monaco.editor.colorize(code, lang, { tabSize: 2 }))
      .then((out) => { if (alive) setHtml(out); })
      .catch(() => { /* plain text fallback */ });
    return () => { alive = false; };
  }, [code, lang]);

  const isShell = SHELL_LANGS.has(lang);
  const target = file ? resolveFile(file, ctx.pathSet, ctx.paths) : null;
  const lines = code.split("\n").length;

  return (
    <div className="chat-code">
      <div className="chat-code-head">
        <span className="chat-code-lang">{file || LANG_LABEL[lang] || lang}</span>
        <span className="chat-code-meta">{lines} line{lines === 1 ? "" : "s"}</span>
        <div className="chat-code-actions">
          {target && actions.onOpenFile && (
            <button type="button" onClick={() => actions.onOpenFile?.(target.path, target.line)}>Open</button>
          )}
          {isShell && actions.onRunInTerminal && (
            <button type="button" title="Run in terminal" onClick={() => actions.onRunInTerminal?.(code)}>
              ▶ Run
            </button>
          )}
          {!isShell && actions.onInsertCode && (
            <button type="button" title="Insert at cursor in the active file" onClick={() => actions.onInsertCode?.(code)}>
              Insert
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              void navigator.clipboard.writeText(code).then(() => {
                setCopied(true);
                setTimeout(() => setCopied(false), 1200);
              });
            }}
          >
            {copied ? "Copied" : "Copy"}
          </button>
        </div>
      </div>
      {html ? (
        <pre className="chat-code-body" dangerouslySetInnerHTML={{ __html: html }} />
      ) : (
        <pre className="chat-code-body">{code}</pre>
      )}
    </div>
  );
}

/** Render assistant/user text as Markdown with dev actions on code and file mentions. */
export function ChatMarkdown({ text, actions = {} }: { text: string; actions?: ChatActions }) {
  const blocks = useMemo(() => parseBlocks(text), [text]);
  const paths = actions.filePaths || [];
  const ctx = useMemo<InlineCtx>(
    () => ({
      paths,
      pathSet: new Set(paths),
      onOpenFile: actions.onOpenFile,
      onOpenSymbol: actions.onOpenSymbol,
      onOpenUrl: actions.onOpenUrl,
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [paths, actions.onOpenFile, actions.onOpenSymbol, actions.onOpenUrl],
  );

  return (
    <div className="md">
      {blocks.map((b, i) => {
        switch (b.type) {
          case "code":
            return <CodeBlock key={i} lang={b.lang} file={b.file} code={b.code} actions={actions} ctx={ctx} />;
          case "heading": {
            const Tag = (`h${b.level + 1}` as "h2" | "h3" | "h4" | "h5");
            return <Tag key={i} className="md-h"><Inline text={b.text} ctx={ctx} /></Tag>;
          }
          case "hr":
            return <hr key={i} className="md-hr" />;
          case "quote":
            return (
              <blockquote key={i} className="md-quote">
                {b.lines.map((l, j) => <div key={j}><Inline text={l} ctx={ctx} /></div>)}
              </blockquote>
            );
          case "table":
            return (
              <div key={i} className="md-table-wrap">
                <table className="md-table">
                  <thead>
                    <tr>{b.head.map((c, j) => <th key={j}><Inline text={c} ctx={ctx} /></th>)}</tr>
                  </thead>
                  <tbody>
                    {b.rows.map((r, ri) => (
                      <tr key={ri}>{r.map((c, j) => <td key={j}><Inline text={c} ctx={ctx} /></td>)}</tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
          case "list":
            return (
              <div key={i} className="md-list">
                {b.items.map((it, j) => {
                  const ordered = /\d/.test(it.marker);
                  const task = /^\[( |x|X)\]\s+/.exec(it.text);
                  return (
                    <div key={j} className="md-li" style={{ paddingLeft: it.depth * 14 }}>
                      <span className={`md-li-mark ${ordered ? "num" : ""}`}>
                        {task ? (task[1] === " " ? "☐" : "☑") : ordered ? it.marker.replace(")", ".") : it.depth ? "◦" : "•"}
                      </span>
                      <span className="md-li-body">
                        <Inline text={task ? it.text.slice(task[0].length) : it.text} ctx={ctx} />
                      </span>
                    </div>
                  );
                })}
              </div>
            );
          default:
            return (
              <p key={i} className="md-p">
                {b.lines.map((l, j) => (
                  <span key={j}>
                    {j > 0 && <br />}
                    <Inline text={l} ctx={ctx} />
                  </span>
                ))}
              </p>
            );
        }
      })}
    </div>
  );
}
