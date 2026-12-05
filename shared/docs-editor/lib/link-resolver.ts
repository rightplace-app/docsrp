// Wiki-link targets of the Docs folder (Obsidian design Step 2): which note `[[target]]` points at,
// and which notes to suggest after `[[`. Pure functions over the note list of the link index
// (`@rightplace/docs.listNotes`), shared by the suggestion list, the link chips and the Links panel.

import { checkEntryName, collisionKey } from "./file-name.js";

export interface NoteRef {
  /** Path under the Docs root with `.md`, `/` or `\` separators. */
  rel: string;
  /** The file name without `.md`. */
  name: string;
  folder: string;
}

export type Resolution =
  | { kind: "exact" | "unique" | "shortest"; note: NoteRef }
  /** Several notes tie for the link; the user picks. */
  | { kind: "ambiguous"; candidates: NoteRef[] }
  | { kind: "none" };

/** A note's path without `.md` and with `/` separators. */
function stemPath(note: NoteRef): string {
  return note.rel.replace(/\\/g, "/").replace(/\.md$/i, "");
}

function segments(path: string): number {
  return path.split("/").length;
}

/**
 * Resolution order (design): an exact path, a unique name, then the shortest path (the note closest
 * to the root wins). Notes that tie for the shortest path are ambiguous. Matching ignores case and
 * Unicode normalization form, like the file system on macOS and Windows.
 */
export function resolveLink(target: string, notes: NoteRef[]): Resolution {
  const wanted = collisionKey(target.trim().replace(/\\/g, "/").replace(/\.md$/i, "").replace(/^\/+/, ""));
  if (!wanted) return { kind: "none" };
  const exact = notes.filter((note) => collisionKey(stemPath(note)) === wanted);
  if (exact.length === 1) return { kind: "exact", note: exact[0] };
  const matches = exact.length
    ? exact
    : wanted.includes("/")
      ? notes.filter((note) => collisionKey(stemPath(note)).endsWith(`/${wanted}`))
      : notes.filter((note) => collisionKey(note.name) === wanted);
  if (matches.length === 0) return { kind: "none" };
  if (matches.length === 1) return { kind: "unique", note: matches[0] };
  const depth = (note: NoteRef) => segments(stemPath(note));
  const best = Math.min(...matches.map(depth));
  const closest = matches.filter((note) => depth(note) === best);
  if (closest.length === 1) return { kind: "shortest", note: closest[0] };
  return { kind: "ambiguous", candidates: closest };
}

export interface LinkTargetItem {
  id: string;
  /** What is shown. */
  label: string;
  /** The folder, or the creation hint. */
  description?: string;
  /** What goes between `[[` and `]]`: the name, or the path when another note has the same name. */
  target: string;
  /** "Create note": the target does not exist yet. */
  create?: boolean;
}

/** Lower is better; `null` does not match. */
function score(query: string, note: NoteRef): number | null {
  const name = collisionKey(note.name);
  const path = collisionKey(stemPath(note));
  if (!query) return 5;
  if (name === query) return 0;
  if (name.startsWith(query)) return 1;
  if (name.split(/[\s_-]+/).some((word) => word.startsWith(query))) return 2;
  if (name.includes(query)) return 3;
  if (path.includes(query)) return 4;
  // Subsequence: the typed letters appear in order ("rdm" finds "Readme").
  let at = 0;
  for (const ch of query) {
    at = name.indexOf(ch, at);
    if (at < 0) return null;
    at += 1;
  }
  return 6;
}

/**
 * The suggestions after `[[query`: matching notes ranked by closeness, then (last) "Create note"
 * when no note has exactly that name and the name is a valid note title (Step 1b rule).
 */
export function rankLinkTargets(rawQuery: string, notes: NoteRef[], limit = 20): LinkTargetItem[] {
  const query = collisionKey(rawQuery.trim());
  const nameCount = new Map<string, number>();
  for (const note of notes) nameCount.set(collisionKey(note.name), (nameCount.get(collisionKey(note.name)) ?? 0) + 1);
  const ranked = notes
    .map((note) => ({ note, rank: score(query, note) }))
    .filter((entry): entry is { note: NoteRef; rank: number } => entry.rank !== null)
    .sort((a, b) => a.rank - b.rank || a.note.rel.length - b.note.rel.length || a.note.rel.localeCompare(b.note.rel, "en"))
    .slice(0, limit);
  const items: LinkTargetItem[] = ranked.map(({ note }) => ({
    id: `note:${note.rel}`,
    label: note.name,
    description: note.folder || undefined,
    // A name that two notes share is written with its path, so the link points at this one.
    target: (nameCount.get(collisionKey(note.name)) ?? 0) > 1 ? stemPath(note) : note.name,
  }));
  const typed = rawQuery.trim();
  const taken = notes.some((note) => collisionKey(note.name) === query || collisionKey(stemPath(note)) === query);
  if (typed && !taken && !typed.includes("/") && checkEntryName(`${typed}.md`, "markdown") === null) {
    items.push({ id: `create:${typed}`, label: `Create note "${typed}"`, target: typed, create: true });
  }
  return items;
}
