// Folder upload: every component of an uploaded relative path gets its portable form (doc 94
// rule N2, lib/file-name.ts portableName), the result the sync Mirror would otherwise produce a
// second later. A component that is already portable is kept as before (an existing file of
// that name is still replaced, as folder upload always did). A changed component never replaces
// anything: it takes the first free name among the folder's entries and this upload's names.

import { collisionKey, freePortableName, portableName } from "./file-name.js";

interface Node {
  children: Map<string, Node>;
}

/** Relative paths ("a/b/c.md", `/` separated) -> their portable relative paths. */
export async function portableRelativePaths(
  relativePaths: readonly string[],
  /** Names in a folder of the destination, by its relative path ("" is the root). A missing folder answers []. */
  listNames: (relativeDir: string) => Promise<string[]>,
): Promise<Map<string, string>> {
  const root: Node = { children: new Map() };
  for (const rel of relativePaths) {
    let node = root;
    for (const part of rel.split("/").filter(Boolean)) {
      let child = node.children.get(part);
      if (!child) node.children.set(part, (child = { children: new Map() }));
      node = child;
    }
  }
  const mapped = new Map<string, string>([["", ""]]);
  const visit = async (node: Node, original: string, target: string) => {
    if (!node.children.size) return;
    const join = (dir: string, name: string) => (dir ? `${dir}/${name}` : name);
    const changed = [...node.children.keys()].filter((name) => portableName(name) !== name);
    const taken = new Set<string>();
    if (changed.length) {
      for (const name of await listNames(target).catch(() => [] as string[])) taken.add(collisionKey(name));
      for (const name of node.children.keys()) if (!changed.includes(name)) taken.add(collisionKey(name));
    }
    for (const [name, child] of node.children) {
      let result = name;
      if (changed.includes(name)) {
        result = freePortableName(name, taken);
        taken.add(collisionKey(result));
      }
      mapped.set(join(original, name), join(target, result));
      await visit(child, join(original, name), join(target, result));
    }
  };
  await visit(root, "", "");
  const out = new Map<string, string>();
  for (const rel of relativePaths) out.set(rel, mapped.get(rel.split("/").filter(Boolean).join("/")) ?? rel);
  return out;
}
