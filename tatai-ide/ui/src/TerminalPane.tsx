import { useEffect, useRef } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import { getDesktop } from "./bridge";

type Props = {
  cwd: string | null;
  visible: boolean;
  onClose: () => void;
  sessionId: number | null;
  onSessionId: (id: number | null) => void;
  autoStart?: boolean;
};

export function TerminalPane({
  cwd,
  visible,
  onClose,
  sessionId,
  onSessionId,
  autoStart = true,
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
    if (!visible || !hostRef.current) return;

    const term = new Terminal({
      cursorBlink: true,
      fontSize: 13,
      fontFamily: 'Menlo, Monaco, "SF Mono", Consolas, "Courier New", monospace',
      theme: {
        background: "#0a0e14",
        foreground: "#d6deeb",
        cursor: "#7dd3fc",
        selectionBackground: "rgba(59,130,246,0.35)",
        black: "#0a0e14",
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
    fit.fit();
    term.focus();
    termRef.current = term;
    fitRef.current = fit;

    const desktop = getDesktop();
    const offData = desktop.onTermData?.(({ id, data }) => {
      if (id === idRef.current) term.write(data);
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
  }, [visible]);

  // Attach new session output when session changes from parent (Run)
  useEffect(() => {
    if (!visible) return;
    const term = termRef.current;
    if (!term || sessionId == null) return;
    // session already wired via onTermData filter on idRef
  }, [sessionId, visible]);

  if (!visible) return null;

  return (
    <div className="panel-term">
      <div className="panel-tabs">
        <button type="button" className="panel-tab active">Terminal</button>
        <div className="grow" />
        <button
          type="button"
          className="panel-icon-btn"
          title="New terminal"
          onClick={() => {
            const id = idRef.current;
            if (id != null) void getDesktop().termKill({ id });
            onSessionId(null);
            idRef.current = null;
            // remount by toggling — parent can key remount; here just restart
            const term = termRef.current;
            const fit = fitRef.current;
            if (!term || !fit) return;
            term.clear();
            startingRef.current = false;
            fit.fit();
            void getDesktop()
              .startShell({ cwd: cwd ?? undefined } as { cwd?: string })
              .then((result) => {
                if (result.ok && result.id != null) {
                  idRef.current = result.id;
                  onSessionId(result.id);
                }
              });
          }}
        >
          +
        </button>
        <button type="button" className="panel-icon-btn" title="Close" onClick={onClose}>×</button>
      </div>
      <div className="xterm-host" ref={hostRef} />
    </div>
  );
}
