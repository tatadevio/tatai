const fs = require("fs/promises");
const fssync = require("fs");
const path = require("path");
const { spawn } = require("child_process");
const { resolveInRoot, isSecretPath } = require("./safety");

/** @type {Map<string, PendingEdit>} */
const pending = new Map();

// Every agent run gets a number, so accepted changes can be undone run by run.
let currentRun = 0;
/** Accepted edits, newest last: what Undo needs to put files back. */
const acceptedLog = [];

function beginRun() {
  currentRun += 1;
  return currentRun;
}

/**
 * @typedef {{
 *  id: string,
 *  path: string,
 *  before: string,
 *  after: string,
 *  kind: 'create'|'modify'|'delete',
 *  status: 'pending'|'accepted'|'rejected',
 *  at: string
 * }} PendingEdit
 */

function editId(rel) {
  return `edit-${Buffer.from(rel).toString("base64url").slice(0, 24)}`;
}

function clearPendingEdits() {
  pending.clear();
}

function listPendingEdits() {
  return [...pending.values()]
    .filter((e) => e.status === "pending")
    .sort((a, b) => a.path.localeCompare(b.path));
}

function getPendingEdit(rel) {
  return pending.get(rel) || null;
}

async function readTextSafe(abs) {
  try {
    if (!fssync.existsSync(abs)) return null;
    const st = await fs.stat(abs);
    if (!st.isFile() || st.size > 2_000_000) return null;
    return await fs.readFile(abs, "utf8");
  } catch {
    return null;
  }
}

/**
 * Record a write that already happened (or is about to).
 * Call with beforeContent captured BEFORE mutating disk.
 *
 * `existed` says whether the file was on disk before the first edit. It, not
 * the text, decides create vs modify: an existing empty file is a modify, and
 * a brand-new empty file is still a create that Reject can undo.
 */
function trackEdit({ path: rel, before, after, existed, deleted }) {
  if (!rel || isSecretPath(rel)) return null;
  const existing = pending.get(rel);
  const beforeText = existing ? existing.before : (before ?? "");
  const existedBefore = existing ? existing.existed : (existed ?? beforeText !== "");
  const afterText = after ?? "";
  const nowDeleted = !!deleted;

  let kind = "modify";
  if (!existedBefore) kind = "create";
  else if (nowDeleted) kind = "delete";

  // Back to exactly how it started: nothing left to review.
  const unchanged = existedBefore ? (!nowDeleted && beforeText === afterText) : !!deleted;
  if (unchanged) {
    pending.delete(rel);
    return null;
  }

  const entry = {
    id: existing?.id || editId(rel),
    path: rel,
    before: beforeText,
    after: afterText,
    existed: existedBefore,
    run: currentRun,
    kind,
    status: "pending",
    at: new Date().toISOString(),
  };
  pending.set(rel, entry);
  return entry;
}

async function acceptEdit(root, rel) {
  const e = pending.get(rel);
  if (!e || e.status !== "pending") return { ok: false, error: "not_found" };
  // Disk already has "after" for create/modify. For delete, already deleted.
  e.status = "accepted";
  pending.delete(rel);
  acceptedLog.push({ path: e.path, before: e.before, after: e.after, existed: e.existed, kind: e.kind, run: e.run });
  if (acceptedLog.length > 500) acceptedLog.shift();
  return { ok: true, edit: e };
}

async function rejectEdit(root, rel) {
  const e = pending.get(rel);
  if (!e || e.status !== "pending") return { ok: false, error: "not_found" };
  const abs = resolveInRoot(root, rel);
  try {
    if (e.kind === "create") {
      if (fssync.existsSync(abs)) await fs.unlink(abs);
    } else if (e.kind === "delete") {
      await fs.mkdir(path.dirname(abs), { recursive: true });
      await fs.writeFile(abs, e.before, "utf8");
    } else {
      await fs.mkdir(path.dirname(abs), { recursive: true });
      await fs.writeFile(abs, e.before, "utf8");
    }
  } catch (err) {
    return { ok: false, error: String(err.message || err) };
  }
  e.status = "rejected";
  pending.delete(rel);
  return { ok: true, edit: e };
}

async function acceptAll(root) {
  const paths = listPendingEdits().map((e) => e.path);
  const results = [];
  for (const p of paths) results.push(await acceptEdit(root, p));
  return { ok: true, count: results.filter((r) => r.ok).length };
}

async function rejectAll(root) {
  const paths = listPendingEdits().map((e) => e.path);
  const results = [];
  for (const p of paths) results.push(await rejectEdit(root, p));
  return { ok: true, count: results.filter((r) => r.ok).length };
}

/** Which run Undo would revert, and how many files it accepted. */
function lastAcceptedRun() {
  if (!acceptedLog.length) return null;
  const run = acceptedLog[acceptedLog.length - 1].run;
  return { run, files: acceptedLog.filter((e) => e.run === run).map((e) => e.path) };
}

/**
 * Put back every file the most recent accepted run changed.
 * A file edited again since then (by you or a later run) is left alone and
 * reported, so Undo never throws away newer work.
 */
async function undoLastRun(root) {
  const last = lastAcceptedRun();
  if (!last) return { ok: false, error: "nothing_to_undo" };
  const restored = [];
  const skipped = [];
  const entries = acceptedLog.filter((e) => e.run === last.run).reverse();
  for (const e of entries) {
    try {
      const abs = resolveInRoot(root, e.path);
      const onDisk = fssync.existsSync(abs) ? await readTextSafe(abs) : null;
      const expected = e.kind === "delete" ? null : e.after;
      if (onDisk !== expected) { skipped.push(e.path); continue; }
      if (e.kind === "create") {
        await fs.unlink(abs);
      } else {
        await fs.mkdir(path.dirname(abs), { recursive: true });
        await fs.writeFile(abs, e.before, "utf8");
      }
      restored.push(e.path);
    } catch {
      skipped.push(e.path);
    }
  }
  // The run is spent either way; a second Undo moves on to the run before it.
  for (let i = acceptedLog.length - 1; i >= 0; i--) if (acceptedLog[i].run === last.run) acceptedLog.splice(i, 1);
  return { ok: true, restored, skipped };
}

function runGit(cwd, args) {
  return new Promise((resolve) => {
    const child = spawn("git", args, { cwd, env: process.env });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (b) => { stdout += b.toString(); });
    child.stderr.on("data", (b) => { stderr += b.toString(); });
    child.on("close", (code) => resolve({ code: code ?? 1, stdout, stderr }));
    child.on("error", (e) => resolve({ code: 1, stdout: "", stderr: String(e.message || e) }));
  });
}

async function gitShow(root, rel) {
  const r = await runGit(root, ["show", `HEAD:${rel}`]);
  if (r.code !== 0) return null;
  return r.stdout;
}

/**
 * Snapshot workspace before tatAI Brain run so we can build a review list after.
 */
async function beginSnapshot(root) {
  const status = await runGit(root, ["status", "--porcelain", "-uall"]);
  const isGit = (await runGit(root, ["rev-parse", "--is-inside-work-tree"])).code === 0;
  return { root, isGit, beforeStatus: status.stdout, at: Date.now() };
}

/**
 * After agent (esp. Cursor SDK) mutates disk, collect changes into pending edits.
 */
async function collectChangesFromDisk(root, snapshot) {
  const status = await runGit(root, ["status", "--porcelain", "-uall"]);
  if (status.code !== 0 && !snapshot?.isGit) {
    return listPendingEdits();
  }

  const lines = status.stdout.split("\n").map((l) => l.trimEnd()).filter(Boolean);
  for (const line of lines) {
    // XY PATH or XY ORIG -> PATH
    const code = line.slice(0, 2);
    let filePath = line.slice(3).trim();
    if (filePath.includes(" -> ")) filePath = filePath.split(" -> ").pop().trim();
    if (
      (filePath.startsWith('"') && filePath.endsWith('"')) ||
      (filePath.startsWith("'") && filePath.endsWith("'"))
    ) {
      filePath = filePath.slice(1, -1);
    }
    if (!filePath || isSecretPath(filePath)) continue;
    if (filePath.endsWith("/")) continue;

    const abs = resolveInRoot(root, filePath);
    const after = await readTextSafe(abs);
    let before = "";
    if (code.includes("D") || after === null) {
      before = (await gitShow(root, filePath)) ?? "";
      trackEdit({ path: filePath, before, after: "", existed: true, deleted: true });
      continue;
    }
    if (code.includes("?") || code.includes("A")) {
      trackEdit({ path: filePath, before: "", after: after ?? "", existed: false });
      continue;
    }
    before = (await gitShow(root, filePath)) ?? "";
    trackEdit({ path: filePath, before, after: after ?? "", existed: true });
  }

  return listPendingEdits();
}

module.exports = {
  clearPendingEdits,
  listPendingEdits,
  getPendingEdit,
  trackEdit,
  acceptEdit,
  rejectEdit,
  acceptAll,
  rejectAll,
  beginRun,
  lastAcceptedRun,
  undoLastRun,
  beginSnapshot,
  collectChangesFromDisk,
  readTextSafe,
};
