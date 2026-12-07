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
};
