// RightPlace's own find (Cmd/Ctrl+F) for every kind of document in Docs. The bar, the keys and the rules of what
// matches are the app's (`FindBar`, `useFindControls`, `findInBlocks` of @rightplace/ui); Docs only says what is
// searched and goes to the places. No panel draws a find of its own.
import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import * as RightPlaceUI from "@rightplace/ui";
import type { FindBarProps, FindControls, FindResult } from "@rightplace/ui";

// Taken from the whole module: a page that imports a name an older Core UI does not have would not load at all there.
const UI = RightPlaceUI as Partial<Pick<typeof RightPlaceUI, "FindBar" | "useFindControls" | "useTextFind" | "findInBlocks" | "findInText">>;
export const FindBar = UI.FindBar;
export const findInBlocks: typeof RightPlaceUI.findInBlocks = UI.findInBlocks ?? (() => []);
export const findInText: typeof RightPlaceUI.findInText = UI.findInText ?? (() => []);

/** As many as the bar lists. */
export const LISTED = 200;

const nothing = () => {};
const CLOSED: FindControls = {
  open: false, query: "", setQuery: nothing, options: { similar: true, matchCase: false }, setOptions: nothing, focusKey: 0, show: nothing, close: nothing,
};
const useControls: typeof RightPlaceUI.useFindControls = UI.useFindControls ?? (() => CLOSED);

/** The find over text that stands in the page. An older Core UI never opens it. */
export const useTextFind: typeof RightPlaceUI.useTextFind = UI.useTextFind ?? (() => ({
  ...CLOSED,
  bar: { query: "", onQueryChange: nothing, now: 0, total: 0, onStep: nothing, onClose: nothing },
}));

type Step = (by: 1 | -1) => void;
export interface FindState extends FindControls {
  /** What Cmd/Ctrl+G does; `usePlaces` sets it. */
  step: RefObject<Step>;
}

/** Open or closed, the words and the keys, for something the page cannot search by itself. */
export function useFindState(root: RefObject<HTMLElement | null>, enabled = true): FindState {
  const step = useRef<Step>(nothing);
  return { ...useControls({ root, enabled, onStep: (by) => step.current(by) }), step };
}

export interface PlacesOptions<Hit> {
  /** In the order of the document. A new array when they were looked for again. */
  hits: readonly Hit[];
  /** The place to begin with: the first at or after what the person is reading. -1: none is. */
  start(hits: readonly Hit[]): number;
  same(a: Hit, b: Hit): boolean;
  go(hit: Hit): void;
  result(hit: Hit): FindResult;
}

/** Which place is the current one, and the bar for it. */
export function usePlaces<Hit extends { similar: boolean }>(find: FindState, options: PlacesOptions<Hit>): { now: number; bar: FindBarProps } {
  const { hits } = options;
  const [at, setAt] = useState(0);
  const latest = useRef({ at, options });
  latest.current = { at, options };
  /** The search whose first place was gone to, and the places it had then. */
  const gone = useRef<{ key: string; hits: readonly Hit[] }>({ key: "", hits: [] });
  const key = find.open ? JSON.stringify([find.query.trim(), find.options]) : "";
  useLayoutEffect(() => {
    if (!key) { gone.current = { key, hits: [] }; return; }
    const { at: was, options: { start, same, go } } = latest.current;
    if (hits.length === 0) return;
    if (gone.current.key !== key) {
      const begin = Math.max(0, start(hits));
      gone.current = { key, hits };
      setAt(begin);
      go(hits[begin]);
      return;
    }
    // The document changed, or more of it was read: the same place, wherever it is in the row now.
    const old = gone.current.hits[was];
    const now = old ? hits.findIndex((hit) => same(hit, old)) : -1;
    gone.current = { key, hits };
    setAt(now >= 0 ? now : Math.min(was, hits.length - 1));
  }, [key, hits]);

  const pick = (to: number) => {
    if (!hits[to]) return;
    setAt(to);
    options.go(hits[to]);
  };
  const now = Math.min(at, Math.max(0, hits.length - 1));
  find.step.current = (by) => { if (hits.length > 0) pick((now + by + hits.length) % hits.length); };
  return {
    now,
    bar: {
      query: find.query, onQueryChange: find.setQuery, options: find.options, onOptionsChange: find.setOptions, focusKey: find.focusKey,
      now, total: hits.length, results: find.open ? hits.slice(0, LISTED).map(options.result) : [],
      onPick: pick, onStep: (by) => find.step.current(by), onClose: find.close, placement: "docked",
    },
  };
}

/** The first of the typed words at or after a place, else the first of them: close words come after. */
export function firstFrom<Hit extends { similar: boolean }>(hits: readonly Hit[], reached: (hit: Hit) => boolean): number {
  const after = hits.findIndex((hit) => !hit.similar && reached(hit));
  return after >= 0 ? after : hits.findIndex((hit) => !hit.similar);
}

// The colors of the shared find, for text it cannot mark itself: an editor, a table and a PDF.
const STYLE_ID = "docs-find-style";
const STYLE = `
.docs-find-hit { background-color: #ffe27a; color: #111 !important; }
.docs-find-similar { background-color: rgb(217 142 4 / 0.18); text-decoration: underline 2px #d98e04; }
.docs-find-now { background-color: #ff9f33; color: #111 !important; }
.dark .docs-find-hit:not(.docs-find-now) { background-color: #6b5a12; color: #fff !important; }
td[data-docs-find] { background-color: rgb(255 226 122 / 0.45) !important; }
td[data-docs-find="similar"] { background-color: rgb(217 142 4 / 0.18) !important; }
td[data-docs-find="now"] { background-color: rgb(255 159 51 / 0.55) !important; box-shadow: inset 0 0 0 2px #ff9f33; }
::highlight(docs-pdf-find-hit) { background-color: rgb(255 214 64 / 0.45); color: transparent; }
::highlight(docs-pdf-find-similar) { background-color: rgb(217 142 4 / 0.22); color: transparent; }
::highlight(docs-pdf-find-now) { background-color: rgb(255 140 20 / 0.6); color: transparent; }`;

export function addFindStyle(): void {
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement("style");
  style.id = STYLE_ID;
  style.textContent = STYLE;
  document.head.append(style);
}

export type FindMark = "hit" | "similar" | "now";
export const markOf = (hit: { similar: boolean }, current: boolean): FindMark => (current ? "now" : hit.similar ? "similar" : "hit");
