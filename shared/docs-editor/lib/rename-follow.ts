// How an open document learns that it was renamed outside the editor (design
// docs/design/docs-applet/portable-names-and-outside-renames.md 2.2 and 6.1, decision P1-A).
//
// The folder sync's file states keep a file's id across a rename (the Mirror's rename and a remote
// apply alike). When the open file's path is no longer listed and exactly one other path carries
// the id it had, the file was renamed there. A delete plus an unrelated create has another id, so
// it is told apart without guessing. A conflict copy is never a rename target.

import type { FileStateEntry } from "./docs-sync.js";

const CANVAS_SCENE = "canvas.json";

/** The file-states key of an open document (Docs-root-relative, `/` separated). */
export function openFileStateKey(relativePath: string): string {
  return /\.rpcanvas$/i.test(relativePath) ? `${relativePath}/${CANVAS_SCENE}` : relativePath;
}

/** The open document's path for a file-states key (a Canvas package for its scene). */
export function openPathOfKey(key: string): string {
  const scene = new RegExp(`\\.rpcanvas/${CANVAS_SCENE.replace(".", "\\.")}$`, "i");
  return scene.test(key) ? key.slice(0, -(CANVAS_SCENE.length + 1)) : key;
}

/**
 * The key the file with `fileId`, formerly at `fromKey`, was renamed to; null when it is still at
 * `fromKey`, has no single new path, or only a conflict copy carries the id.
 */
export function renamedKey(files: ReadonlyMap<string, FileStateEntry>, fileId: string, fromKey: string): string | null {
  const current = files.get(fromKey);
  if (current && current.fileId === fileId) return null;
  let found: string | null = null;
  for (const [key, entry] of files) {
    if (key === fromKey || entry.fileId !== fileId || entry.state === "removed" || entry.code === "conflict_copy") continue;
    // A Canvas package renames as a whole: only its scene counts for a package.
    if (/\.rpcanvas$/i.test(openPathOfKey(fromKey)) !== /\.rpcanvas$/i.test(openPathOfKey(key))) continue;
    if (found !== null) return null;
    found = key;
  }
  return found;
}

/** The lower-cased extension of a path's last component ("" when it has none). */
export function extensionOf(path: string): string {
  const name = path.slice(Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1);
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
}

/** True when a rename changes which editor opens the file (`a.md` -> `a.txt`). */
export function renameChangesKind(from: string, to: string): boolean {
  return extensionOf(from) !== extensionOf(to);
}
