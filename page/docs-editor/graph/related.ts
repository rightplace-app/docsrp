import { splitFrontmatter } from "../lib/frontmatter.js";
import type { NoteGraph } from "../adapter/types.js";

export type Direction = "to" | "from" | "both";
export interface GraphActions {
  preview(id: string): Promise<string>;
  /** Absent where notes can only be read: the graph then offers no linking. */
  onLink?(ids: string[], direction: Direction): Promise<void>;
}

export function planLinks(graph: NoteGraph, current: string, ids: string[], direction: Direction) {
  const notes = new Set(graph.nodes.map(n => n.id));
  const existing = new Set(graph.links.map(e => JSON.stringify([e.from, e.to])));
  const changes = new Map<string, string[]>();
  function add(from: string, to: string) {
    if (!notes.has(from) || !notes.has(to)) throw new Error("A selected note is no longer available.");
    if (from === to || existing.has(JSON.stringify([from, to]))) return;
    const target = to.replace(/\.md$/i, "");
    if (/[\[\]#|\r\n]/.test(target)) throw new Error("Rename the note to remove wiki-link delimiters.");
    if (!changes.has(from)) changes.set(from, []);
    changes.get(from)!.push(target);
  }
  for (const id of new Set(ids)) {
    if (direction !== "from") add(current, id);
    if (direction !== "to") add(id, current);
  }
  return changes;
}

export function appendRelated(text: string, targets: string[]) {
  const nl = text.includes("\r\n") ? "\r\n" : "\n";
  const { prefix, body } = splitFrontmatter(text);
  const lines = body.split(nl);
  let fence = "";
  let section = -1;
  for (const [i, line] of lines.entries()) {
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence) {
      if (marker?.startsWith(fence) && line.trim() === marker) fence = "";
    } else if (marker) fence = marker;
    else if (/^## Related\s*$/i.test(line)) section = i;
  }
  const items = targets.map(t => `- [[${t}]]`);
  if (section >= 0) {
    lines.splice(section + 1, 0, ...items);
    return prefix + lines.join(nl);
  }
  if (fence) throw new Error("Close the unfinished code block before linking.");
  return text + (text ? text.endsWith(nl) ? nl : nl + nl : "") + ["## Related", ...items, ""].join(nl);
}
