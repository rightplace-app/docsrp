// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { TableInteraction } from "@rightplace/smart-table";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import { GLIDE_MS, collaboratorsOf, pointOf, useLiveCanvas, type LiveCanvas } from "./canvas-live";
import type { LiveFile, LivePeer } from "./live-file";
import type { LivePart } from "./live-value";
import { ENTERED_MS, editOf, peerMarks, selectionOf, useLiveSheet } from "./sheet-live";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ref = (rowKey: string, columnId: string) => ({ rowKey, columnId });
const peer = (id: string, part: LivePart, color = 0): LivePeer => ({ id, name: "Anna", color, lastActiveAt: 0, value: { v: 1, who: "anna", n: 1, ...part } });
const interaction = (over: Partial<TableInteraction>): TableInteraction => ({ activeCell: null, selectionRange: null, editingCell: null, cursor: null, ...over });

let published: LivePart[] = [];
let listeners: Set<() => void>;
let peers: LivePeer[] = [];
let live: LiveFile;
beforeEach(() => {
  published = [];
  peers = [];
  listeners = new Set();
  live = {
    peers: () => peers,
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    publish: (part: LivePart) => { published.push(part); },
  } as unknown as LiveFile;
});
afterEach(() => { vi.useRealTimers(); });

async function render<T>(hook: () => T) {
  const seen: { current: T } = { current: undefined as T };
  const root = createRoot(document.createElement("div"));
  function Probe() { seen.current = hook(); return null; }
  await act(async () => root.render(<Probe />));
  return { seen, unmount: () => act(async () => root.unmount()) };
}

it("a selected cell, a range and typed text go out and come back as the table's marks", () => {
  const range = { start: ref("4", "C"), end: ref("7", "E") };
  const sheet = { ...selectionOf(interaction({ activeCell: ref("4", "C"), selectionRange: range })), edit: editOf({ ...ref("4", "C"), before: "", value: 12, phase: "editing" }) };
  expect(sheet.edit).toEqual({ cell: { r: "4", c: "C" }, text: "12", cut: false });
  const { peerPresence, peerEdits } = peerMarks([peer("a", { sheet }), peer("b", {})]);
  expect(peerPresence).toEqual([expect.objectContaining({ peerId: "a", label: "Anna", activeCell: ref("4", "C"), selectionRange: range })]);
  expect(peerEdits).toEqual([expect.objectContaining({ peerId: "a", rowKey: "4", columnId: "C", value: "12", truncated: false })]);
  // One cell is no range.
  expect(selectionOf(interaction({ activeCell: ref("1", "A"), selectionRange: { start: ref("1", "A"), end: ref("1", "A") } })).range).toBeNull();
});

it("an entered value stays with the others until the file has it; a cancelled one goes at once", async () => {
  vi.useFakeTimers();
  const { seen, unmount } = await render(() => useLiveSheet(live));
  const edit = (value: string, phase: "editing" | "submitted") => seen.current!.onEditPreview({ ...ref("1", "A"), before: "", value, phase });
  edit("5", "editing");
  edit("56", "submitted");
  expect(published.at(-1)!.sheet!.edit!.text).toBe("56");
  vi.advanceTimersByTime(ENTERED_MS);
  expect(published.at(-1)!.sheet!.edit).toBeNull();
  edit("7", "editing");
  seen.current!.onEditPreview(null);
  expect(published.at(-1)!.sheet!.edit).toBeNull();
  await unmount();
  expect((await render(() => useLiveSheet(null))).seen.current).toBeNull();
});

it("only people on the same canvas page are shown, with pointer and selection", () => {
  const canvas = { page: "p1", x: 10, y: 20, ids: ["e1"] };
  const shown = collaboratorsOf([peer("a", { canvas }), peer("b", { canvas: { ...canvas, page: "p2" } })], "p1", new Map([["a", { x: 10, y: 20 }]]));
  expect([...shown.keys()]).toEqual(["a"]);
  expect([...shown.values()][0]).toMatchObject({ username: "Anna", pointer: { x: 10, y: 20 }, selectedElementIds: { e1: true } });
});

it("a pointer glides to its next place and stops there", () => {
  const glide = { from: { x: 0, y: 0 }, to: { x: 10, y: 20 }, since: 0 };
  expect(pointOf(glide, GLIDE_MS / 2)).toEqual({ x: 5, y: 10 });
  expect(pointOf(glide, 10_000)).toEqual({ x: 10, y: 20 });
});

it("the drawing engine is told collaborators only, never elements", async () => {
  const updateScene = vi.fn();
  const api = { current: { updateScene } as unknown as ExcalidrawImperativeAPI };
  const { seen, unmount } = await render<LiveCanvas>(() => useLiveCanvas(live, api, "p1", { current: null }));
  expect(updateScene).not.toHaveBeenCalled();
  peers = [peer("a", { canvas: { page: "p1", x: 1, y: 2, ids: [] } })];
  listeners.forEach((listener) => listener());
  peers = [];
  listeners.forEach((listener) => listener());
  expect(updateScene.mock.calls.map(([scene]) => [Object.keys(scene), scene.collaborators.size])).toEqual([[["collaborators"], 1], [["collaborators"], 0]]);
  seen.current.onPointerUpdate({ pointer: { x: 1.234, y: 5 } });
  seen.current.onSelection({ e1: true, e2: false });
  expect(published.at(-1)!.canvas).toEqual({ page: "p1", x: 1.2, y: 5, ids: ["e1"] });
  await unmount();
  expect(listeners.size).toBe(0);
});
