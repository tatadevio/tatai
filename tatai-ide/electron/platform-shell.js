/** Cross-platform shell selection (macOS / Linux / Windows). */
const IS_WIN = process.platform === "win32";

/** Interactive terminal shell. */
function interactiveShell() {
  if (IS_WIN) return { file: "powershell.exe", args: ["-NoLogo"] };
  const file = process.env.SHELL || (process.platform === "darwin" ? "/bin/zsh" : "/bin/bash");
  return { file, args: ["-l"] };
}

/** Run a one-line command string. cmd.exe understands `&&`, PowerShell 5 does not. */
function commandShell(command) {
  if (IS_WIN) return { file: process.env.ComSpec || "cmd.exe", args: ["/d", "/s", "/c", command] };
  const file = process.env.SHELL || (process.platform === "darwin" ? "/bin/zsh" : "/bin/bash");
  return { file, args: ["-lc", command] };
}

/** Quote one argument for commandShell(). */
function quoteArg(arg) {
  return IS_WIN ? `"${String(arg).replace(/"/g, '""')}"` : JSON.stringify(String(arg));
}

module.exports = { IS_WIN, interactiveShell, commandShell, quoteArg };
