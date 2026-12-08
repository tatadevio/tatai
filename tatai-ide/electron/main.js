const { app, BrowserWindow, shell, Menu, ipcMain, dialog, nativeImage } = require("electron");
const path = require("path");
const fs = require("fs/promises");
const fssync = require("fs");
const { spawn } = require("child_process");
const os = require("os");
const http = require("http");
const { IS_WIN, interactiveShell, commandShell, quoteArg } = require("./platform-shell");

const APP_NAME = "tatAI Code IDE";
app.setName(APP_NAME);

/** Load KEY=VAL from a local .env (desktop Max key etc.) without a dependency. */
function loadEnvFile(filePath) {
  try {
    if (!fssync.existsSync(filePath)) return;
    const text = fssync.readFileSync(filePath, "utf8");
    for (const line of text.split("\n")) {
      const t = line.trim();
      if (!t || t.startsWith("#")) continue;
      const i = t.indexOf("=");
      if (i < 1) continue;
      const k = t.slice(0, i).trim();
      let v = t.slice(i + 1).trim();
      if (
        (v.startsWith('"') && v.endsWith('"')) ||
        (v.startsWith("'") && v.endsWith("'"))
      ) {
        v = v.slice(1, -1);
      }
      if (process.env[k] === undefined) process.env[k] = v;
    }
  } catch { /* */ }
}
loadEnvFile(path.join(__dirname, "..", ".env"));
try {
  loadEnvFile(path.join(app.getPath("userData"), ".env"));
} catch { /* before ready on some platforms */ }

process.on("uncaughtException", (err) => {
  console.error("uncaughtException", err);
  try {
    dialog.showErrorBox(
      "tatAI Code IDE",
      `Something went wrong:\n${err?.message || err}`
    );
  } catch { /* */ }
});
if (process.platform === "darwin") {
  app.setAboutPanelOptions({
    applicationName: APP_NAME,
    applicationVersion: app.getVersion(),
    copyright: "© 2026 tatadev LLC",
  });
}

const ICON_PNG = path.join(__dirname, "..", "build", "icon.png");
const ICON_ICNS = path.join(__dirname, "..", "build", "icon.icns");
const UI_ROOT = path.join(__dirname, "..", "ui-dist");
const UI_DEV = process.env.TATAI_IDE_URL; // optional override

/** @type {import('http').Server | null} */
let uiServer = null;
/** @type {string | null} */
let uiOrigin = null;

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".map": "application/json",
};

function startUiServer() {
  return new Promise((resolve, reject) => {
    if (!fssync.existsSync(path.join(UI_ROOT, "index.html"))) {
      reject(new Error("ui-dist missing — run npm run ui:build"));
      return;
    }
    uiServer = http.createServer((req, res) => {
      try {
        const urlPath = decodeURIComponent((req.url || "/").split("?")[0]);
        let rel = urlPath === "/" ? "/index.html" : urlPath;
        const filePath = path.normalize(path.join(UI_ROOT, rel));
        if (!filePath.startsWith(UI_ROOT)) {
          res.writeHead(403);
          res.end("Forbidden");
          return;
        }
        if (!fssync.existsSync(filePath) || fssync.statSync(filePath).isDirectory()) {
          res.writeHead(404);
          res.end("Not found");
          return;
        }
        const ext = path.extname(filePath).toLowerCase();
        res.writeHead(200, { "Content-Type": MIME[ext] || "application/octet-stream" });
        fssync.createReadStream(filePath).pipe(res);
      } catch (e) {
        res.writeHead(500);
        res.end(String(e));
      }
    });
    // Use localhost (not 127.0.0.1) so Firebase Auth authorized domains work
    const FIXED_PORT = Number(process.env.TATAI_UI_PORT || 17855);
    const onListen = () => {
      const addr = uiServer.address();
      const port = typeof addr === "object" && addr ? addr.port : FIXED_PORT;
      uiOrigin = `http://localhost:${port}`;
      resolve(uiOrigin);
    };
    uiServer.once("error", (err) => {
      if (err && err.code === "EADDRINUSE") {
        uiServer.listen(0, "localhost", onListen);
      } else {
        reject(err);
      }
    });
    uiServer.listen(FIXED_PORT, "localhost", onListen);
  });
}

const SKIP = new Set([
  "node_modules", ".git", "dist", "build", ".next", "coverage",
  ".turbo", ".vercel", "__pycache__", ".DS_Store",
  "Pods", "DerivedData", "Carthage", ".dart_tool", ".pub-cache", ".symlinks", "ephemeral",
  ".gradle", ".cxx", ".kotlin", "target", "venv", ".venv", ".tox", ".mypy_cache",
  ".pytest_cache", ".nuxt", ".svelte-kit", ".parcel-cache", ".expo", "bower_components",
]);

/** @type {Map<number, { kind: 'pty'|'child', proc: any }>} */
const sessions = new Map();
let sessionSeq = 1;

let pty = null;
try {
  pty = require("node-pty");
} catch (e) {
  console.warn("node-pty unavailable, falling back to pipes:", e?.message || e);
}

const LANG_BY_EXT = {
  ts: "typescript", tsx: "typescript", mts: "typescript", cts: "typescript",
  js: "javascript", jsx: "javascript", mjs: "javascript", cjs: "javascript",
  json: "json", jsonc: "json", md: "markdown", mdx: "markdown",
  css: "css", scss: "scss", sass: "scss", less: "less",
  html: "html", htm: "html", vue: "html", svelte: "html",
  xml: "xml", plist: "xml", svg: "xml", xaml: "xml", storyboard: "xml", xib: "xml",
  py: "python", rb: "ruby", php: "php", pl: "perl", lua: "lua", r: "r",
  rs: "rust", go: "go", java: "java", kt: "kotlin", kts: "kotlin", gradle: "java",
  scala: "scala", swift: "swift", m: "objective-c", mm: "objective-c", dart: "dart",
  c: "c", h: "c", cpp: "cpp", cc: "cpp", cxx: "cpp", hpp: "cpp", cs: "csharp",
  sh: "shell", bash: "shell", zsh: "shell", ps1: "powershell", bat: "bat",
  yml: "yaml", yaml: "yaml", toml: "ini", ini: "ini", cfg: "ini", conf: "ini",
  properties: "ini", env: "ini", sql: "sql", graphql: "graphql", gql: "graphql",
  proto: "protobuf", tf: "hcl", hcl: "hcl", ex: "elixir", exs: "elixir",
  clj: "clojure", fs: "fsharp", sol: "solidity", txt: "plaintext",
};
const LANG_BY_NAME = {
  dockerfile: "dockerfile", makefile: "shell", podfile: "ruby", gemfile: "ruby",
  rakefile: "ruby", fastfile: "ruby", ".env": "ini", ".gitignore": "ini",
  ".zshrc": "shell", ".bashrc": "shell",
};

function langFromName(name) {
  const base = String(name).split("/").pop()?.toLowerCase() ?? "";
  if (LANG_BY_NAME[base]) return LANG_BY_NAME[base];
  if (base.startsWith("dockerfile")) return "dockerfile";
  const ext = base.includes(".") ? base.split(".").pop() : "";
  return LANG_BY_EXT[ext] ?? "plaintext";
}

async function walkDir(root, rel = "", out = [], limit = 5000) {
  if (out.length >= limit) return out;
  const abs = path.join(root, rel);
  let entries;
  try {
    entries = await fs.readdir(abs, { withFileTypes: true });
  } catch {
    return out;
  }
  // folders first, then files — alphabetical
  entries.sort((a, b) => {
    if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1;
    return a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
  });
  for (const entry of entries) {
    if (out.length >= limit) break;
    if (SKIP.has(entry.name) || entry.name.startsWith(".")) continue;
    const childRel = rel ? `${rel}/${entry.name}` : entry.name;
    const childAbs = path.join(root, childRel);
    if (entry.isDirectory()) {
      await walkDir(root, childRel, out, limit);
    } else if (entry.isFile()) {
      try {
        const st = await fs.stat(childAbs);
        if (st.size > 2_000_000) continue;
        out.push({
          path: childRel,
          name: entry.name,
          content: "",
          language: langFromName(entry.name),
          size: st.size,
        });
      } catch {
        /* skip */
      }
    }
  }
  return out;
}

async function loadWorkspace(root) {
  const files = await walkDir(root);
  return {
    canceled: false,
    root,
    name: path.basename(root),
    files,
  };
}

function appIcon() {
  // PNG first: nativeImage cannot read .icns, and an empty image silently
  // leaves the Dock showing the default Electron icon.
  for (const file of [ICON_PNG, ICON_ICNS]) {
    if (!fssync.existsSync(file)) continue;
    const image = nativeImage.createFromPath(file);
    if (!image.isEmpty()) return image;
  }
  return undefined;
}

function createWindow() {
  const icon = appIcon();
  const win = new BrowserWindow({
    width: 1480,
    height: 920,
    minWidth: 1024,
    minHeight: 680,
    title: APP_NAME,
    backgroundColor: "#0b0f14",
    titleBarStyle: "hiddenInset",
    trafficLightPosition: { x: 18, y: 18 },
    icon,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      partition: "persist:tatai-ide",
    },
  });

  win.on("page-title-updated", (e) => {
    e.preventDefault();
    win.setTitle(APP_NAME);
  });
  win.setTitle(APP_NAME);

  const target = UI_DEV || uiOrigin || "http://localhost:5173";
  win.loadURL(target);

  // Allow Google / Firebase OAuth popups (required for Continue with Google)
  win.webContents.setWindowOpenHandler(({ url }) => {
    const allowPopup =
      /accounts\.google\.com/i.test(url) ||
      /google\.com\/.*oauth/i.test(url) ||
      /firebaseapp\.com/i.test(url) ||
      /googleapis\.com/i.test(url) ||
      /gstatic\.com/i.test(url) ||
      /tatai\.cloud/i.test(url);
    if (allowPopup) {
      return {
        action: "allow",
        overrideBrowserWindowOptions: {
          width: 520,
          height: 680,
          autoHideMenuBar: true,
          title: "Sign in to tatAI",
          webPreferences: {
            nodeIntegration: false,
            contextIsolation: true,
            partition: "persist:tatai-ide",
          },
        },
      };
    }
    shell.openExternal(url);
    return { action: "deny" };
  });

  if (process.platform === "darwin" && icon && app.dock) {
    app.dock.setIcon(icon);
  }

  return win;
}

function attachChildSession(win, child, meta = {}) {
  const id = sessionSeq++;
  sessions.set(id, { kind: "child", proc: child });
  const send = (channel, payload) => {
    if (!win.isDestroyed()) win.webContents.send(channel, { id, ...payload, ...meta });
  };
  child.stdout?.on("data", (buf) => send("ide:term-data", { stream: "stdout", data: buf.toString() }));
  child.stderr?.on("data", (buf) => send("ide:term-data", { stream: "stderr", data: buf.toString() }));
  child.on("close", (code) => {
    sessions.delete(id);
    send("ide:term-exit", { code: code ?? 0 });
  });
  child.on("error", (err) => {
    sessions.delete(id);
    send("ide:term-data", { stream: "stderr", data: String(err.message || err) + "\n" });
    send("ide:term-exit", { code: 1 });
  });
  return id;
}

function attachPtySession(win, proc, meta = {}) {
  const id = sessionSeq++;
  sessions.set(id, { kind: "pty", proc });
  const send = (channel, payload) => {
    if (!win.isDestroyed()) win.webContents.send(channel, { id, ...payload, ...meta });
  };
  proc.onData((data) => send("ide:term-data", { stream: "stdout", data }));
  proc.onExit(({ exitCode }) => {
    sessions.delete(id);
    send("ide:term-exit", { code: exitCode ?? 0 });
  });
  return id;
}

function detectProjectRun(root) {
  const pkgPath = path.join(root, "package.json");
  if (fssync.existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(fssync.readFileSync(pkgPath, "utf8"));
      const scripts = pkg.scripts || {};
      if (scripts.dev) return { shell: "npm run dev" };
      if (scripts.start) return { shell: "npm start" };
      if (scripts.test) return { shell: "npm test" };
    } catch { /* */ }
  }
  if (fssync.existsSync(path.join(root, "pyproject.toml")) || fssync.existsSync(path.join(root, "requirements.txt"))) {
    return { shell: "python3 -m pytest -q || python3 main.py" };
  }
  if (fssync.existsSync(path.join(root, "Cargo.toml"))) {
    return { shell: "cargo run" };
  }
  return null;
}

function runCommandForFile(relativePath, root) {
  const ext = path.extname(relativePath).toLowerCase();
  const abs = path.resolve(root, relativePath);
  if (!abs.startsWith(path.resolve(root))) return null;

  // Project-aware: Next/React/Vite — prefer npm scripts over running .tsx directly
  if ([".tsx", ".jsx", ".ts", ".js"].includes(ext)) {
    const project = detectProjectRun(root);
    if (project) return project;
  }

  switch (ext) {
    case ".js":
    case ".mjs":
    case ".cjs":
      return { cmd: "node", args: [abs] };
    case ".ts":
      return { cmd: "npx", args: ["--yes", "tsx", abs] };
    case ".tsx":
    case ".jsx":
      return { shell: `npx --yes tsx ${JSON.stringify(abs)}` };
    case ".py":
      return { cmd: IS_WIN ? "python" : "python3", args: [abs] };
    case ".go":
      return { cmd: "go", args: ["run", abs] };
    case ".rs":
    {
      const out = path.join(os.tmpdir(), IS_WIN ? "tatai-run.exe" : "tatai-run");
      return { shell: `cd ${quoteArg(path.dirname(abs))} && rustc ${quoteArg(abs)} -o ${quoteArg(out)} && ${quoteArg(out)}` };
    }
    case ".sh":
      return { cmd: "bash", args: [abs] };
    case ".rb":
      return { cmd: "ruby", args: [abs] };
    default: {
      const project = detectProjectRun(root);
      if (project) return project;
      return { shell: `echo "No runner for ${ext || "this file"}. Use Terminal: npm run dev"` };
    }
  }
}

ipcMain.handle("ide:openFolder", async (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  const result = await dialog.showOpenDialog(win, { properties: ["openDirectory"] });
  if (result.canceled || !result.filePaths[0]) return { canceled: true };
  return loadWorkspace(result.filePaths[0]);
});

ipcMain.handle("ide:openPath", async (_event, payload) => {
  const root = payload?.root;
  if (!root || !fssync.existsSync(root)) return { canceled: true, error: "missing" };
  return loadWorkspace(root);
});

ipcMain.handle("ide:pickFolder", async (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  const result = await dialog.showOpenDialog(win, {
    properties: ["openDirectory", "createDirectory"],
  });
  if (result.canceled || !result.filePaths[0]) return { canceled: true };
  return { canceled: false, path: result.filePaths[0] };
});

ipcMain.handle("ide:cloneRepo", async (event, payload) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  const url = (payload?.url || "").trim();
  if (!url) return { ok: false, error: "missing_url" };

  let destParent = payload?.destParent;
  if (!destParent) {
    const pick = await dialog.showOpenDialog(win, {
      properties: ["openDirectory", "createDirectory"],
      message: "Choose where to clone the repository",
    });
    if (pick.canceled || !pick.filePaths[0]) return { ok: false, error: "canceled" };
    destParent = pick.filePaths[0];
  }

  const nameGuess =
    payload?.folderName ||
    url.replace(/\.git$/, "").split("/").filter(Boolean).pop() ||
    "repo";
  const dest = path.join(destParent, nameGuess);
  if (fssync.existsSync(dest)) return { ok: false, error: "exists", path: dest };

  return await new Promise((resolve) => {
    const child = spawn("git", ["clone", url, dest], {
      env: process.env,
      cwd: destParent,
    });
    let err = "";
    child.stderr.on("data", (b) => { err += b.toString(); });
    child.stdout.on("data", (b) => { err += b.toString(); });
    child.on("close", async (code) => {
      if (code !== 0) {
        resolve({ ok: false, error: err.trim() || `git_exit_${code}` });
        return;
      }
      const ws = await loadWorkspace(dest);
      resolve({ ok: true, ...ws });
    });
    child.on("error", (e) => resolve({ ok: false, error: String(e.message || e) }));
  });
});

ipcMain.handle("ide:saveFile", async (_event, payload) => {
  const { root, relativePath, content } = payload || {};
  if (!root || !relativePath) return { ok: false, error: "missing_path" };
  const abs = path.resolve(root, relativePath);
  if (!abs.startsWith(path.resolve(root))) return { ok: false, error: "invalid_path" };
  await fs.mkdir(path.dirname(abs), { recursive: true });
  await fs.writeFile(abs, content ?? "", "utf8");
  return { ok: true };
});

ipcMain.handle("ide:createFile", async (_event, payload) => {
  const { root, relativePath, content } = payload || {};
  if (!root || !relativePath) return { ok: false, error: "missing_path" };
  const abs = path.resolve(root, relativePath);
  if (!abs.startsWith(path.resolve(root))) return { ok: false, error: "invalid_path" };
  if (fssync.existsSync(abs)) return { ok: false, error: "exists" };
  await fs.mkdir(path.dirname(abs), { recursive: true });
  await fs.writeFile(abs, content ?? "", "utf8");
  return {
    ok: true,
    file: {
      path: relativePath,
      name: path.basename(relativePath),
      content: content ?? "",
      language: langFromName(relativePath),
    },
  };
});

ipcMain.handle("ide:readFile", async (_event, payload) => {
  const { root, relativePath } = payload || {};
  if (!root || !relativePath) return { ok: false };
  const abs = path.resolve(root, relativePath);
  if (!abs.startsWith(path.resolve(root))) return { ok: false };
  const content = await fs.readFile(abs, "utf8");
  return { ok: true, content };
});

function runGit(root, args) {
  return new Promise((resolve) => {
    const child = spawn("git", args, { cwd: root, env: process.env });
    let out = "";
    child.stdout.on("data", (d) => { out += d.toString(); });
    child.on("close", (code) => resolve(code === 0 ? out : null));
    child.on("error", () => resolve(null));
  });
}

ipcMain.handle("ide:gitInfo", async (_event, payload) => {
  const root = payload?.root;
  if (!root) return { ok: false };
  const out = await runGit(root, ["status", "--porcelain=v1", "-b"]);
  if (out == null) return { ok: true, isRepo: false };
  const lines = out.split("\n").filter(Boolean);
  const head = lines[0]?.startsWith("## ") ? lines.shift().slice(3) : "";
  const branch = head.split("...")[0].replace(/^No commits yet on /, "") || "HEAD";
  const ahead = Number(/ahead (\d+)/.exec(head)?.[1] || 0);
  const behind = Number(/behind (\d+)/.exec(head)?.[1] || 0);
  return { ok: true, isRepo: true, branch, ahead, behind, changed: lines.length };
});

ipcMain.handle("ide:searchText", async (_event, payload) => {
  const { root, query, caseSensitive } = payload || {};
  const q = String(query || "");
  if (!root || q.length < 2) return { ok: true, matches: [], truncated: false };
  const needle = caseSensitive ? q : q.toLowerCase();
  const files = await walkDir(root);
  const matches = [];
  const MAX = 300;
  for (const f of files) {
    if (matches.length >= MAX) break;
    if ((f.size ?? 0) > 1_000_000) continue;
    let text;
    try {
      text = await fs.readFile(path.join(root, f.path), "utf8");
    } catch {
      continue;
    }
    if (text.includes("\u0000")) continue;
    const hay = caseSensitive ? text : text.toLowerCase();
    if (!hay.includes(needle)) continue;
    const lines = text.split("\n");
    for (let i = 0; i < lines.length && matches.length < MAX; i++) {
      const lineHay = caseSensitive ? lines[i] : lines[i].toLowerCase();
      const col = lineHay.indexOf(needle);
      if (col >= 0) {
        matches.push({ path: f.path, line: i + 1, column: col + 1, text: lines[i].slice(0, 240) });
      }
    }
  }
  return { ok: true, matches, truncated: matches.length >= MAX };
});

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const NOT_DEF_START = /^\s*(return|await|if|else|for|while|switch|case|throw|new|yield|print|console|log)\b/;

/** Language-agnostic "where is NAME declared" heuristics, best rank first. */
function definitionRank(line, name) {
  const n = escapeRe(name);
  if (new RegExp(`\\b(class|enum|mixin|extension|interface|struct|trait|protocol|object|record|typedef|type|namespace|module)\\s+${n}\\b`).test(line)) return 1;
  if (new RegExp(`\\b(def|func|function|fun|fn|sub|macro)\\s+${n}\\b`).test(line)) return 2;
  if (new RegExp(`\\b${n}\\s*[:=]\\s*(async\\s*)?(function\\b|\\([^)]*\\)\\s*(=>|\\{)|[\\w$]+\\s*=>)`).test(line)) return 2;
  if (!NOT_DEF_START.test(line) && new RegExp(`^\\s*(@\\w+\\s+)*([\\w$<>,?\\[\\]]+\\s+)+${n}\\s*\\([^;]*$`).test(line)) return 3;
  if (new RegExp(`\\b(const|let|var|final|val|static|late)\\s+([\\w$<>?,\\[\\]]+\\s+)?${n}\\s*[=:;]`).test(line)) return 4;
  if (new RegExp(`^\\s*${n}\\s*:\\s*[^:]`).test(line) || new RegExp(`^\\s*(export\\s+)?${n}\\s*=`).test(line)) return 5;
  return 0;
}

ipcMain.handle("ide:findSymbol", async (_event, payload) => {
  const { root, name, hintFile } = payload || {};
  const sym = String(name || "").trim();
  if (!root || !/^[A-Za-z_$][\w$]*$/.test(sym)) return { ok: false, defs: [], refs: 0 };
  const wordRe = new RegExp(`(^|[^\\w$])${escapeRe(sym)}(?![\\w$])`);
  const files = await walkDir(root);
  const defs = [];
  let refs = 0;
  for (const f of files) {
    if ((f.size ?? 0) > 1_000_000) continue;
    let text;
    try {
      text = await fs.readFile(path.join(root, f.path), "utf8");
    } catch {
      continue;
    }
    if (!text.includes(sym) || text.includes("\u0000")) continue;
    const lines = text.split("\n");
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (!wordRe.test(line)) continue;
      refs++;
      const rank = definitionRank(line, sym);
      if (rank) {
        defs.push({
          path: f.path,
          line: i + 1,
          column: Math.max(1, line.indexOf(sym) + 1),
          text: line.trim().slice(0, 200),
          rank,
        });
      }
    }
  }
  const hint = hintFile ? String(hintFile).toLowerCase() : "";
  defs.sort((a, b) => {
    if (a.rank !== b.rank) return a.rank - b.rank;
    const ah = hint && a.path.toLowerCase().includes(hint) ? 0 : 1;
    const bh = hint && b.path.toLowerCase().includes(hint) ? 0 : 1;
    if (ah !== bh) return ah - bh;
    return a.path.length - b.path.length;
  });
  return { ok: true, defs: defs.slice(0, 30), refs };
});

ipcMain.handle("ide:runFile", async (event, payload) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  const { root, relativePath } = payload || {};
  if (!root || !relativePath) return { ok: false, error: "missing" };
  let spec = runCommandForFile(relativePath, root);
  if (!spec) return { ok: false, error: "invalid" };
  // Windows: npx/npm are .cmd shims that spawn() can't launch directly.
  if (IS_WIN && !spec.shell) spec = { shell: [spec.cmd, ...spec.args].map(quoteArg).join(" ") };

  const cwd = root;
  const cols = payload?.cols || 100;
  const rows = payload?.rows || 24;

  if (pty) {
    const sh = spec.shell ? commandShell(spec.shell) : { file: spec.cmd, args: spec.args };
    const proc = pty.spawn(sh.file, sh.args, {
      name: "xterm-256color",
      cols,
      rows,
      cwd,
      env: { ...process.env, TERM: "xterm-256color", COLORTERM: "truecolor" },
    });
    const id = attachPtySession(win, proc, { kind: "run" });
    return { ok: true, id, label: spec.shell || `${spec.cmd} ${relativePath}`, pty: true };
  }

  let child;
  if (spec.shell) {
    const sh = commandShell(spec.shell);
    child = spawn(sh.file, sh.args, { cwd, env: process.env });
  } else {
    child = spawn(spec.cmd, spec.args, { cwd, env: process.env });
  }
  const id = attachChildSession(win, child, { kind: "run" });
  return { ok: true, id, label: `Run ${relativePath}`, pty: false };
});

ipcMain.handle("ide:startShell", async (event, payload) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  const cwd = payload?.cwd && fssync.existsSync(payload.cwd) ? payload.cwd : os.homedir();
  const cols = payload?.cols || 100;
  const rows = payload?.rows || 28;

  if (pty) {
    const sh = interactiveShell();
    const proc = pty.spawn(sh.file, sh.args, {
      name: "xterm-256color",
      cols,
      rows,
      cwd,
      env: { ...process.env, TERM: "xterm-256color", COLORTERM: "truecolor" },
    });
    const id = attachPtySession(win, proc, { kind: "shell" });
    return { ok: true, id, pty: true, cwd };
  }

  const sh = interactiveShell();
  const child = spawn(sh.file, sh.args, {
    cwd,
    env: { ...process.env, TERM: "xterm-256color" },
  });
  const id = attachChildSession(win, child, { kind: "shell" });
  return { ok: true, id, pty: false, cwd };
});

ipcMain.handle("ide:startSsh", async (event, payload) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  const target = (payload?.target || "").trim();
  if (!target) return { ok: false, error: "missing_target" };
  const cols = payload?.cols || 100;
  const rows = payload?.rows || 28;
  const args = [];
  if (payload?.port) args.push("-p", String(payload.port));
  args.push(target);

  if (pty) {
    const proc = pty.spawn("ssh", ["-tt", ...args], {
      name: "xterm-256color",
      cols,
      rows,
      cwd: os.homedir(),
      env: { ...process.env, TERM: "xterm-256color", COLORTERM: "truecolor" },
    });
    const id = attachPtySession(win, proc, { kind: "ssh", target });
    return { ok: true, id, label: `SSH ${target}`, pty: true };
  }

  const child = spawn("ssh", ["-tt", ...args], {
    cwd: os.homedir(),
    env: { ...process.env, TERM: "xterm-256color" },
  });
  const id = attachChildSession(win, child, { kind: "ssh", target });
  return { ok: true, id, label: `SSH ${target}`, pty: false };
});

ipcMain.handle("ide:termWrite", async (_event, payload) => {
  const session = sessions.get(payload?.id);
  if (!session) return { ok: false };
  const data = payload.data ?? "";
  if (session.kind === "pty") {
    session.proc.write(data);
    return { ok: true };
  }
  if (session.proc.stdin?.writable) {
    session.proc.stdin.write(data);
    return { ok: true };
  }
  return { ok: false };
});

ipcMain.handle("ide:termResize", async (_event, payload) => {
  const session = sessions.get(payload?.id);
  if (!session || session.kind !== "pty") return { ok: false };
  const cols = Math.max(20, payload.cols || 80);
  const rows = Math.max(5, payload.rows || 24);
  try {
    session.proc.resize(cols, rows);
    return { ok: true };
  } catch {
    return { ok: false };
  }
});

ipcMain.handle("ide:termKill", async (_event, payload) => {
  const session = sessions.get(payload?.id);
  if (!session) return { ok: false };
  try {
    if (session.kind === "pty") session.proc.kill();
    else session.proc.kill("SIGTERM");
  } catch { /* */ }
  sessions.delete(payload.id);
  return { ok: true };
});

ipcMain.handle("ide:openExternal", async (_event, payload) => {
  if (payload?.url) await shell.openExternal(payload.url);
  return { ok: true };
});

/** Output of sessions the agent started, kept so a tab opened a moment later can show it from the start. */
const sessionBacklog = new Map();

/** Start a long-running command for the agent in its own terminal session. */
function startAgentProcess(win, command, cwd) {
  const sh = commandShell(command);
  let buffer = "";
  let exitCode = null;
  const keep = (data) => {
    buffer += data;
    if (buffer.length > 200000) buffer = buffer.slice(-200000);
  };
  let id;
  let stop;
  if (pty) {
    const proc = pty.spawn(sh.file, sh.args, {
      name: "xterm-256color",
      cols: 120,
      rows: 30,
      cwd,
      env: { ...process.env, TERM: "xterm-256color", COLORTERM: "truecolor" },
    });
    proc.onData(keep);
    proc.onExit(({ exitCode: code }) => { exitCode = code ?? 0; });
    id = attachPtySession(win, proc, { kind: "agent" });
    stop = () => { try { proc.kill(); } catch { /* gone */ } };
  } else {
    const child = spawn(sh.file, sh.args, { cwd, env: process.env });
    child.stdout?.on("data", (b) => keep(b.toString()));
    child.stderr?.on("data", (b) => keep(b.toString()));
    child.on("close", (code) => { exitCode = code ?? 0; });
    id = attachChildSession(win, child, { kind: "agent" });
    stop = () => { try { child.kill(); } catch { /* gone */ } };
  }
  sessionBacklog.set(id, () => buffer);
  if (!win.isDestroyed()) win.webContents.send("ide:agent-terminal", { id, title: command });
  return {
    id,
    output: () => buffer,
    running: () => exitCode === null,
    exitCode: () => exitCode,
    stop,
  };
}

ipcMain.handle("ide:termBacklog", async (_event, payload) => {
  const read = sessionBacklog.get(payload?.id);
  return { data: read ? read() : "" };
});

/** Shell commands the agent is waiting on the user to allow: id -> resolve. */
const pendingApprovals = new Map();

ipcMain.handle("ide:agentApprove", async (_event, payload) => {
  const resolve = pendingApprovals.get(payload?.id);
  if (!resolve) return { ok: false };
  pendingApprovals.delete(payload.id);
  resolve(payload.decision === "always" ? "always" : payload.decision === "once" || payload.decision === true);
  return { ok: true };
});

ipcMain.handle("ide:agentRun", async (event, payload) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  const { root, task, token, model, provider, images } = payload || {};
  const hasImages = Array.isArray(images) && images.length > 0;
  if (!root || (!task && !hasImages)) return { ok: false, error: "missing_task" };
  const { runAgentLoop } = require("./agent/loop");
  const result = await runAgentLoop({
    root,
    task: task || "",
    token,
    model,
    provider,
    images: hasImages ? images : [],
    onProgress: (p) => {
      if (!win?.isDestroyed()) win.webContents.send("ide:agent-progress", p);
    },
    history: Array.isArray(payload?.history) ? payload.history : [],
    // Long-running commands open in a terminal tab the user can watch.
    startProcess: (command, cwd) => startAgentProcess(win, command, cwd),
    // Show the command in the agent panel and wait for Allow / Deny.
    approveCommand: (command) =>
      new Promise((resolve) => {
        if (!win || win.isDestroyed()) return resolve(false);
        const id = `cmd-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        pendingApprovals.set(id, resolve);
        win.webContents.send("ide:agent-approval", { id, command });
      }),
  });
  // Anything still waiting when the run ends counts as denied.
  for (const [id, resolve] of pendingApprovals) { resolve(false); pendingApprovals.delete(id); }
  // refresh workspace listing after agent edits
  if (result.ok) {
    try {
      const ws = await loadWorkspace(root);
      if (!win?.isDestroyed()) win.webContents.send("ide:workspace-refresh", ws);
    } catch { /* */ }
  }
  return result;
});

const TATAI_API_BASE = process.env.TATAI_API_BASE || "https://www.tatai.cloud";

/** The signed-in user's plan and usage, from the same server the agent talks to. */
ipcMain.handle("ide:userProfile", async (_event, payload) => {
  const token = payload?.token;
  if (!token) return { ok: false, error: "login_required" };
  const headers = { "Content-Type": "application/json", Authorization: `Bearer ${token}` };
  try {
    await fetch(`${TATAI_API_BASE}/api/user`, {
      method: "POST",
      headers,
      body: JSON.stringify({ email: payload.email || "", name: payload.name || "" }),
    });
    const res = await fetch(`${TATAI_API_BASE}/api/user`, { headers });
    if (!res.ok) return { ok: false, error: `http_${res.status}` };
    return { ok: true, profile: await res.json() };
  } catch {
    return { ok: false, error: "network_error" };
  }
});

ipcMain.handle("ide:complete", async (_event, payload) => {
  const { requestCompletion } = require("./agent/complete");
  return requestCompletion(payload || {});
});

ipcMain.handle("ide:ollamaStatus", async () => {
  const { getOllamaStatus } = require("./agent/ollama");
  return getOllamaStatus();
});

ipcMain.handle("ide:ollamaPull", async (event, payload) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  const { pullOllamaModel } = require("./agent/ollama");
  const model = payload?.model;
  return pullOllamaModel(model, (p) => {
    if (!win?.isDestroyed()) win.webContents.send("ide:ollama-pull-progress", { model, ...p });
  });
});

ipcMain.handle("ide:agentToolLog", async () => {
  const { getToolLog } = require("./agent/tools");
  return { log: getToolLog() };
});

ipcMain.handle("ide:agentCancel", async () => {
  const { requestCancel } = require("./agent/control");
  requestCancel();
  for (const [id, resolve] of pendingApprovals) { resolve(false); pendingApprovals.delete(id); }
  return { ok: true };
});

ipcMain.handle("ide:getMaxConfig", async () => {
  const { getMaxStatus } = require("./agent/maxProvider");
  return getMaxStatus();
});

ipcMain.handle("ide:setMaxConfig", async (_event, payload) => {
  const { writeMaxConfig } = require("./agent/maxProvider");
  return writeMaxConfig(payload || {});
});

ipcMain.handle("ide:listPendingEdits", async () => {
  const { listPendingEdits } = require("./agent/pendingEdits");
  return { edits: listPendingEdits() };
});

ipcMain.handle("ide:acceptEdit", async (event, payload) => {
  const { acceptEdit, listPendingEdits } = require("./agent/pendingEdits");
  const root = payload?.root;
  const rel = payload?.path;
  if (!root || !rel) return { ok: false, error: "missing" };
  const result = await acceptEdit(root, rel);
  const win = BrowserWindow.fromWebContents(event.sender);
  try {
    const ws = await loadWorkspace(root);
    if (!win?.isDestroyed()) win.webContents.send("ide:workspace-refresh", ws);
  } catch { /* */ }
  return { ...result, edits: listPendingEdits() };
});

ipcMain.handle("ide:rejectEdit", async (event, payload) => {
  const { rejectEdit, listPendingEdits } = require("./agent/pendingEdits");
  const root = payload?.root;
  const rel = payload?.path;
  if (!root || !rel) return { ok: false, error: "missing" };
  const result = await rejectEdit(root, rel);
  const win = BrowserWindow.fromWebContents(event.sender);
  try {
    const ws = await loadWorkspace(root);
    if (!win?.isDestroyed()) win.webContents.send("ide:workspace-refresh", ws);
  } catch { /* */ }
  return { ...result, edits: listPendingEdits() };
});

ipcMain.handle("ide:acceptAllEdits", async (event, payload) => {
  const { acceptAll, listPendingEdits } = require("./agent/pendingEdits");
  const root = payload?.root;
  if (!root) return { ok: false, error: "missing" };
  const result = await acceptAll(root);
  const win = BrowserWindow.fromWebContents(event.sender);
  try {
    const ws = await loadWorkspace(root);
    if (!win?.isDestroyed()) win.webContents.send("ide:workspace-refresh", ws);
  } catch { /* */ }
  return { ...result, edits: listPendingEdits() };
});

ipcMain.handle("ide:undoLastRun", async (event, payload) => {
  const { undoLastRun } = require("./agent/pendingEdits");
  const root = payload?.root;
  if (!root) return { ok: false, error: "missing" };
  const result = await undoLastRun(root);
  const win = BrowserWindow.fromWebContents(event.sender);
  try {
    const ws = await loadWorkspace(root);
    if (!win?.isDestroyed()) win.webContents.send("ide:workspace-refresh", ws);
  } catch { /* */ }
  return result;
});

ipcMain.handle("ide:rejectAllEdits", async (event, payload) => {
  const { rejectAll, listPendingEdits } = require("./agent/pendingEdits");
  const root = payload?.root;
  if (!root) return { ok: false, error: "missing" };
  const result = await rejectAll(root);
  const win = BrowserWindow.fromWebContents(event.sender);
  try {
    const ws = await loadWorkspace(root);
    if (!win?.isDestroyed()) win.webContents.send("ide:workspace-refresh", ws);
  } catch { /* */ }
  return { ...result, edits: listPendingEdits() };
});

function ideCmd(label, accelerator, id) {
  return {
    label,
    accelerator,
    click: (_i, win) => win?.webContents.send("ide:menu-command", id),
  };
}

app.whenReady().then(async () => {
  if (!UI_DEV) {
    try {
      await startUiServer();
    } catch (e) {
      console.error(e);
    }
  }

  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      {
        label: app.name,
        submenu: [
          { role: "about" },
          { type: "separator" },
          { role: "services" },
          { type: "separator" },
          { role: "hide" },
          { role: "hideOthers" },
          { role: "unhide" },
          { type: "separator" },
          { role: "quit" },
        ],
      },
      {
        label: "File",
        submenu: [
          {
            label: "Open Folder…",
            accelerator: "CmdOrCtrl+O",
            click: (_i, win) => win?.webContents.send("ide:menu-open-folder"),
          },
          {
            label: "Save",
            accelerator: "CmdOrCtrl+S",
            click: (_i, win) => win?.webContents.send("ide:menu-save"),
          },
          { type: "separator" },
          {
            label: "Run File",
            accelerator: "CmdOrCtrl+R",
            click: (_i, win) => win?.webContents.send("ide:menu-run"),
          },
          { type: "separator" },
          ideCmd("Quick Open File…", "CmdOrCtrl+P", "quickOpen"),
          ideCmd("Close Tab", "CmdOrCtrl+W", "closeTab"),
          { label: "Close Window", accelerator: "CmdOrCtrl+Shift+W", role: "close" },
        ],
      },
      { role: "editMenu" },
      {
        label: "View",
        submenu: [
          ideCmd("Command Palette…", "CmdOrCtrl+Shift+P", "commandPalette"),
          ideCmd("Search in Files", "CmdOrCtrl+Shift+F", "searchFiles"),
          { type: "separator" },
          ideCmd("Toggle Sidebar", "CmdOrCtrl+B", "toggleSidebar"),
          ideCmd("Toggle Terminal", "CmdOrCtrl+J", "toggleTerminal"),
          ideCmd("Toggle Agent", "CmdOrCtrl+Alt+B", "toggleAgent"),
          { type: "separator" },
          { role: "resetZoom" },
          { role: "zoomIn" },
          { role: "zoomOut" },
          { type: "separator" },
          { role: "togglefullscreen" },
          { label: "Reload Window", accelerator: "CmdOrCtrl+Shift+R", role: "reload" },
          { label: "Developer Tools", accelerator: "Alt+CmdOrCtrl+I", role: "toggleDevTools" },
        ],
      },
      {
        label: "Go",
        submenu: [
          ideCmd("Back", "Ctrl+-", "goBack"),
          ideCmd("Forward", "Ctrl+Shift+-", "goForward"),
          { type: "separator" },
          ideCmd("Go to File…", undefined, "quickOpen"),
          ideCmd("Go to Definition", "F12", "goToDef"),
          ideCmd("Find All References", "Shift+F12", "findRefs"),
        ],
      },
      {
        label: "Agent",
        submenu: [
          ideCmd("Add Selection to Chat", "CmdOrCtrl+L", "addSelection"),
          ideCmd("Focus Agent Input", "CmdOrCtrl+I", "focusAgent"),
          ideCmd("New Agent Chat", "CmdOrCtrl+Shift+L", "newChat"),
          ideCmd("Review Changes", "CmdOrCtrl+Shift+E", "review"),
        ],
      },
      {
        label: "Terminal",
        submenu: [
          {
            label: "New Terminal",
            accelerator: "Ctrl+`",
            click: (_i, win) => win?.webContents.send("ide:menu-terminal"),
          },
        ],
      },
      { role: "windowMenu" },
    ])
  );

  createWindow();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => {
  for (const session of sessions.values()) {
    try {
      if (session.kind === "pty") session.proc.kill();
      else session.proc.kill();
    } catch { /* */ }
  }
  sessions.clear();
  if (process.platform !== "darwin") app.quit();
});

app.on("before-quit", () => {
  try { uiServer?.close(); } catch { /* */ }
});
