import { useEffect, useMemo, useState } from "react";
import { buildFileTree, type TreeNode } from "./treeModel";

function Chevron({ open }: { open: boolean }) {
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      style={{
        transform: open ? "rotate(90deg)" : "rotate(0deg)",
        transition: "transform 0.12s ease",
        flexShrink: 0,
        opacity: 0.55,
      }}
    >
      <path d="M9 6l6 6-6 6" />
    </svg>
  );
}

function FolderIcon({ open }: { open: boolean }) {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" style={{ flexShrink: 0, opacity: 0.85, color: open ? "#fbbf24" : "#f59e0b" }}>
      {open ? (
        <path d="M3 8.5V18a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V10a2 2 0 0 0-2-2H11L9 6H5a2 2 0 0 0-2 2.5z" />
      ) : (
        <path d="M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z" />
      )}
    </svg>
  );
}

function FileIcon({ name }: { name: string }) {
  const ext = name.split(".").pop()?.toLowerCase() ?? "";
  const color =
    ext === "ts" || ext === "tsx" ? "#3178c6" :
    ext === "js" || ext === "jsx" ? "#f7df1e" :
    ext === "json" ? "#cbcb41" :
    ext === "md" ? "#519aba" :
    ext === "css" ? "#563d7c" :
    ext === "html" ? "#e34c26" :
    ext === "py" ? "#3572A5" :
    ext === "svg" || ext === "png" || ext === "jpg" ? "#a855f7" :
    "rgba(255,255,255,0.45)";
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="1.6" style={{ flexShrink: 0 }}>
      <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V9l-5-6z" />
      <path d="M14 3v6h6" />
    </svg>
  );
}

function TreeRow({
  node,
  depth,
  activePath,
  expanded,
  onToggle,
  onOpenFile,
}: {
  node: TreeNode;
  depth: number;
  activePath: string;
  expanded: Set<string>;
  onToggle: (path: string) => void;
  onOpenFile: (path: string) => void;
}) {
  const isFolder = node.type === "folder";
  const open = expanded.has(node.path);
  const active = !isFolder && node.path === activePath;

  return (
    <>
      <button
        type="button"
        className={`tree-row ${active ? "active" : ""}`}
        style={{ paddingLeft: 8 + depth * 12 }}
        onClick={() => {
          if (isFolder) onToggle(node.path);
          else onOpenFile(node.path);
        }}
        title={node.path}
      >
        <span className="tree-chevron">
          {isFolder ? <Chevron open={open} /> : <span style={{ width: 12, display: "inline-block" }} />}
        </span>
        {isFolder ? <FolderIcon open={open} /> : <FileIcon name={node.name} />}
        <span className="tree-label">{node.name}</span>
      </button>
      {isFolder && open && node.children?.map((child) => (
        <TreeRow
          key={child.path}
          node={child}
          depth={depth + 1}
          activePath={activePath}
          expanded={expanded}
          onToggle={onToggle}
          onOpenFile={onOpenFile}
        />
      ))}
    </>
  );
}

export function FileTree({
  paths,
  activePath,
  rootName,
  onOpenFile,
}: {
  paths: string[];
  activePath: string;
  rootName: string;
  onOpenFile: (path: string) => void;
}) {
  const tree = useMemo(() => buildFileTree(paths), [paths]);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [rootOpen, setRootOpen] = useState(true);

  useEffect(() => {
    const next = new Set<string>();
    for (const n of tree) {
      if (n.type === "folder") next.add(n.path);
    }
    // also expand common top folders one level deep
    for (const n of tree) {
      if (n.type === "folder" && n.children) {
        for (const c of n.children) {
          if (c.type === "folder" && (c.name === "app" || c.name === "src" || c.name === "components")) {
            next.add(c.path);
          }
        }
      }
    }
    setExpanded(next);
    setRootOpen(true);
  }, [tree]);

  function toggle(path: string) {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  }

  return (
    <div className="file-tree">
      <button type="button" className="tree-root" onClick={() => setRootOpen((v) => !v)}>
        <Chevron open={rootOpen} />
        <FolderIcon open={rootOpen} />
        <span className="tree-label root">{rootName || "project"}</span>
      </button>
      {rootOpen &&
        tree.map((node) => (
          <TreeRow
            key={node.path}
            node={node}
            depth={1}
            activePath={activePath}
            expanded={expanded}
            onToggle={toggle}
            onOpenFile={onOpenFile}
          />
        ))}
    </div>
  );
}
