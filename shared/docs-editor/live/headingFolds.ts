// Heading folds in the live Markdown editor, as in the former editor
// (@rightplace/markdown-editor headingFolds.ts): an arrow at the left of a heading
// that has a section body (shown on hover) folds the section up to the next
// heading of the same or a higher level; a folded heading shows "Show more".
// Moving the cursor into a folded body unfolds it. Folds live with the open
// document only (not saved), as before.

import { type EditorState, type Extension, type Range, type Text, StateEffect, StateField } from "@codemirror/state";
import { syntaxTree } from "@codemirror/language";
import { Decoration, type DecorationSet, EditorView, ViewPlugin, type ViewUpdate, WidgetType } from "@codemirror/view";

const ATX = /^ {0,3}(#{1,6})(?:\s|$)/;
const SETEXT = /^ {0,3}(=+|-+)\s*$/;
const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const BLANK = /^\s*$/;

interface Heading {
  /** Start of the heading's first line, and the end of its last line. */
  from: number;
  lineEnd: number;
  level: number;
}

/** The heading starting on line `lineNo`, if any. */
function headingAt(doc: Text, lineNo: number): Heading | null {
  const line = doc.line(lineNo);
  const atx = ATX.exec(line.text);
  if (atx) return { from: line.from, lineEnd: line.to, level: atx[1].length };
  if (lineNo < doc.lines && !BLANK.test(line.text) && !FENCE.test(line.text)) {
    const next = doc.line(lineNo + 1);
    const setext = SETEXT.exec(next.text);
    if (setext) return { from: line.from, lineEnd: next.to, level: setext[1][0] === "=" ? 1 : 2 };
  }
  return null;
}

/** The hidden body of a heading's section: the lines after it up to the last non-blank line before
 *  the next heading of the same or a higher level (or the document end). null when the body is empty. */
export function sectionBody(doc: Text, heading: Heading, limit = Infinity): { from: number; to: number } | null {
  const startLine = doc.lineAt(heading.lineEnd).number + 1;
  let lastContent = -1;
  let fence: string | null = null;
  let scanned = 0;
  for (let n = startLine; n <= doc.lines; n++) {
    if (++scanned > limit) return lastContent >= 0 ? { from: doc.line(startLine).from, to: lastContent } : null;
    const line = doc.line(n);
    if (fence) {
      if (line.text.trim().startsWith(fence)) fence = null;
      lastContent = line.to;
      continue;
    }
    const f = FENCE.exec(line.text);
    if (f) {
      fence = f[1].slice(0, 3);
      lastContent = line.to;
      continue;
    }
    const next = headingAt(doc, n);
    if (next && next.level <= heading.level) break;
    if (!BLANK.test(line.text)) lastContent = line.to;
  }
  if (lastContent < 0) return null;
  return { from: doc.line(startLine).from, to: lastContent };
}

const toggleFold = StateEffect.define<number>();

interface Fold {
  heading: Heading;
  body: { from: number; to: number };
}

function headingFromLine(doc: Text, pos: number): Heading | null {
  return headingAt(doc, doc.lineAt(pos).number);
}

const foldField = StateField.define<Fold[]>({
  create: () => [],
  update(folds, tr) {
    let next = folds;
    if (tr.docChanged && next.length) {
      next = next.flatMap((f) => {
        let touched = false;
        tr.changes.iterChangedRanges((fromA, toA) => {
          if (fromA <= f.body.to + 1 && toA >= f.heading.from) touched = true;
        });
        if (!touched) {
          const map = (p: number, assoc: number) => tr.changes.mapPos(p, assoc);
          return [{
            heading: { ...f.heading, from: map(f.heading.from, 1), lineEnd: map(f.heading.lineEnd, -1) },
            body: { from: map(f.body.from, 1), to: map(f.body.to, -1) },
          }];
        }
        const from = tr.changes.mapPos(f.heading.from, 1);
        const heading = headingFromLine(tr.state.doc, from);
        if (!heading || heading.from !== from) return [];
        const body = sectionBody(tr.state.doc, heading);
        return body ? [{ heading, body }] : [];
      });
    }
    for (const effect of tr.effects) {
      if (!effect.is(toggleFold)) continue;
      const at = next.findIndex((f) => f.heading.from === effect.value);
      if (at >= 0) {
        next = next.filter((_, i) => i !== at);
        continue;
      }
      const heading = headingFromLine(tr.state.doc, effect.value);
      const body = heading ? sectionBody(tr.state.doc, heading) : null;
      if (heading && body) next = [...next, { heading, body }].sort((a, b) => a.heading.from - b.heading.from);
    }
    // The cursor moving into a folded body unfolds it.
    if (tr.selection && next.length) {
      const { anchor, head } = tr.state.selection.main;
      const inside = (p: number) => next.some((f) => p >= f.body.from && p <= f.body.to);
      if (inside(anchor) || inside(head)) next = next.filter((f) => !(anchor >= f.body.from && anchor <= f.body.to) && !(head >= f.body.from && head <= f.body.to));
    }
    return next;
  },
  provide: (field) => EditorView.decorations.from(field, (folds) => hiddenBodies(folds)),
});

function hiddenBodies(folds: Fold[]): DecorationSet {
  const ranges: Range<Decoration>[] = [];
  let until = -1;
  for (const f of folds) {
    // A fold inside an already hidden body adds nothing.
    if (f.body.from <= until) continue;
    ranges.push(Decoration.replace({ block: true }).range(f.body.from, f.body.to));
    until = f.body.to;
  }
  return Decoration.set(ranges);
}

class ToggleWidget extends WidgetType {
  constructor(readonly at: number, readonly label: string, readonly expanded: boolean, readonly text?: string) { super(); }
  eq(other: ToggleWidget) {
    return other.at === this.at && other.label === this.label && other.expanded === this.expanded && other.text === this.text;
  }
  toDOM(view: EditorView) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = this.text ? "markdown-editor__heading-show-more" : "markdown-editor__heading-toggle";
    button.textContent = this.text ?? "";
    button.setAttribute("aria-label", this.label);
    button.setAttribute("aria-expanded", String(this.expanded));
    button.addEventListener("mousedown", (event) => event.preventDefault());
    button.addEventListener("click", () => {
      const pos = view.posAtDOM(button);
      const heading = headingFromLine(view.state.doc, pos);
      if (!heading) return;
      const folded = view.state.field(foldField).some((f) => f.heading.from === heading.from);
      const body = folded ? null : sectionBody(view.state.doc, heading);
      const { anchor, head } = view.state.selection.main;
      const inBody = (p: number) => !!body && p >= body.from && p <= body.to;
      view.dispatch({
        effects: toggleFold.of(heading.from),
        ...(inBody(anchor) || inBody(head) ? { selection: { anchor: heading.lineEnd } } : {}),
      });
    });
    return button;
  }
  ignoreEvent() { return true; }
}

function headingName(state: EditorState, h: Heading): string {
  const text = state.doc.lineAt(h.from).text.replace(/^ {0,3}#{1,6}\s*/, "").replace(/\s#+\s*$/, "").trim();
  return text || "section";
}

/** Arrows on the visible headings that have a body (lines scanned only near the viewport). */
const toggles = ViewPlugin.fromClass(class {
  decorations: DecorationSet;
  constructor(view: EditorView) { this.decorations = this.build(view); }
  update(u: ViewUpdate) {
    if (u.docChanged || u.viewportChanged || syntaxTree(u.startState) !== syntaxTree(u.state) || u.transactions.some((tr) => tr.effects.some((e) => e.is(toggleFold)))
      || u.startState.field(foldField) !== u.state.field(foldField)) {
      this.decorations = this.build(u.view);
    }
  }
  build(view: EditorView): DecorationSet {
    const { state } = view;
    const doc = state.doc;
    const folds = state.field(foldField);
    const ranges: Range<Decoration>[] = [];
    const found: Heading[] = [];
    for (const { from, to } of view.visibleRanges) {
      syntaxTree(state).iterate({
        from,
        to,
        enter: (node) => {
          const m = /^(?:ATX|Setext)Heading(\d)$/.exec(node.name);
          if (!m) return node.name === "Document";
          const first = doc.lineAt(node.from);
          if (!found.some((h) => h.from === first.from)) {
            found.push({ from: first.from, lineEnd: doc.lineAt(node.to).to, level: Number(m[1]) });
          }
          return false;
        },
      });
    }
    {
      for (const h of found) {
        const folded = folds.some((f) => f.heading.from === h.from);
        // A body is looked for within a short distance: enough to know whether the section is empty.
        if (!folded && !sectionBody(doc, h, 400)) continue;
        const name = headingName(state, h);
        ranges.push(Decoration.line({ class: "cm-rp-foldable-heading" }).range(h.from));
        ranges.push(Decoration.widget({
          widget: new ToggleWidget(h.from, `${folded ? "Expand" : "Collapse"} ${name}`, !folded),
          side: -1,
        }).range(h.from));
        if (folded) {
          ranges.push(Decoration.widget({
            widget: new ToggleWidget(h.from, `Show more for ${name}`, false, "Show more"),
            side: 1,
          }).range(h.lineEnd));
        }
      }
    }
    return Decoration.set(ranges, true);
  }
}, { decorations: (v) => v.decorations });

export function headingFolds(): Extension {
  return [foldField, toggles];
}
