const fs = require("fs/promises");
const fssync = require("fs");
const path = require("path");
const { spawn } = require("child_process");
const { resolveInRoot, isSecretPath, blockedReason, isAutoApproved, isAutoStart } = require("./safety");
const { isCancelled, setRunningKill, requestCommandApproval, startProcess, getProcess } = require("./control");
const { commandShell } = require("../platform-shell");

const SKIP = new Set([
  "node_modules", ".git", "dist", "build", ".next", "coverage",
  ".turbo", ".vercel", "vendor", "__pycache__",
  "Pods", "DerivedData", "Carthage", ".dart_tool", ".pub-cache", ".symlinks", "ephemeral",
  ".gradle", ".cxx", ".kotlin", "target", "venv", ".venv", ".tox", ".mypy_cache",
  ".pytest_cache", ".nuxt", ".svelte-kit", ".parcel-cache", ".expo", "bower_components",
]);

const toolLog = [];

function logTool(name, input, ok, detail) {
  const entry = {
    at: new Date().toISOString(),
    name,
    input,
    ok,
    detail: typeof detail === "string" ? detail.slice(0, 2000) : detail,
  };
  toolLog.push(entry);
  if (toolLog.length > 500) toolLog.shift();
  return entry;
}

function getToolLog() {
  return [...toolLog];
}

function clearToolLog() {
  toolLog.length = 0;
}

async function walkPaths(root, rel = "", out = [], limit = 4000) {
  if (out.length >= limit) return out;
  const abs = path.join(root, rel);
  let entries;
  try {
    entries = await fs.readdir(abs, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (out.length >= limit) break;
    if (SKIP.has(entry.name) || entry.name.startsWith(".")) continue;
    const childRel = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      out.push({ path: childRel, type: "dir" });
      await walkPaths(root, childRel, out, limit);
    } else if (entry.isFile()) {
      if (isSecretPath(childRel)) continue;
      out.push({ path: childRel, type: "file" });
    }
  }
  return out;
}

async function list_files({ root, dir = "." }) {
  const abs = resolveInRoot(root, dir);
  const entries = await fs.readdir(abs, { withFileTypes: true });
  const items = entries
    .filter((e) => !SKIP.has(e.name) && !e.name.startsWith("."))
    .filter((e) => !(e.isFile() && isSecretPath(path.join(dir, e.name))))
    .map((e) => ({
      name: e.name,
      path: dir === "." ? e.name : `${dir.replace(/\/$/, "")}/${e.name}`,
      type: e.isDirectory() ? "dir" : "file",
    }))
    .sort((a, b) => {
      if (a.type !== b.type) return a.type === "dir" ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
  logTool("list_files", { dir }, true, `${items.length} items`);
  return { items };
}

async function read_file({ root, path: rel, maxChars = 40000, startLine, endLine }) {
  if (isSecretPath(rel)) {
    logTool("read_file", { path: rel }, false, "secret_blocked");
    throw new Error("secret_file_blocked");
  }
  const abs = resolveInRoot(root, rel);
  const st = await fs.stat(abs);
  if (st.size > 1_500_000) throw new Error("file_too_large");
  let content = await fs.readFile(abs, "utf8");
  const totalLines = content.split("\n").length;
  // Optional line range, so a large file can be read in pieces.
  const from = Number.isInteger(startLine) && startLine > 0 ? startLine : null;
  const to = Number.isInteger(endLine) && endLine > 0 ? endLine : null;
  if (from || to) {
    content = content.split("\n").slice((from ?? 1) - 1, to ?? undefined).join("\n");
  }
  let truncated = false;
  if (content.length > maxChars) {
    content = content.slice(0, maxChars) + "\n…[truncated]";
    truncated = true;
  }
  logTool("read_file", { path: rel }, true, `${content.length} chars`);
  return {
    path: rel,
    content,
    totalLines,
    ...(from || to ? { startLine: from ?? 1, endLine: Math.min(to ?? totalLines, totalLines) } : {}),
    ...(truncated ? { truncated: true, hint: "Use startLine/endLine to read the rest." } : {}),
  };
}

async function search_code({ root, query, maxResults = 40 }) {
  const q = (query || "").trim();
  if (!q) return { matches: [] };
  const files = (await walkPaths(root)).filter((f) => f.type === "file");
  const matches = [];
  const lower = q.toLowerCase();
  for (const f of files) {
    if (matches.length >= maxResults) break;
    if (isSecretPath(f.path)) continue;
    // path hit
    if (f.path.toLowerCase().includes(lower)) {
      matches.push({ path: f.path, line: 0, preview: `[path match] ${f.path}` });
      continue;
    }
    try {
      const abs = resolveInRoot(root, f.path);
      const st = await fs.stat(abs);
      if (st.size > 400_000) continue;
      const text = await fs.readFile(abs, "utf8");
      const lines = text.split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        if (lines[i].toLowerCase().includes(lower)) {
          matches.push({
            path: f.path,
            line: i + 1,
            preview: lines[i].trim().slice(0, 200),
          });
          if (matches.length >= maxResults) break;
        }
      }
    } catch {
      /* skip binary */
    }
  }
  logTool("search_code", { query: q }, true, `${matches.length} matches`);
  return { matches };
}

async function create_file({ root, path: rel, content = "" }) {
  if (isSecretPath(rel)) throw new Error("secret_file_blocked");
  const abs = resolveInRoot(root, rel);
  if (fssync.existsSync(abs)) throw new Error("file_exists");
  const { trackEdit } = require("./pendingEdits");
  await fs.mkdir(path.dirname(abs), { recursive: true });
  await fs.writeFile(abs, content, "utf8");
  trackEdit({ path: rel, before: "", after: content, existed: false });
  logTool("create_file", { path: rel }, true, "created");
  return { ok: true, path: rel, pendingReview: true };
}

async function apply_patch({ root, path: rel, content }) {
  if (isSecretPath(rel)) throw new Error("secret_file_blocked");
  if (typeof content !== "string") throw new Error("missing_content");
  const abs = resolveInRoot(root, rel);
  const { trackEdit, readTextSafe } = require("./pendingEdits");
  const existed = fssync.existsSync(abs);
  const before = await readTextSafe(abs);
  // A file we cannot read back (binary or very large) could not be restored on Reject.
  if (existed && before === null) throw new Error("cannot_edit_binary_or_large_file");
  await fs.mkdir(path.dirname(abs), { recursive: true });
  await fs.writeFile(abs, content, "utf8");
  trackEdit({ path: rel, before: before ?? "", after: content, existed });
  logTool("apply_patch", { path: rel }, true, `${content.length} chars`);
  return { ok: true, path: rel, pendingReview: true };
}

/**
 * Change part of a file: replace one exact piece of text with another.
 * Far cheaper and safer than rewriting the whole file with apply_patch.
 */
async function edit_file({ root, path: rel, old_string, new_string, replace_all = false }) {
  if (isSecretPath(rel)) throw new Error("secret_file_blocked");
  if (typeof old_string !== "string" || typeof new_string !== "string") throw new Error("missing_old_or_new_string");
  if (old_string === "") throw new Error("old_string_empty: use create_file or apply_patch to write a whole file");
  if (old_string === new_string) throw new Error("old_and_new_are_identical");
  const abs = resolveInRoot(root, rel);
  const { trackEdit, readTextSafe } = require("./pendingEdits");
  if (!fssync.existsSync(abs)) throw new Error("file_not_found");
  const before = await readTextSafe(abs);
  if (before === null) throw new Error("cannot_edit_binary_or_large_file");

  const count = before.split(old_string).length - 1;
  if (count === 0) {
    logTool("edit_file", { path: rel }, false, "old_string not found");
    return { error: "old_string_not_found", hint: "The text must match the file exactly, including spaces and line breaks. Read the file again and copy the text from it." };
  }
  if (count > 1 && !replace_all) {
    logTool("edit_file", { path: rel }, false, `old_string matches ${count} places`);
    return { error: "old_string_not_unique", matches: count, hint: "Include more surrounding lines so it matches one place, or set replace_all to true." };
  }
  // split/join treats the replacement literally (no $-patterns as in String.replace).
  const after = replace_all ? before.split(old_string).join(new_string) : before.replace(old_string, () => new_string);
  await fs.writeFile(abs, after, "utf8");
  trackEdit({ path: rel, before, after, existed: true });
  logTool("edit_file", { path: rel }, true, `${count} replacement${count === 1 ? "" : "s"}`);
  return { ok: true, path: rel, replacements: replace_all ? count : 1, pendingReview: true };
}

async function delete_file({ root, path: rel }) {
  if (isSecretPath(rel)) throw new Error("secret_file_blocked");
  const abs = resolveInRoot(root, rel);
  const { trackEdit, readTextSafe } = require("./pendingEdits");
  if (!fssync.existsSync(abs)) throw new Error("file_not_found");
  const before = await readTextSafe(abs);
  if (before === null) throw new Error("cannot_delete_binary_or_large_file");
  await fs.unlink(abs);
  trackEdit({ path: rel, before, after: "", existed: true, deleted: true });
  logTool("delete_file", { path: rel }, true, "deleted");
  return { ok: true, path: rel, pendingReview: true };
}

function runSpawn(cmd, args, cwd, timeoutMs = 120000) {
  return new Promise((resolve) => {
    // Own process group: on timeout or Stop the command AND everything it started is ended.
    const child = spawn(cmd, args, { cwd, env: process.env, shell: false, detached: process.platform !== "win32" });
    let stdout = "";
    let stderr = "";
    let done = false;
    const killTree = (signal = "SIGTERM") => {
      try {
        if (process.platform === "win32") spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"]);
        else process.kill(-child.pid, signal);
      } catch { /* already exited */ }
    };
    const finish = (result) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      setRunningKill(null);
      resolve(result);
    };
    const timer = setTimeout(() => {
      killTree();
      setTimeout(() => killTree("SIGKILL"), 2000).unref?.();
      finish({ code: 124, stdout, stderr: stderr + "\n[timed out and was stopped]" });
    }, timeoutMs);
    setRunningKill(() => {
      killTree();
      setTimeout(() => killTree("SIGKILL"), 2000).unref?.();
      finish({ code: 130, stdout, stderr: stderr + "\n[stopped by user]" });
    });
    child.stdout.on("data", (b) => { stdout += b.toString(); if (stdout.length > 80000) stdout = stdout.slice(-80000); });
    child.stderr.on("data", (b) => { stderr += b.toString(); if (stderr.length > 80000) stderr = stderr.slice(-80000); });
    child.on("close", (code) => finish({ code: code ?? 1, stdout, stderr }));
    child.on("error", (e) => finish({ code: 1, stdout, stderr: String(e.message || e) }));
  });
}

/**
 * Run a shell command for the agent.
 * - never-allowed commands are refused outright;
 * - a short list of plain test/build/read-only commands runs on its own;
 * - anything else is shown to the user, who approves or denies it.
 */
async function run_command({ root, command, timeoutMs = 120000, trusted = false }) {
  if (typeof command !== "string" || !command.trim()) throw new Error("missing_command");
  const why = blockedReason(command);
  if (why) {
    logTool("run_command", { command }, false, `blocked: ${why}`);
    return { error: "command_blocked", reason: why, hint: "This command is never allowed. Use the file tools or a different approach." };
  }
  if (!trusted && !isAutoApproved(command)) {
    const approved = await requestCommandApproval(command);
    if (!approved) {
      logTool("run_command", { command }, false, "denied by user");
      return { error: "command_denied", hint: "The user did not approve this command. Do not retry it; continue without it or explain what you need." };
    }
  }
  if (isCancelled()) return { error: "cancelled" };
  const cwd = resolveInRoot(root, ".");
  const sh = commandShell(command);
  const result = await runSpawn(sh.file, sh.args, cwd, Math.min(Math.max(Number(timeoutMs) || 120000, 1000), 600000));
  logTool("run_command", { command }, result.code === 0, `exit ${result.code}`);
  return {
    exitCode: result.code,
    stdout: result.stdout.slice(0, 40000),
    stderr: result.stderr.slice(0, 20000),
  };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Terminal output as plain text for the model: no colour codes, last part only. */
function plainTail(text, max = 6000) {
  const clean = String(text || "")
    .replace(/\x1b\[[0-9;?]*[ -\/]*[@-~]/g, "")
    .replace(/\x1b\][^\x07]*(\x07|\x1b\\)/g, "")
    .replace(/\r(?!\n)/g, "\n");
  return clean.length > max ? "…" + clean.slice(-max) : clean;
}

/**
 * Start a command that keeps running (dev server, watcher) in a terminal tab the
 * user can see. Returns after a few seconds with what it printed so far; the
 * process keeps running. run_command would wait for it to exit and time out.
 */
async function start_process({ root, command, waitSeconds = 6 }) {
  if (typeof command !== "string" || !command.trim()) throw new Error("missing_command");
  const why = blockedReason(command);
  if (why) return { error: "command_blocked", reason: why };
  if (!isAutoStart(command) && !isAutoApproved(command)) {
    const approved = await requestCommandApproval(command);
    if (!approved) {
      logTool("start_process", { command }, false, "denied by user");
      return { error: "command_denied", hint: "The user did not approve this command. Do not retry it." };
    }
  }
  if (isCancelled()) return { error: "cancelled" };
  const proc = startProcess(command, resolveInRoot(root, "."));
  if (!proc) return { error: "not_available", hint: "Long-running processes are not available here. Tell the user the command to run in the terminal." };

  // Give it a moment to print its address or its error.
  const until = Date.now() + Math.min(Math.max(Number(waitSeconds) || 6, 2), 20) * 1000;
  while (Date.now() < until && proc.running() && !isCancelled()) await sleep(250);
  logTool("start_process", { command }, true, proc.running() ? "running" : `exited ${proc.exitCode()}`);
  return {
    processId: proc.id,
    running: proc.running(),
    ...(proc.running() ? {} : { exitCode: proc.exitCode() }),
    output: plainTail(proc.output()),
    hint: proc.running()
      ? "Still running in a terminal tab. Look for the local address in the output and tell the user. Use read_process to see more."
      : "The process has already exited. Read the output to see why.",
  };
}

async function read_process({ processId, waitSeconds = 0 }) {
  const proc = getProcess(processId);
  if (!proc) return { error: "process_not_found" };
  const until = Date.now() + Math.min(Math.max(Number(waitSeconds) || 0, 0), 20) * 1000;
  while (Date.now() < until && proc.running() && !isCancelled()) await sleep(250);
  return {
    processId: proc.id,
    running: proc.running(),
    ...(proc.running() ? {} : { exitCode: proc.exitCode() }),
    output: plainTail(proc.output()),
  };
}

async function stop_process({ processId }) {
  const proc = getProcess(processId);
  if (!proc) return { error: "process_not_found" };
  proc.stop();
  logTool("stop_process", { processId }, true, "stopped");
  return { ok: true, processId: proc.id };
}

async function run_tests({ root }) {
  const cwd = resolveInRoot(root, ".");
  const has = (f) => fssync.existsSync(path.join(cwd, f));
  let command = null;
  if (has("package.json")) {
    let scripts = {};
    try { scripts = JSON.parse(fssync.readFileSync(path.join(cwd, "package.json"), "utf8")).scripts || {}; } catch { /* */ }
    if (scripts.test && !/no test specified/.test(scripts.test)) command = "npm test --silent";
  }
  if (!command && (has("pytest.ini") || has("pyproject.toml") || has("tests") || has("conftest.py"))) command = "pytest -q";
  if (!command && has("Cargo.toml")) command = "cargo test";
  if (!command && has("go.mod")) command = "go test ./...";
  if (!command) {
    logTool("run_tests", {}, false, "no test command found");
    return { error: "no_tests_found", hint: "This project has no test command (no npm test script, pytest, cargo or go tests). Do not keep calling run_tests." };
  }
  const result = await run_command({ root, command, timeoutMs: 180000, trusted: true });
  logTool("run_tests", { command }, result.exitCode === 0, `exit ${result.exitCode}`);
  return { command, ...result };
}

async function git_status({ root }) {
  return run_command({ root, command: "git status --short --branch", trusted: true });
}

async function git_diff({ root }) {
  return run_command({ root, command: "git diff --stat && git diff", trusted: true });
}

const HANDLERS = {
  list_files,
  read_file,
  search_code,
  create_file,
  apply_patch,
  edit_file,
  delete_file,
  run_command,
  start_process,
  read_process,
  stop_process,
  run_tests,
  git_status,
  git_diff,
};

async function executeTool(name, args, root) {
  const fn = HANDLERS[name];
  if (!fn) {
    logTool(name, args, false, "unknown_tool");
    return { error: `unknown_tool:${name}` };
  }
  try {
    return await fn({ ...args, root });
  } catch (e) {
    logTool(name, args, false, String(e.message || e));
    return { error: String(e.message || e) };
  }
}

const TOOL_DEFINITIONS = [
  { type: "function", function: { name: "list_files", description: "List files/dirs in a folder relative to project root", parameters: { type: "object", properties: { dir: { type: "string" } } } } },
  { type: "function", function: { name: "read_file", description: "Read a text file from the project. For large files pass startLine and endLine (1-based, inclusive) to read one part.", parameters: { type: "object", properties: { path: { type: "string" }, maxChars: { type: "number" }, startLine: { type: "integer" }, endLine: { type: "integer" } }, required: ["path"] } } },
  { type: "function", function: { name: "edit_file", description: "Change part of an existing file by replacing one exact piece of text. Preferred way to edit existing files. old_string must match the file exactly and, unless replace_all is true, match only one place; include a few surrounding lines to make it unique.", parameters: { type: "object", properties: { path: { type: "string" }, old_string: { type: "string" }, new_string: { type: "string" }, replace_all: { type: "boolean" } }, required: ["path", "old_string", "new_string"] } } },
  { type: "function", function: { name: "search_code", description: "Search keyword in codebase paths and file contents", parameters: { type: "object", properties: { query: { type: "string" }, maxResults: { type: "number" } }, required: ["query"] } } },
  { type: "function", function: { name: "create_file", description: "Create a new file with content", parameters: { type: "object", properties: { path: { type: "string" }, content: { type: "string" } }, required: ["path", "content"] } } },
  { type: "function", function: { name: "apply_patch", description: "Replace the ENTIRE content of a file. Use only for small files or full rewrites; use edit_file to change part of a file", parameters: { type: "object", properties: { path: { type: "string" }, content: { type: "string" } }, required: ["path", "content"] } } },
  { type: "function", function: { name: "delete_file", description: "Delete a file in the project", parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] } } },
  { type: "function", function: { name: "run_command", description: "Run a shell command in the project root. Plain test/build/lint and read-only git commands run immediately; any other command is shown to the user for approval first, so keep commands short and explain-able. Never use it to read secret files or anything outside the project.", parameters: { type: "object", properties: { command: { type: "string" } }, required: ["command"] } } },
  { type: "function", function: { name: "start_process", description: "Start a command that keeps running, such as a dev server (npm run dev, npm start, python -m http.server). It opens in a terminal tab the user can see and keeps running after this call returns with its first output. Use this, not run_command, to run or start the project.", parameters: { type: "object", properties: { command: { type: "string" }, waitSeconds: { type: "number", description: "Seconds to wait for first output (2-20, default 6)" } }, required: ["command"] } } },
  { type: "function", function: { name: "read_process", description: "Read the latest output of a process started with start_process, and whether it is still running.", parameters: { type: "object", properties: { processId: { type: "number" }, waitSeconds: { type: "number" } }, required: ["processId"] } } },
  { type: "function", function: { name: "stop_process", description: "Stop a process started with start_process.", parameters: { type: "object", properties: { processId: { type: "number" } }, required: ["processId"] } } },
  { type: "function", function: { name: "run_tests", description: "Detect and run project tests (npm test / pytest / cargo test)", parameters: { type: "object", properties: {} } } },
  { type: "function", function: { name: "git_status", description: "Show git status", parameters: { type: "object", properties: {} } } },
  { type: "function", function: { name: "git_diff", description: "Show git diff", parameters: { type: "object", properties: {} } } },
];

module.exports = {
  executeTool,
  TOOL_DEFINITIONS,
  getToolLog,
  clearToolLog,
  walkPaths,
};
