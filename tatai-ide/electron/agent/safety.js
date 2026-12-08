const fs = require("fs");
const path = require("path");

// ── Secret files ───────────────────────────────────────────────────────────
// Matched on the file NAME (and a few folder names) anywhere in the project,
// so config/.env.staging is covered while src/SecretSanta.js is not.

const SECRET_BASENAMES = new Set([
  "credentials.json", "credentials.yml", "credentials.yaml", "service-account.json",
  "id_rsa", "id_dsa", "id_ecdsa", "id_ed25519",
  ".npmrc", ".netrc", ".pypirc", ".git-credentials", ".htpasswd",
  "secrets.json", "secrets.yml", "secrets.yaml", "secrets.toml", "secrets.env",
  "secret.json", "secret.yml", "secret.yaml", "secret.toml",
]);

const SECRET_NAME_PATTERNS = [
  /^\.env(\..+)?$/i,                 // .env, .env.local, .env.staging …
  /\.(pem|key|p12|pfx|jks|keystore)$/i,
  /^service[-_]?account.*\.json$/i,
  /^credentials?\..+$/i,
];

const SECRET_DIRS = new Set([".ssh", ".aws", ".gnupg", ".kube", ".docker"]);

function isSecretPath(relativePath) {
  const parts = String(relativePath || "").split(/[\\/]+/).filter(Boolean);
  const base = (parts[parts.length - 1] || "").toLowerCase();
  if (!base) return false;
  // Example files are meant to be shared and read.
  if (/^\.env\.(example|sample|template)$/i.test(base)) return false;
  if (SECRET_BASENAMES.has(base)) return true;
  if (SECRET_NAME_PATTERNS.some((re) => re.test(base))) return true;
  return parts.slice(0, -1).some((dir) => SECRET_DIRS.has(dir.toLowerCase()));
}

// ── Staying inside the project ─────────────────────────────────────────────

function inside(absRoot, abs) {
  return abs === absRoot || abs.startsWith(absRoot + path.sep);
}

/** Real path of the nearest part of `abs` that exists (so new files can be checked too). */
function realOfNearestExisting(abs) {
  let current = abs;
  const tail = [];
  for (;;) {
    try {
      return path.join(fs.realpathSync(current), ...tail);
    } catch {
      const parent = path.dirname(current);
      if (parent === current) return abs;
      tail.unshift(path.basename(current));
      current = parent;
    }
  }
}

/**
 * Resolve a project-relative path. Refuses `..` escapes and also symlinks
 * inside the project that point somewhere outside it.
 */
function resolveInRoot(root, relativePath = ".") {
  const absRoot = path.resolve(root);
  const abs = path.resolve(absRoot, relativePath || ".");
  if (!inside(absRoot, abs)) throw new Error("path_outside_workspace");
  let realRoot = absRoot;
  try { realRoot = fs.realpathSync(absRoot); } catch { /* root missing: caller will fail on use */ }
  if (!inside(realRoot, realOfNearestExisting(abs))) throw new Error("path_outside_workspace");
  return abs;
}

// ── Shell commands ─────────────────────────────────────────────────────────
// A shell can do anything, so a deny-list can never be complete. The real
// control is approval: only a short list of plain, read-only or build/test
// commands runs on its own; every other command is shown to the user first.
// The deny-list below is a backstop for commands that are never acceptable.

const NEVER = [
  [/\bsudo\b|\bdoas\b/i, "needs administrator rights"],
  [/\bmkfs\b|\bdiskutil\s+(erase|partition)|\bdd\s+(if|of)=/i, "can erase a disk"],
  [/>\s*\/dev\/(sd|disk|nvme)/i, "writes to a raw device"],
  [/\b(curl|wget)\b[^|;&]*\|\s*(sudo\s+)?(ba|z|k|fi)?sh\b/i, "pipes a download into a shell"],
  [/\bchmod\s+(-[a-z]*\s+)*-?R?\s*777\b/i, "makes files writable by everyone"],
  [/\b(shutdown|reboot|halt)\b/i, "shuts the computer down"],
  [/:\(\)\s*\{.*\};\s*:/, "fork bomb"],
  [/\brm\b[^;&|]*\s(-[a-z]*[rf][a-z]*|--recursive|--force)\b[^;&|]*\s(\/|~|\$HOME|\/\*)(\s|$)/i, "deletes the home or root folder"],
];

/** Commands that never run, with or without approval. Returns a reason or null. */
function blockedReason(command) {
  const cmd = String(command || "");
  for (const [re, why] of NEVER) if (re.test(cmd)) return why;
  return null;
}

// Simple commands that are safe to run without asking.
const AUTO_OK = [
  /^(npm|pnpm|yarn|bun)\s+(run\s+)?(test|lint|typecheck|type-check|check|build)(\s+--\s*[\w=./-]+)*$/,
  /^(npm|pnpm|yarn|bun)\s+test(\s+--silent)?$/,
  /^npx\s+(tsc|eslint|prettier|vitest|jest)(\s+(--noEmit|--check|run|\.|[\w./-]+))*$/,
  /^pytest(\s+-[qvx]+)*(\s+[\w./-]+)*$/,
  /^python3?\s+-m\s+(pytest|unittest)(\s+-[qv]+)*(\s+[\w./-]+)*$/,
  /^cargo\s+(test|check|build|clippy)(\s+--[\w-]+)*$/,
  /^go\s+(test|build|vet)(\s+\.\/\.\.\.|\s+[\w./-]+)*$/,
  /^git\s+(status|diff|log|branch|show)(\s+--[\w=-]+|\s+-[\w]+)*$/,
  /^(ls|pwd)(\s+-[a-zA-Z]+)*(\s+[\w./-]+)?$/,
  /^node\s+--version$|^(npm|python3?|go|cargo)\s+(--version|version)$/,
];

/**
 * True only for one plain command from the list above: no chaining, pipes,
 * redirects, substitutions or variables, and no path that leaves the project
 * or names a secret file.
 */
function isAutoApproved(command) {
  const cmd = String(command || "").trim();
  if (!cmd || cmd.length > 300) return false;
  if (/[;&|<>`$\\\n\r(){}*?!~'"]/.test(cmd)) return false;
  const words = cmd.split(/\s+/);
  if (words.some((w) => w.startsWith("/") || w.split("/").includes("..") || isSecretPath(w))) return false;
  return AUTO_OK.some((re) => re.test(cmd));
}

// Starting the project itself: the usual dev/start scripts.
const AUTO_START = [
  /^(npm|pnpm|yarn|bun)\s+(run\s+)?(dev|start|serve|preview)$/,
  /^npx\s+(vite|next\s+dev|serve|http-server)(\s+[\w./-]+)?(\s+(-p|--port)\s+\d{2,5})?$/,
  /^python3?\s+-m\s+http\.server(\s+\d{2,5})?$/,
  /^python3?\s+manage\.py\s+runserver(\s+\d{2,5})?$/,
  /^(cargo|go)\s+run$/,
];

/** A plain "start the project" command, safe to launch without asking. */
function isAutoStart(command) {
  const cmd = String(command || "").trim();
  if (!cmd || cmd.length > 200 || /[;&|<>`$\\\n\r(){}*?!~'"]/.test(cmd)) return false;
  const words = cmd.split(/\s+/);
  if (words.some((w) => w.startsWith("/") || w.split("/").includes("..") || isSecretPath(w))) return false;
  return AUTO_START.some((re) => re.test(cmd));
}

/** Kept for older callers: throws on never-allowed commands. */
function assertSafeCommand(cmd) {
  const why = blockedReason(cmd);
  if (why) throw new Error(`dangerous_command_blocked: ${why}`);
}

module.exports = {
  resolveInRoot,
  isSecretPath,
  assertSafeCommand,
  blockedReason,
  isAutoApproved,
  isAutoStart,
};
