import { useEffect, useRef } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import { getDesktop } from "./bridge";

type Props = {
  cwd: string | null;
  /** This tab is the one on screen. Hidden tabs stay mounted so they keep their output. */
  active: boolean;
  sessionId: number | null;
  onSessionId: (id: number | null) => void;
  autoStart?: boolean;
  /** The session was already running before this tab opened: show what it printed so far. */
  showBacklog?: boolean;
};

/** One terminal tab: an xterm bound to one shell session. The tab strip lives in the app. */
export function TerminalPane({
  cwd,
  active,
  sessionId,
  onSessionId,
  autoStart = true,
  showBacklog = false,
}: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const idRef = useRef<number | null>(sessionId);
  const startingRef = useRef(false);

  useEffect(() => {
    idRef.current = sessionId;
  }, [sessionId]);

  useEffect(() => {
    if (!hostRef.current) return;

    const term = new Terminal({
      cursorBlink: true,
      fontSize: 13,
      fontFamily: 'Menlo, Monaco, "SF Mono", Consolas, "Courier New", monospace',
      theme: {
        background: "#121215",
        foreground: "#e2e2ea",
        cursor: "#b8a6ff",
        selectionBackground: "rgba(124,92,255,0.35)",
        black: "#121215",
        red: "#f87171",
        green: "#4ade80",
        yellow: "#fbbf24",
        blue: "#60a5fa",
        magenta: "#c084fc",
        cyan: "#22d3ee",
        white: "#e5e7eb",
        brightBlack: "#64748b",
        brightRed: "#fca5a5",
        brightGreen: "#86efac",
        brightYellow: "#fde68a",
        brightBlue: "#93c5fd",
        brightMagenta: "#d8b4fe",
        brightCyan: "#67e8f9",
        brightWhite: "#f8fafc",
      },
      allowTransparency: false,
      scrollback: 5000,
      convertEol: true,
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(hostRef.current);
    try { fit.fit(); } catch { /* hidden tab: sized when shown */ }
    termRef.current = term;
    fitRef.current = fit;

    const desktop = getDesktop();
    // For a session that was already running, live output is held back until the
    // earlier output has been written, so nothing shows twice or out of order.
    let waitingForBacklog = showBacklog && idRef.current != null;
    const offData = desktop.onTermData?.(({ id, data }) => {
      if (id === idRef.current && !waitingForBacklog) term.write(data);
    });
    const offExit = desktop.onTermExit?.(({ id, code }) => {
      if (id !== idRef.current) return;
      term.writeln(`\r\n\x1b[90m[process exited with code ${code}]\x1b[0m`);
      onSessionId(null);
      idRef.current = null;
    });

    const onDataDisp = term.onData((data) => {
      const id = idRef.current;
      if (id == null) return;
      void desktop.termWrite({ id, data });
    });

    async function start() {
      if (!autoStart || startingRef.current || idRef.current != null) return;
      startingRef.current = true;
      try {
        fit.fit();
        const cols = term.cols;
        const rows = term.rows;
        const result = await desktop.startShell({
          cwd: cwd ?? undefined,
          cols,
          rows,
        } as { cwd?: string });
        if (result.ok && result.id != null) {
          idRef.current = result.id;
          onSessionId(result.id);
        } else {
          term.writeln("\x1b[31mFailed to start shell\x1b[0m");
        }
      } catch (e) {
        term.writeln(`\x1b[31m${String((e as Error).message || e)}\x1b[0m`);
      } finally {
        startingRef.current = false;
      }
    }

    void start();
    if (waitingForBacklog && idRef.current != null) {
      const done = () => { waitingForBacklog = false; };
      const pending = desktop.termBacklog?.({ id: idRef.current });
      if (pending) pending.then((r) => { if (r?.data) term.write(r.data); }).finally(done);
      else done();
    }

    const ro = new ResizeObserver(() => {
      try {
        fit.fit();
        const id = idRef.current;
        if (id != null) {
          void desktop.termResize?.({ id, cols: term.cols, rows: term.rows });
        }
      } catch { /* */ }
    });
    ro.observe(hostRef.current);

    return () => {
      onDataDisp.dispose();
      offData?.();
      offExit?.();
      ro.disconnect();
      term.dispose();
      termRef.current = null;
      fitRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Coming on screen: size to the panel and take the keyboard.
  useEffect(() => {
    if (!active) return;
    const t = window.setTimeout(() => {
      try {
        fitRef.current?.fit();
        const term = termRef.current;
        const id = idRef.current;
        if (term && id != null) void getDesktop().termResize?.({ id, cols: term.cols, rows: term.rows });
        term?.focus();
      } catch { /* */ }
    }, 30);
    return () => window.clearTimeout(t);
  }, [active]);

  return <div className="xterm-host" ref={hostRef} style={active ? undefined : { display: "none" }} />;
}
