import { DiffEditor } from "@monaco-editor/react";
import { defineTataiTheme } from "./editorTheme";
import { langFromName } from "./bridge";

export type PendingEdit = {
  id: string;
  path: string;
  before: string;
  after: string;
  kind: "create" | "modify" | "delete";
  status: string;
};

type Props = {
  edits: PendingEdit[];
  activePath: string | null;
  onSelect: (path: string) => void;
  onAccept: (path: string) => void;
  onReject: (path: string) => void;
  onAcceptAll: () => void;
  onRejectAll: () => void;
  onClose: () => void;
  busy?: boolean;
};

export function DiffReview({
  edits,
  activePath,
  onSelect,
  onAccept,
  onReject,
  onAcceptAll,
  onRejectAll,
  onClose,
  busy,
}: Props) {
  const current = edits.find((e) => e.path === activePath) || edits[0] || null;
  const language = current ? langFromName(current.path.split("/").pop() || current.path) : "plaintext";

  return (
    <div className="diff-review">
      <div className="diff-bar">
        <div className="diff-bar-title">
          <strong>Review changes</strong>
          <span>{edits.length} file{edits.length === 1 ? "" : "s"}</span>
        </div>
        <div className="diff-bar-actions">
          <button type="button" className="btn-accept" disabled={busy || !edits.length} onClick={onAcceptAll}>
            Accept all
          </button>
          <button type="button" className="btn-reject" disabled={busy || !edits.length} onClick={onRejectAll}>
            Reject all
          </button>
          <button type="button" className="btn-ghost" onClick={onClose}>Close</button>
        </div>
      </div>

      <div className="diff-body">
        <aside className="diff-files">
          {edits.map((e) => (
            <button
              key={e.id}
              type="button"
              className={`diff-file ${current?.path === e.path ? "active" : ""}`}
              onClick={() => onSelect(e.path)}
            >
              <span className={`diff-kind ${e.kind}`}>{e.kind[0]?.toUpperCase()}</span>
              <span className="diff-path">{e.path}</span>
            </button>
          ))}
          {!edits.length && (
            <div className="diff-empty">No pending changes</div>
          )}
        </aside>

        <div className="diff-main">
          {current ? (
            <>
              <div className="diff-file-head">
                <span className={`diff-kind ${current.kind}`}>{current.kind}</span>
                <span className="diff-path">{current.path}</span>
                <div className="grow" />
                <button
                  type="button"
                  className="btn-accept"
                  disabled={busy}
                  onClick={() => onAccept(current.path)}
                >
                  Accept
                </button>
                <button
                  type="button"
                  className="btn-reject"
                  disabled={busy}
                  onClick={() => onReject(current.path)}
                >
                  Reject
                </button>
              </div>
              <div className="diff-editor-wrap">
                {current.kind === "delete" ? (
                  <DiffEditor
                    height="100%"
                    theme="tatai"
                    beforeMount={defineTataiTheme}
                    language={language}
                    original={current.before}
                    modified=""
                    options={{
                      readOnly: true,
                      renderSideBySide: true,
                      minimap: { enabled: false },
                      fontSize: 12,
                      fontFamily: 'Menlo, Monaco, "SF Mono", Consolas, monospace',
                      automaticLayout: true,
                      scrollBeyondLastLine: false,
                    }}
                  />
                ) : (
                  <DiffEditor
                    height="100%"
                    theme="tatai"
                    beforeMount={defineTataiTheme}
                    language={language}
                    original={current.before}
                    modified={current.after}
                    options={{
                      readOnly: true,
                      renderSideBySide: true,
                      minimap: { enabled: false },
                      fontSize: 12,
                      fontFamily: 'Menlo, Monaco, "SF Mono", Consolas, monospace',
                      automaticLayout: true,
                      scrollBeyondLastLine: false,
                    }}
                  />
                )}
              </div>
            </>
          ) : (
            <div className="diff-empty-main">Select a file to review</div>
          )}
        </div>
      </div>
    </div>
  );
}
