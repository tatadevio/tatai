import { useEffect, useMemo, useRef, useState } from "react";

export type PaletteCommand = {
  id: string;
  label: string;
  hint?: string;
  keys?: string;
  run: () => void;
};

export type PalettePick = { id: string; label: string; sub?: string; detail?: string; run: () => void };

type Props = {
  open: boolean;
  /** When set, the palette shows this fixed list (e.g. multiple definitions) instead of files. */
  picks?: { title: string; items: PalettePick[] } | null;
  initialQuery: string;
  files: string[];
  recentFiles: string[];
  commands: PaletteCommand[];
  onOpenFile: (path: string) => void;
  onGoToLine: (line: number) => void;
  onClose: () => void;
};

type Item =
  | { kind: "pick"; pick: PalettePick; score: number; hits: number[] }
  | { kind: "file"; path: string; score: number; hits: number[] }
  | { kind: "cmd"; cmd: PaletteCommand; score: number; hits: number[] }
  | { kind: "line"; line: number };

/** Subsequence match; rewards consecutive chars, word starts and basename hits. */
function fuzzy(query: string, target: string): { score: number; hits: number[] } | null {
  if (!query) return { score: 0, hits: [] };
  const q = query.toLowerCase();
  const t = target.toLowerCase();
  const baseStart = t.lastIndexOf("/") + 1;
  const hits: number[] = [];
  let score = 0;
  let ti = 0;
  let prev = -2;
  for (const ch of q) {
    if (ch === " ") continue;
    const idx = t.indexOf(ch, ti);
    if (idx < 0) return null;
    hits.push(idx);
    if (idx === prev + 1) score += 6;
    if (idx === 0 || "/._- ".includes(t[idx - 1])) score += 4;
    if (idx >= baseStart) score += 3;
    if (hits.length > 1) score -= Math.min(10, idx - ti) * 0.6;
    prev = idx;
    ti = idx + 1;
  }
  if (t.slice(baseStart).startsWith(q)) score += 20;
  score -= target.length * 0.02;
  return { score, hits };
}

function Highlight({ text, hits }: { text: string; hits: number[] }) {
  if (!hits.length) return <>{text}</>;
  const set = new Set(hits);
  return (
    <>
      {[...text].map((c, i) => (set.has(i) ? <mark key={i}>{c}</mark> : <span key={i}>{c}</span>))}
    </>
  );
}

export function CommandPalette({
  open, picks, initialQuery, files, recentFiles, commands, onOpenFile, onGoToLine, onClose,
}: Props) {
  const [q, setQ] = useState(initialQuery);
  const [sel, setSel] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (open) {
      setQ(initialQuery);
      setSel(0);
      setTimeout(() => inputRef.current?.focus(), 0);
    }
  }, [open, initialQuery]);

  const items = useMemo<Item[]>(() => {
    if (picks) {
      return picks.items
        .map((pick) => {
          const f = fuzzy(q.trim(), `${pick.label} ${pick.sub || ""}`);
          return f ? ({ kind: "pick", pick, ...f, hits: [] } as Item) : null;
        })
        .filter((x): x is Item => !!x);
    }
    if (q.startsWith(":")) {
      const n = Number(q.slice(1));
      return Number.isFinite(n) && n > 0 ? [{ kind: "line", line: Math.floor(n) }] : [];
    }
    if (q.startsWith(">")) {
      const term = q.slice(1).trim();
      return commands
        .map((cmd) => {
          const f = fuzzy(term, cmd.label);
          return f ? ({ kind: "cmd", cmd, ...f } as Item) : null;
        })
        .filter((x): x is Item => !!x)
        .sort((a, b) => ("score" in b ? b.score : 0) - ("score" in a ? a.score : 0))
        .slice(0, 50);
    }
    const term = q.trim();
    if (!term) {
      const recent = recentFiles.filter((p) => files.includes(p));
      const rest = files.filter((p) => !recent.includes(p));
      return [...recent, ...rest].slice(0, 60).map((path) => ({ kind: "file", path, score: 0, hits: [] }));
    }
    const out: Item[] = [];
    for (const path of files) {
      const f = fuzzy(term, path);
      if (f) out.push({ kind: "file", path, ...f });
    }
    return out.sort((a, b) => ("score" in b ? b.score : 0) - ("score" in a ? a.score : 0)).slice(0, 60);
  }, [q, files, recentFiles, commands, picks]);

  useEffect(() => {
    setSel((s) => Math.min(s, Math.max(0, items.length - 1)));
  }, [items.length]);

  useEffect(() => {
    listRef.current?.querySelector(".palette-item.sel")?.scrollIntoView({ block: "nearest" });
  }, [sel]);

  if (!open) return null;

  function choose(item: Item | undefined) {
    if (!item) return;
    onClose();
    if (item.kind === "pick") item.pick.run();
    else if (item.kind === "file") onOpenFile(item.path);
    else if (item.kind === "cmd") item.cmd.run();
    else onGoToLine(item.line);
  }

  const mode = q.startsWith(">") ? "commands" : q.startsWith(":") ? "line" : "files";

  return (
    <div className="palette-backdrop" onMouseDown={onClose}>
      <div className="palette" onMouseDown={(e) => e.stopPropagation()}>
        <input
          ref={inputRef}
          className="palette-input"
          value={q}
          spellCheck={false}
          placeholder={picks ? picks.title : "Search files by name · > for commands · :line to jump"}
          onChange={(e) => {
            setQ(e.target.value);
            setSel(0);
          }}
          onKeyDown={(e) => {
            if (e.key === "Escape") onClose();
            else if (e.key === "ArrowDown") {
              e.preventDefault();
              setSel((s) => Math.min(items.length - 1, s + 1));
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              setSel((s) => Math.max(0, s - 1));
            } else if (e.key === "Enter") {
              e.preventDefault();
              choose(items[sel]);
            }
          }}
        />
        <div className="palette-list" ref={listRef}>
          {items.length === 0 && (
            <div className="palette-empty">
              {mode === "line" ? "Type a line number" : mode === "commands" ? "No matching commands" : "No matching files"}
            </div>
          )}
          {items.map((it, i) => {
            const cls = `palette-item ${i === sel ? "sel" : ""}`;
            if (it.kind === "pick") {
              return (
                <button
                  key={it.pick.id}
                  type="button"
                  className={`${cls} pick`}
                  onMouseEnter={() => setSel(i)}
                  onClick={() => choose(it)}
                >
                  <span className="palette-main">{it.pick.label}</span>
                  {it.pick.sub && <span className="palette-sub">{it.pick.sub}</span>}
                  {it.pick.detail && <code className="palette-detail">{it.pick.detail}</code>}
                </button>
              );
            }
            if (it.kind === "line") {
              return (
                <button key="line" type="button" className={cls} onClick={() => choose(it)}>
                  <span className="palette-main">Go to line {it.line}</span>
                </button>
              );
            }
            if (it.kind === "cmd") {
              return (
                <button
                  key={it.cmd.id}
                  type="button"
                  className={cls}
                  onMouseEnter={() => setSel(i)}
                  onClick={() => choose(it)}
                >
                  <span className="palette-main"><Highlight text={it.cmd.label} hits={it.hits} /></span>
                  {it.cmd.hint && <span className="palette-sub">{it.cmd.hint}</span>}
                  {it.cmd.keys && <kbd className="palette-keys">{it.cmd.keys}</kbd>}
                </button>
              );
            }
            const slash = it.path.lastIndexOf("/");
            const base = it.path.slice(slash + 1);
            const dir = slash >= 0 ? it.path.slice(0, slash) : "";
            const baseHits = it.hits.filter((h) => h > slash).map((h) => h - slash - 1);
            const dirHits = it.hits.filter((h) => h < slash);
            return (
              <button
                key={it.path}
                type="button"
                className={cls}
                onMouseEnter={() => setSel(i)}
                onClick={() => choose(it)}
              >
                <span className="palette-main"><Highlight text={base} hits={baseHits} /></span>
                {dir && <span className="palette-sub"><Highlight text={dir} hits={dirHits} /></span>}
              </button>
            );
          })}
        </div>
        <div className="palette-foot">
          <span><kbd>↑</kbd><kbd>↓</kbd> navigate</span>
          <span><kbd>↵</kbd> open</span>
          <span><kbd>esc</kbd> close</span>
        </div>
      </div>
    </div>
  );
}
