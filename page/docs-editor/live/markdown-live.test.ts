// @vitest-environment jsdom
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { LiveFile, LivePeer } from "./live-file";
import type { LivePart } from "./live-value";
import { createLiveMarkdown } from "./markdown-live";
import { placeAt } from "./places";

const TEXT = "# Title\n\nFirst paragraph\n\nSecond paragraph";
let view: EditorView;
let peers: LivePeer[] = [];
let tell = () => undefined as void;
const published: LivePart[] = [];
const live = {
  peers: () => peers,
  subscribe: (listener: () => void) => { tell = listener; return () => { tell = () => undefined; }; },
  publish: (part: LivePart) => { published.push(part); },
} as unknown as LiveFile;

const tick = () => vi.advanceTimersByTimeAsync(0);
const peer = (id: string, anchor: number, head: number, source = TEXT): LivePeer => {
  const doc = EditorState.create({ doc: source }).doc;
  return { id, name: "Anna", color: 0, lastActiveAt: Date.now(), value: { v: 1, who: "anna", n: 1, md: { a: placeAt(doc, anchor), h: placeAt(doc, head), typing: false } } };
};
const marks = (kind: string) => [...view.dom.querySelectorAll(`[data-rp-collab-kind="${kind}"]`)];

let markdown: ReturnType<typeof createLiveMarkdown>;
beforeEach(async () => {
  vi.useFakeTimers();
  peers = [];
  published.length = 0;
  markdown = createLiveMarkdown({});
  view = new EditorView({ parent: document.body, state: EditorState.create({ doc: TEXT, extensions: markdown.extension }) });
  markdown.attach(live);
  await tick();
});
afterEach(() => { markdown.attach(null); view.destroy(); vi.useRealTimers(); });

it("draws a caret with a name and a selection, and leaves the text alone", async () => {
  peers = [peer("a", 9, 14), peer("b", 30, 30)];
  tell();
  await tick();
  expect(marks("caret")).toHaveLength(2);
  expect(marks("selection").map((mark) => mark.textContent).join("")).toBe("First");
  expect(marks("caret")[0].textContent).toBe("Anna");
  expect(view.state.doc.toString()).toBe(TEXT);
  peers = [];
  tell();
  await tick();
  expect(marks("caret")).toHaveLength(0);
});

it("a mark moves with this person's typing and is looked for again after a load", async () => {
  peers = [peer("a", 30, 30)];
  tell();
  await tick();
  const caretAt = () => view.posAtDOM(marks("caret")[0]);
  expect(caretAt()).toBe(30);
  view.dispatch({ changes: { from: 0, insert: "xx" }, userEvent: "input.type" });
  await tick();
  expect(caretAt()).toBe(32);
  view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: `new line\n\n${TEXT}` } });
  await tick();
  expect(caretAt()).toBe(30 + "new line\n\n".length);
});

it("tells only what the person did", async () => {
  view.dispatch({ selection: { anchor: 3 } });
  view.dispatch({ changes: { from: 0, insert: "loaded" } });
  expect(published).toEqual([]);
  view.dispatch({ selection: { anchor: 4 }, userEvent: "select.pointer" });
  expect(published.at(-1)!.md).toMatchObject({ h: { line: 1, col: 4 }, typing: false });
  view.dispatch({ changes: { from: 4, insert: "a" }, selection: { anchor: 5 }, userEvent: "input.type" });
  expect(published.at(-1)!.md).toMatchObject({ h: { line: 1, col: 5 }, typing: true });
  await vi.advanceTimersByTimeAsync(2_000);
  expect(published.at(-1)!.md!.typing).toBe(false);
});
