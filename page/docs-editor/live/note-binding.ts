// Joins the note editor to the shared text: what the person changes goes to the session, what
// others change goes into the editor. The editor shows the note without its frontmatter; the
// session holds the whole file.

import { Annotation, Transaction, type Extension } from "@codemirror/state";
import { ViewPlugin, type EditorView } from "@codemirror/view";
import { splitFrontmatter } from "../lib/frontmatter.js";
import { applyEdits, diffText, type TextEdit } from "./text-merge.js";

/** Marks a change that came from somebody else: it is not told back, and not undone by this person. */
export const fromOthers = Annotation.define<boolean>();

export interface NoteBinding {
  /** Stays the same for the life of the page. */
  extension: Extension;
  /** What the person changed, in positions of the whole file before the change. Null: tells nobody. */
  listen(typed: ((edits: TextEdit[]) => void) | null): void;
  /** Others' edits of the whole file; `text` is what it is afterwards. */
  show(edits: readonly TextEdit[], text: string): void;
}

export interface NoteBindingHost {
  prefix(): string;
  setPrefix(prefix: string): void;
}

export function createNoteBinding(host: NoteBindingHost): NoteBinding {
  let view: EditorView | null = null;
  let typed: ((edits: TextEdit[]) => void) | null = null;

  const extension = ViewPlugin.define((shown) => {
    view = shown;
    return {
      update(update) {
        if (!typed) return;
        for (const transaction of update.transactions) {
          if (!transaction.docChanged || transaction.annotation(fromOthers)) continue;
          const offset = host.prefix().length;
          const edits: TextEdit[] = [];
          transaction.changes.iterChanges((from, to, _fromB, _toB, inserted) => {
            edits.push({ from: from + offset, to: to + offset, text: inserted.toString() });
          }, true);
          typed(edits);
        }
      },
      destroy() {
        if (view === shown) view = null;
      },
    };
  });

  function change(edits: readonly TextEdit[]): void {
    if (!view || !edits.length) return;
    view.dispatch({
      changes: edits.map(({ from, to, text }) => ({ from, to, insert: text })),
      annotations: [fromOthers.of(true), Transaction.addToHistory.of(false), Transaction.remote.of(true)],
    });
  }

  return {
    extension,
    listen(next) { typed = next; },
    show(edits, text) {
      if (!view) return;
      const prefix = host.prefix();
      const end = prefix.length;
      const above = edits.filter((edit) => edit.to < end || (edit.to === end && edit.from < end));
      const below = edits.filter((edit) => edit.from >= end);
      if (above.length + below.length === edits.length) {
        if (above.length) host.setPrefix(applyEdits(prefix, above));
        change(below.map((edit) => ({ ...edit, from: edit.from - end, to: edit.to - end })));
        if (host.prefix().length + view.state.doc.length === text.length) return;
      }
      // A change across the end of the frontmatter, or an editor that shows something else.
      const next = splitFrontmatter(text);
      host.setPrefix(next.prefix);
      change(diffText(view.state.doc.toString(), next.body));
    },
  };
}
