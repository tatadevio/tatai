/**
 * Run-wide controls shared by the loop and the tools: the Stop button, the
 * command currently running (so Stop can end it), and the hook that asks the
 * user to approve a shell command.
 */
let cancelRequested = false;
/** @type {null | (() => void)} */
let killRunning = null;
/** @type {null | ((command: string) => Promise<boolean>)} */
let approveCommand = null;
/**
 * Starts a long-running command where the user can see it (a terminal tab).
 * @type {null | ((command: string, cwd: string) => { id: number, output: () => string, running: () => boolean, exitCode: () => number | null, stop: () => void })}
 */
let processRunner = null;
/** Processes the agent started, by id. They outlive the run until stopped or their tab is closed. */
const processes = new Map();

function setProcessRunner(fn) {
  processRunner = fn;
}
function startProcess(command, cwd) {
  if (!processRunner) return null;
  const proc = processRunner(command, cwd);
  processes.set(proc.id, proc);
  return proc;
}
function getProcess(id) {
  return processes.get(Number(id)) || null;
}

/** Commands the user approved with "always" during this run. */
const alwaysAllowed = new Set();

function resetCancel() {
  cancelRequested = false;
}

function requestCancel() {
  cancelRequested = true;
  try { killRunning?.(); } catch { /* already gone */ }
}

function isCancelled() {
  return cancelRequested;
}

function setRunningKill(fn) {
  killRunning = fn;
}

function setCommandApprover(fn) {
  approveCommand = fn;
  alwaysAllowed.clear();
}

/** Ask the user. With nobody to ask, the answer is no. */
async function requestCommandApproval(command) {
  if (alwaysAllowed.has(command)) return true;
  if (!approveCommand) return false;
  const answer = await approveCommand(command);
  if (answer === "always") { alwaysAllowed.add(command); return true; }
  return answer === true || answer === "once";
}

module.exports = {
  resetCancel, requestCancel, isCancelled,
  setRunningKill, setCommandApprover, requestCommandApproval,
  setProcessRunner, startProcess, getProcess,
};
