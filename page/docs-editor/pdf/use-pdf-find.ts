// The app's find over a PDF: its text is read page by page and line by line, and the places are marked in the text
// layers of the pages that are drawn.
import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import type { BlockHit, FindBarProps } from "@rightplace/ui";
import { pageText } from "./lib/page-text.js";
import { addFindStyle, findInBlocks, firstFrom, markOf, useFindState, usePlaces, type FindMark, type FindState } from "../find/find-state.js";

/** One line. `start`: where it begins in the text of its page, the items joined as the text layer joins them. */
interface Line { page: number; start: number; text: string }
const NO_LINES: Line[] = [];
const LAYER_WAIT_MS = 50, LAYER_TRIES = 60;
const MARKS: FindMark[] = ["similar", "hit", "now"];
const nameOf = (mark: FindMark) => `docs-pdf-find-${mark}`;
const canMark = () => typeof Highlight !== "undefined" && typeof CSS !== "undefined" && "highlights" in CSS;

export function pageLines(page: number, items: readonly { str?: string; hasEOL?: boolean }[]): Line[] {
  const lines: Line[] = [];
  let line: Line | null = null, at = 0;
  for (const { str = "", hasEOL } of items) {
    if (str) {
      line ??= { page, start: at, text: "" };
      line.text += str;
      at += str.length;
    }
    if (hasEOL && line) { lines.push(line); line = null; }
  }
  if (line) lines.push(line);
  return lines;
}

/** Characters `from` to `to` of a page, in its text layer. */
function layerRange(layer: Element, from: number, to: number): Range | null {
  let at = 0, start: [Text, number] | null = null;
  for (const span of layer.querySelectorAll("span")) {
    const text = span.firstChild;
    if (!(text instanceof Text)) continue;
    if (!start && from < at + text.length) start = [text, from - at];
    if (start && to <= at + text.length) {
      const range = document.createRange();
      range.setStart(...start);
      range.setEnd(text, to - at);
      return range;
    }
    at += text.length;
  }
  return null;
}

interface Options {
  scroller: RefObject<HTMLElement | null>;
  doc: PDFDocumentProxy | null;
  /** The page shown, from 1. */
  page: number;
  continuous: boolean;
  goToPage(page: number): void;
}

export function usePdfFind({ scroller, doc, page, continuous, goToPage }: Options): { find: FindState; bar: FindBarProps } {
  const find = useFindState(scroller);
  const { open, query, options } = find;
  const [read, setRead] = useState<{ doc: PDFDocumentProxy | null; lines: Line[] }>({ doc: null, lines: NO_LINES });
  const lines = read.doc === doc ? read.lines : NO_LINES;
  const reading = open && doc !== null && read.doc !== doc;
  useEffect(() => {
    if (!reading || !doc) return;
    let current = true;
    void (async () => {
      const all: Line[] = [];
      try {
        for (let number = 1; number <= doc.numPages; number++) {
          const content = await pageText(await doc.getPage(number));
          if (!current) return;
          all.push(...pageLines(number, content.items as { str?: string; hasEOL?: boolean }[]));
        }
      } catch (error) {
        console.error("[docs-find] the PDF's text could not be read:", error);
      }
      if (current) setRead({ doc, lines: all });
    })();
    return () => { current = false; };
  }, [reading, doc]);

  const layerOf = (number: number) => scroller.current?.querySelector(continuous ? `[data-pdf-page="${number}"] .rp-pdf-textlayer` : ".rp-pdf-textlayer") ?? null;
  const hits = useMemo(() => (open ? findInBlocks(lines, query, options) : []), [open, lines, query, options]);
  const rangeOf = (hit: BlockHit, part: readonly [number, number]) => {
    const line = lines[hit.block], layer = line && (continuous || line.page === page) ? layerOf(line.page) : null;
    return layer ? layerRange(layer, line.start + part[0], line.start + part[1]) : null;
  };
  const latest = useRef(rangeOf);
  latest.current = rangeOf;

  const waiting = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(waiting.current), [open]);
  const go = (hit: BlockHit) => {
    clearTimeout(waiting.current);
    let tries = 0;
    const reveal = () => {
      const range = latest.current(hit, hit.parts[0]);
      if (!range) {
        if (++tries < LAYER_TRIES) waiting.current = setTimeout(reveal, LAYER_WAIT_MS);
        return;
      }
      range.startContainer.parentElement?.scrollIntoView({ block: "center", inline: "nearest" });
      if (canMark()) return;
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
    };
    if (latest.current(hit, hit.parts[0])) { reveal(); return; }
    // The page is not drawn: show it first, which scrolls to its top.
    goToPage(lines[hit.block].page);
    waiting.current = setTimeout(reveal, LAYER_WAIT_MS);
  };

  const { now, bar } = usePlaces<BlockHit>(find, {
    hits,
    start: (all) => firstFrom(all, (hit) => lines[hit.block].page >= page),
    same: (a, b) => a.block === b.block && a.parts[0][0] === b.parts[0][0],
    go,
    result: (hit) => ({ where: `Page ${lines[hit.block].page}`, text: lines[hit.block].text, parts: hit.parts, similar: hit.similar }),
  });

  // The pages draw their text as they come into view.
  useEffect(() => {
    const area = scroller.current;
    if (!area || hits.length === 0 || !canMark()) return;
    addFindStyle();
    const sets = MARKS.map((mark, priority) => {
      const set = new Highlight();
      set.priority = priority;
      CSS.highlights.set(nameOf(mark), set);
      return set;
    });
    const paint = () => {
      for (const set of sets) set.clear();
      hits.forEach((hit, index) => {
        for (const part of hit.parts) {
          const range = latest.current(hit, part);
          if (range) sets[MARKS.indexOf(markOf(hit, index === now))].add(range);
        }
      });
    };
    paint();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const observer = new MutationObserver(() => { clearTimeout(timer); timer = setTimeout(paint, LAYER_WAIT_MS); });
    observer.observe(area, { childList: true, subtree: true });
    return () => {
      clearTimeout(timer);
      observer.disconnect();
      for (const mark of MARKS) CSS.highlights.delete(nameOf(mark));
    };
  }, [scroller, hits, now, page, continuous]);

  return { find, bar: { ...bar, busy: reading } };
}
