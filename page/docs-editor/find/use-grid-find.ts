// The app's find over a table that draws only the rows in view (a CSV sheet, an Excel sheet): the rows are read from
// their source, and the cells are marked as they come into view.
import { useEffect, useRef, useState, type RefObject } from "react";
import type { FindBarProps } from "@rightplace/ui";
import { addFindStyle, findInText, firstFrom, markOf, useFindState, usePlaces, type FindState } from "./find-state.js";

export interface FindRow {
  /** The table's row key. */
  key: string;
  /** Where the row stands in the table, from 0. */
  position: number;
  cells: { column: string; /** "B12" */ name: string; text: string }[];
}

interface CellHit {
  key: string;
  position: number;
  column: string;
  name: string;
  text: string;
  parts: [number, number][];
  similar: boolean;
}

interface Options {
  /** What holds the table. */
  root: RefObject<HTMLElement | null>;
  enabled: boolean;
  rowHeight: number;
  /** All rows in the order of the table, some at a time. */
  read(): AsyncIterable<FindRow[]> | Iterable<FindRow[]>;
  /** Before a place is gone to: a table that has only the rows in view reads those around it. */
  onGo?(position: number): void;
  /** Changes when the rows are others: they are read again. */
  content: unknown;
}

const TYPING_MS = 120;
/** While a long table is read, what was found so far is shown this often. */
const SHOW_MS = 300;
const MOST_HITS = 5000;
const DRAW_WAIT_MS = 50, DRAW_TRIES = 40;
const NONE: CellHit[] = [];
const NOTHING = { search: "", hits: NONE };

const cellOf = (root: HTMLElement | null, hit: CellHit) =>
  root?.querySelector<HTMLElement>(`td[data-row-key="${hit.key}"][data-col-id="${hit.column}"]`) ?? null;
const scrollerOf = (root: HTMLElement | null) => root?.querySelector<HTMLElement>(".comp-smart-table__scroll") ?? null;

export function useGridFind({ root, enabled, rowHeight, read, onGo, content }: Options): { find: FindState; bar: FindBarProps } {
  const find = useFindState(root, enabled);
  const { open, query, options } = find;
  const [found, setFound] = useState(NOTHING);
  const [busy, setBusy] = useState(false);
  const readRef = useRef(read);
  readRef.current = read;

  // Another search begins with nothing; the same one over changed rows keeps its places until it is done.
  const search = open ? JSON.stringify([query.trim(), options]) : "";
  const hits = found.search === search ? found.hits : NONE;
  const shownFor = useRef("");
  useEffect(() => {
    if (!open || !query.trim()) { shownFor.current = ""; setFound(NOTHING); setBusy(false); return; }
    let current = true;
    const again = shownFor.current === search;
    setBusy(true);
    const timer = setTimeout(() => void (async () => {
      const all: CellHit[] = [];
      let shown = performance.now();
      try {
        for await (const rows of readRef.current()) {
          if (!current) return;
          for (const { key, position, cells } of rows) {
            for (const cell of cells) for (const { parts, similar } of findInText(cell.text, query, options)) all.push({ key, position, ...cell, parts, similar });
          }
          if (all.length >= MOST_HITS) break;
          if (!again && all.length > 0 && performance.now() - shown > SHOW_MS) { shown = performance.now(); setFound({ search, hits: [...all] }); }
        }
      } catch (error) {
        console.error("[docs-find] the rows could not be read:", error);
      }
      if (!current) return;
      shownFor.current = search;
      setFound({ search, hits: all.slice(0, MOST_HITS) });
      setBusy(false);
    })(), TYPING_MS);
    return () => { current = false; clearTimeout(timer); };
  }, [open, search, content]);

  const waiting = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(waiting.current), [open]);
  const go = (hit: CellHit) => {
    clearTimeout(waiting.current);
    const area = scrollerOf(root.current);
    if (!area) return;
    onGo?.(hit.position);
    if (!cellOf(root.current, hit)) area.scrollTop = Math.max(0, hit.position * rowHeight - area.clientHeight / 2);
    let tries = 0;
    const reveal = () => {
      const cell = cellOf(root.current, hit);
      if (!cell) {
        if (++tries < DRAW_TRIES) waiting.current = setTimeout(reveal, DRAW_WAIT_MS);
        return;
      }
      const at = cell.getBoundingClientRect(), view = area.getBoundingClientRect();
      const top = view.top + (area.querySelector("thead")?.getBoundingClientRect().height ?? 0);
      if (at.top < top || at.bottom > view.bottom) area.scrollTop += at.top - top - (view.bottom - top) / 2;
      if (at.left < view.left + 48 || at.right > view.right) area.scrollLeft += at.left - view.left - view.width * 0.3;
    };
    reveal();
  };

  const { now, bar } = usePlaces<CellHit>(find, {
    hits,
    start: (all) => {
      const top = (scrollerOf(root.current)?.scrollTop ?? 0) / rowHeight;
      return firstFrom(all, (hit) => hit.position >= top);
    },
    same: (a, b) => a.key === b.key && a.column === b.column && a.parts[0][0] === b.parts[0][0],
    go,
    result: ({ name, text, parts, similar }) => ({ where: name, text, parts, similar }),
  });

  // The table draws its rows as they come into view.
  useEffect(() => {
    const element = root.current;
    if (!element || hits.length === 0) return;
    addFindStyle();
    const marks = new Map<string, string>();
    hits.forEach((hit, index) => {
      const cell = `${hit.key}\0${hit.column}`, mark = markOf(hit, index === now);
      if (mark === "now" || !marks.has(cell) || (mark === "hit" && marks.get(cell) === "similar")) marks.set(cell, mark);
    });
    const paint = () => {
      for (const cell of element.querySelectorAll<HTMLElement>("td[data-row-key]")) {
        const mark = marks.get(`${cell.dataset.rowKey}\0${cell.dataset.colId}`);
        if (cell.dataset.docsFind === mark) continue;
        if (mark) cell.dataset.docsFind = mark;
        else delete cell.dataset.docsFind;
      }
    };
    paint();
    const observer = new MutationObserver(paint);
    observer.observe(element, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-row-key", "data-col-id"] });
    return () => {
      observer.disconnect();
      for (const cell of element.querySelectorAll<HTMLElement>("td[data-docs-find]")) delete cell.dataset.docsFind;
    };
  }, [root, hits, now]);

  return { find, bar: { ...bar, busy } };
}
