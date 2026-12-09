// Decides when a Markdown note may be written and which text is written, so an unedited note
// is never rewritten from the visual editor's normalized text (which can differ from the file).
//
// - `saved`: the text last read from or written to the file (the conflict base, byte for byte).
// - `clean`: what the visual editor reports for the note right after load or save. An editor
//   update is a user edit only when it differs from this, never when it merely differs from the
//   file (normalizing can change the text without an edit).
// - `pending`: the exact text to write for the latest edit (visual text or Source panel text).
import { matchLayout } from "./layout.js";

/**
 * "editor": the visual editor's text; "source": the raw source panel's whole file text; "text": the
 * whole file text from the live editor, which edits the file text itself (no normalization), so it
 * is written verbatim like "source" but has no editor-normalized copy to keep.
 */
export type EditOrigin = "editor" | "source" | "text";

export interface SaveGuard {
  saved: string;
  clean: string | null;
  pending: string | null;
}

export function loadedGuard(saved: string, editorNormalized: string | null): SaveGuard {
  return { saved, clean: editorNormalized, pending: null };
}

/**
 * `text` is the visual editor's text for origin "editor" and the raw source for "source".
 * `prefix` is text the editor never sees (a note's frontmatter): it is written in front of an
 * editor-origin edit and ignored for a source edit, whose text already contains everything.
 */
export function afterEdit(
  guard: SaveGuard,
  text: string,
  origin: EditOrigin,
  editorNormalized: string | null,
  prefix = "",
): { guard: SaveGuard; dirty: boolean } {
  if (origin === "text") {
    const dirty = text !== guard.saved;
    return { guard: { ...guard, pending: dirty ? text : null }, dirty };
  }
  if (origin === "source") {
    // The visual editor was re-rendered from the source, so its text is the new baseline.
    const dirty = text !== guard.saved;
    return {
      guard: { ...guard, clean: editorNormalized ?? guard.clean, pending: dirty ? text : null },
      dirty,
    };
  }
  const dirty = guard.clean !== null ? text !== guard.clean : prefix + text !== guard.saved;
  // The editor's own layout is LF with no final newline: write the note in the layout its file had.
  const body = guard.saved.startsWith(prefix) ? guard.saved.slice(prefix.length) : guard.saved;
  return { guard: { ...guard, pending: dirty ? prefix + matchLayout(text, body) : null }, dirty };
}

/** The text a save must write, or null when there is nothing to write. */
export function textToSave(guard: SaveGuard): string | null {
  return guard.pending !== null && guard.pending !== guard.saved ? guard.pending : null;
}

/** Call after `written` reached the file; `editorNormalized` is the editor's text at that moment. */
export function afterSave(
  guard: SaveGuard,
  written: string,
  editorNormalized: string | null,
): { guard: SaveGuard; dirty: boolean } {
  if (guard.pending === written) {
    return { guard: { saved: written, clean: editorNormalized, pending: null }, dirty: false };
  }
  // The user typed while the save was in flight: the newer text is still pending.
  const next = { ...guard, saved: written };
  return { guard: next, dirty: textToSave(next) !== null };
}
