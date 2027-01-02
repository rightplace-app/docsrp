// RightPlace's Back and Forward for the screens of this page. Copied from the Applet skill
// (references/back-and-forward.md), because a page that imports a name an older RightPlace lacks does not load.
import { useLayoutEffect, useRef } from "react";

type Answer = void | "gone" | "stay";
interface History {
  readonly start: unknown;
  push(state: unknown): void;
  replace(state: unknown): void;
  onGo(show: (state: unknown) => Answer | Promise<Answer>): () => void;
}
/** What shows a screen again. `false`: the person stays (unsaved work). `"gone"`: it was deleted, so Back skips it. */
export type ShowScreen<T> = (value: T) => unknown;

interface Screen { value: unknown; show: ShowScreen<never> }
interface Book { history: History; state: Record<string, unknown>; waiting: Set<string>; screens: Map<string, Screen>; queued: "push" | "replace" | null }

const books = new WeakMap<History, Book>();
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const isState = (raw: unknown): raw is Record<string, unknown> => typeof raw === "object" && raw !== null && !Array.isArray(raw);

function bookOf(history: History): Book {
  const known = books.get(history);
  if (known) return known;
  const state = isState(history.start) ? history.start : {};
  const book: Book = { history, state, waiting: new Set(Object.keys(state)), screens: new Map(), queued: null };
  books.set(history, book);
  history.onGo(async (raw) => {
    const before = book.state;
    const next = isState(raw) ? raw : {};
    book.state = next;
    book.waiting = new Set(Object.keys(next));
    for (const [key, value] of Object.entries(next)) {
      const screen = book.screens.get(key);
      if (!screen) continue;
      book.waiting.delete(key);
      if (same(screen.value, value)) continue;
      const answer = await screen.show(value as never);
      if (answer !== false && answer !== "gone") continue;
      book.state = before;
      book.waiting.clear();
      return answer === "gone" ? "gone" : "stay";
    }
  });
  return book;
}

/** Values that change in the same moment are one step. */
function tell(book: Book, how: "push" | "replace"): void {
  const isQueued = book.queued !== null;
  if (book.queued !== "push") book.queued = how;
  if (isQueued) return;
  queueMicrotask(() => {
    const queued = book.queued;
    book.queued = null;
    if (queued) book.history[queued](book.state);
  });
}

/** Shows the screen the page was left on. When it is gone, what the page shows takes its place, without a step. */
function bringBack(book: Book, key: string, screen: Screen): void {
  const last = book.state[key];
  void Promise.resolve((screen.show as ShowScreen<unknown>)(last)).then((answer) => {
    if ((answer !== false && answer !== "gone") || !same(book.state[key], last)) return;
    if (screen.value === null || screen.value === undefined) { book.waiting.add(key); return; }
    book.state = { ...book.state, [key]: screen.value };
    tell(book, "replace");
  }, (error) => console.error("[history] the last screen was not shown:", error));
}

/**
 * `value` says which screen is open; each change is a step for Back and Forward. `show` opens a screen again, usually
 * the setter of the value. A value that is not known yet is null or undefined: it is no step, and neither is the first.
 */
export function useHistoryStep<T>(ctx: { sdk: object }, key: string, value: T | null | undefined, show: ShowScreen<T>): void {
  const history = (ctx.sdk as { history?: History }).history;
  const screen = useRef<Screen>({ value, show });
  screen.current.value = value;
  screen.current.show = show;
  const comesBack = useRef(false);
  const json = value === null || value === undefined ? null : JSON.stringify(value);

  useLayoutEffect(() => {
    if (!history) return;
    const book = bookOf(history);
    const own = screen.current;
    book.screens.set(key, own);
    // Where the page was when it was last here.
    if (book.waiting.delete(key) && !same(own.value, book.state[key])) {
      comesBack.current = true;
      bringBack(book, key, own);
    }
    return () => { if (book.screens.get(key) === own) book.screens.delete(key); };
  }, [history, key]);

  useLayoutEffect(() => {
    // This is still the value from before the last screen is back.
    if (comesBack.current) { comesBack.current = false; return; }
    if (!history || json === null) return;
    const book = bookOf(history);
    const next: unknown = JSON.parse(json);
    // The page did not know its screens yet when it was asked for the last one: now it does.
    const asksAgain = book.waiting.delete(key);
    if (same(book.state[key], next)) return;
    if (asksAgain) { bringBack(book, key, screen.current); return; }
    const isFirst = !(key in book.state);
    book.state = { ...book.state, [key]: next };
    tell(book, isFirst ? "replace" : "push");
  }, [history, key, json]);
}
