// Find and replace for the live editor, driven by the Docs find popup (DocFindPopup).
// Matches are highlighted on the visible lines only; counting stops at MAX_COUNT.

import { SearchQuery } from "@codemirror/search";
import { EditorSelection, StateEffect, StateField, type EditorState, type Extension } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, ViewPlugin, type ViewUpdate } from "@codemirror/view";

export const MAX_COUNT = 10000;

export const setFindQuery = StateEffect.define<SearchQuery | null>();

export const findQueryField = StateField.define<SearchQuery | null>({
  create: () => null,
  update: (value, tr) => {
    for (const effect of tr.effects) if (effect.is(setFindQuery)) value = effect.value;
    return value;
  },
});

const matchMark = Decoration.mark({ class: "cm-rp-find" });
const currentMark = Decoration.mark({ class: "cm-rp-find cm-rp-find--current" });

const findHighlight = ViewPlugin.fromClass(class {
  decorations: DecorationSet = Decoration.none;
  constructor(view: EditorView) { this.decorations = this.build(view); }
  update(update: ViewUpdate) {
    if (update.docChanged || update.viewportChanged || update.selectionSet ||
        update.startState.field(findQueryField) !== update.state.field(findQueryField)) {
      this.decorations = this.build(update.view);
    }
  }
  build(view: EditorView): DecorationSet {
    const query = view.state.field(findQueryField);
    if (!query || !query.valid) return Decoration.none;
    const main = view.state.selection.main;
    const ranges = [];
    for (const { from, to } of view.visibleRanges) {
      const cursor = query.getCursor(view.state, Math.max(0, from - 500), Math.min(view.state.doc.length, to + 500));
      for (let next = cursor.next(); !next.done; next = cursor.next()) {
        const { from: f, to: t } = next.value;
        if (t <= f) continue;
        ranges.push((f === main.from && t === main.to ? currentMark : matchMark).range(f, t));
      }
    }
    return Decoration.set(ranges, true);
  }
}, { decorations: (plugin) => plugin.decorations });

export function liveFind(): Extension {
  return [findQueryField, findHighlight];
}

export interface FindSpec {
  query: string;
  replace: string;
  caseSensitive: boolean;
}

export function makeQuery(spec: FindSpec): SearchQuery {
  return new SearchQuery({ search: spec.query, replace: spec.replace, caseSensitive: spec.caseSensitive, literal: true });
}

function matches(state: EditorState, query: SearchQuery): Array<{ from: number; to: number }> {
  const out: Array<{ from: number; to: number }> = [];
  const cursor = query.getCursor(state);
  for (let next = cursor.next(); !next.done && out.length < MAX_COUNT; next = cursor.next()) {
    if (next.value.to > next.value.from) out.push({ from: next.value.from, to: next.value.to });
  }
  return out;
}

/** 1-based index of the selected match and the total. */
export function findCount(state: EditorState): { current: number; total: number } {
  const query = state.field(findQueryField, false);
  if (!query || !query.valid) return { current: 0, total: 0 };
  const all = matches(state, query);
  const main = state.selection.main;
  const index = all.findIndex((m) => m.from === main.from && m.to === main.to);
  return { current: index + 1, total: all.length };
}

function select(view: EditorView, match: { from: number; to: number } | undefined): void {
  if (!match) return;
  view.dispatch({
    selection: EditorSelection.single(match.from, match.to),
    effects: EditorView.scrollIntoView(match.from, { y: "center" }),
    userEvent: "select.search",
  });
}

export function findNext(view: EditorView): void {
  const query = view.state.field(findQueryField, false);
  if (!query || !query.valid) return;
  const after = view.state.selection.main.to;
  const cursor = query.getCursor(view.state, after);
  const next = cursor.next();
  if (!next.done) return select(view, next.value);
  const first = query.getCursor(view.state).next();
  if (!first.done) select(view, first.value);
}

export function findPrevious(view: EditorView): void {
  const query = view.state.field(findQueryField, false);
  if (!query || !query.valid) return;
  const before = view.state.selection.main.from;
  const all = matches(view.state, query);
  if (!all.length) return;
  const previous = [...all].reverse().find((m) => m.to <= before && m.from < before);
  select(view, previous ?? all[all.length - 1]);
}

export function replaceCurrent(view: EditorView, replace: string): void {
  const query = view.state.field(findQueryField, false);
  if (!query || !query.valid) return;
  const main = view.state.selection.main;
  const cursor = query.getCursor(view.state, main.from, main.to);
  const hit = cursor.next();
  if (hit.done || hit.value.from !== main.from || hit.value.to !== main.to) {
    findNext(view);
    return;
  }
  view.dispatch({
    changes: { from: main.from, to: main.to, insert: replace },
    selection: EditorSelection.cursor(main.from + replace.length),
    userEvent: "input.replace",
  });
  findNext(view);
}

export function replaceAll(view: EditorView, replace: string): number {
  const query = view.state.field(findQueryField, false);
  if (!query || !query.valid) return 0;
  const all = matches(view.state, query);
  if (!all.length) return 0;
  view.dispatch({
    changes: all.map((m) => ({ from: m.from, to: m.to, insert: replace })),
    userEvent: "input.replace.all",
  });
  return all.length;
}
