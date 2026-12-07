export type TreeNode = {
  name: string;
  path: string;
  type: "file" | "folder";
  children?: TreeNode[];
};

/** Build a nested folder tree from flat relative paths like "src/app/page.tsx". */
export function buildFileTree(paths: string[]): TreeNode[] {
  type Mutable = {
    name: string;
    path: string;
    type: "file" | "folder";
    children?: Map<string, Mutable>;
  };

  const root: Map<string, Mutable> = new Map();

  for (const full of paths) {
    const parts = full.split("/").filter(Boolean);
    let cursor = root;
    let acc = "";
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      acc = acc ? `${acc}/${part}` : part;
      const isFile = i === parts.length - 1;
      let node = cursor.get(part);
      if (!node) {
        node = {
          name: part,
          path: acc,
          type: isFile ? "file" : "folder",
          children: isFile ? undefined : new Map(),
        };
        cursor.set(part, node);
      } else if (!isFile && node.type === "file") {
        // path conflict — promote to folder if needed
        node.type = "folder";
        node.children = node.children ?? new Map();
      }
      if (!isFile) {
        cursor = node.children!;
      }
    }
  }

  function toArray(map: Map<string, Mutable>): TreeNode[] {
    const nodes: TreeNode[] = [...map.values()].map((n) => ({
      name: n.name,
      path: n.path,
      type: n.type,
      children: n.children ? toArray(n.children) : undefined,
    }));
    nodes.sort((a, b) => {
      if (a.type !== b.type) return a.type === "folder" ? -1 : 1;
      return a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
    });
    return nodes;
  }

  return toArray(root);
}

export function collectFolderPaths(nodes: TreeNode[], depth = 1): string[] {
  const out: string[] = [];
  for (const n of nodes) {
    if (n.type === "folder") {
      if (depth <= 2) out.push(n.path);
      if (n.children) out.push(...collectFolderPaths(n.children, depth + 1));
    }
  }
  return out;
}
