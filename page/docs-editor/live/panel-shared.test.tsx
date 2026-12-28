// @vitest-environment jsdom
// The real Docs panel with a note that somebody else has open too: what it shows, when it writes
// the file, and what it does with a change on the disk.

import { webcrypto } from "node:crypto";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createStore, Provider, useAtomValue, useSetAtom } from "jotai";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ConfirmProvider, ToastProvider } from "@rightplace/ui";
import { BridgedAtomProvider, ensureAgent, type AppletCtx } from "@rightplace/applet-sdk/v2";

// The panels of other file types are not part of this.
vi.mock("../pdf/PdfDocPanel.js", () => ({ default: () => null }));
vi.mock("../docx/DocxDocPanel.js", () => ({ default: () => null }));
vi.mock("../excel/ExcelDocPanel.js", () => ({ default: () => null }));
vi.mock("../dbml/DbmlDocPanel.js", () => ({ default: () => null }));
vi.mock("../canvas/DocsCanvasHost.js", () => ({ default: () => null }));
vi.mock("../sheet/DocsSheetHost.js", () => ({ default: () => null }));
vi.mock("@rightplace/code-editor", () => ({ CodeEditor: () => null }));
vi.mock("@rightplace/stock-images-picker", () => ({
  StockImageDetailModal: () => null, StockImagesPicker: () => null, StockImagesAlphaBadge: () => null, STOCK_IMAGES_PICKER_MODAL: {}, useDesignBundleAccess: () => false,
}));

import { EditorView } from "@codemirror/view";
import { setDocsCtx } from "../../host";
import DocsEditorPanel from "../DocsEditorPanel";
import { openFilePathAtom, selectedFileAtom } from "../lib/state-atoms";
import { streamName } from "./live-value";
import { Channel, Computer } from "./note-simulation";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
Range.prototype.getBoundingClientRect = () => new DOMRect();

const FOLDER = "/docs";
const NOTE = "/docs/note.md";
let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("crypto", webcrypto);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("IntersectionObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));
  for (const level of ["log", "debug", "warn", "error"] as const) vi.spyOn(console, level).mockImplementation(() => {});
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
const settle = (ms: number) => act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });

async function page(channel: Channel, text: string, reading: () => Promise<void> = async () => {}, access: "read" | "write" = "write", files = new Map([[NOTE, text], ["/docs/other.md", "other\n"]])) {
  const writes: { path: string; content: string }[] = [];
  const listeners = new Map<string, Set<(event: { payload: unknown }) => void>>();
  const changes = new Set<() => void>();
  // Every file has a stream of its own.
  const [note, elsewhere] = [await streamName("note.md"), new Channel()];
  const ctx = {
    resourceId: "r1", projectId: "p1", resourceFolderPath: FOLDER, resource: { access, shared: access === "read" }, methods: {}, hooks: {},
    sdk: {
      ephemeral: { open: async (name: string) => (name === note ? channel : elsewhere).stream("page") },
      people: { list: async () => [{ accountId: "me", name: "Me", me: true, picture: null, role: "owner" }], onChanged: async () => () => undefined },
      events: { listen: async (name: string, listener: (event: { payload: unknown }) => void) => {
        if (!listeners.has(name)) listeners.set(name, new Set());
        listeners.get(name)!.add(listener);
        return () => { listeners.get(name)!.delete(listener); };
      }, emit: async () => {} },
      appletState: { get: async () => null, set: async () => {} },
      viewState: { get: async () => null, set: async () => {} },
      dataChanges: { subscribe: async (listener: () => void) => { changes.add(listener); return () => { changes.delete(listener); }; } },
    },
  } as unknown as AppletCtx;
  ensureAgent(ctx);
  setDocsCtx(ctx);
  const known: Record<string, unknown> = {
    readFile: async ({ path }: { path: string }) => {
      await reading();
      if (!files.has(path)) throw new Error("not_found");
      return { content: files.get(path)! };
    },
    writeFile: async ({ path, content }: { path: string; content: string }) => {
      files.set(path, content);
      writes.push({ path, content });
    },
    listEntries: async () => [...files.keys()].map((id) => ({ id, name: id.slice(6), type: "file", size: files.get(id)!.length, modifiedAt: files.get(id)! })),
  };
  const adapter = new Proxy(known, { get: (target, key: string) => target[key] ?? (async () => []) });
  const store = createStore();
  store.set(openFilePathAtom, NOTE);
  store.set(selectedFileAtom, [NOTE]);
  const state = { useAtomValue, useSetAtom, flush: async () => {}, getPersistenceStatus: () => ({ pending: false, writing: false, errorCode: null }) };
  const atoms = { get: () => undefined, set: async () => {}, subscribe: async () => () => {} };
  await act(async () => root.render(
    <Provider store={store}><BridgedAtomProvider appletId="@rightplace/docs" runtime={atoms as never}><ConfirmProvider><ToastProvider>
      <DocsEditorPanel ctx={ctx} state={state as never} adapter={adapter as never} folderPath={FOLDER} resourceId="r1" />
    </ToastProvider></ConfirmProvider></BridgedAtomProvider></Provider>,
  ));
  const view = () => EditorView.findFromDOM(container.querySelector<HTMLElement>(".cm-editor")!)!;
  const tell = (name: string, payload: unknown) => listeners.get(name)?.forEach((listener) => listener({ payload }));
  return { files, writes, view, changes, tell, body: () => view().state.doc.toString() };
}

it("shows what the other one types, and leaves the file to one of the two", async () => {
  const channel = new Channel();
  const docs = await page(channel, "first\n");
  await vi.waitFor(async () => { await settle(30); expect(docs.body()).toBe("first\n"); }, { timeout: 5_000 });
  const anna = new Computer(channel, "anna", "first\n");
  await settle(600);
  anna.type(0, "Anna ");
  await settle(500);
  expect(docs.body()).toBe("Anna first\n");
  await act(async () => { docs.view().dispatch({ changes: { from: docs.body().length - 1, insert: " me" }, userEvent: "input.type" }); });
  await settle(500);
  expect(anna.body).toBe("Anna first me\n");
  await settle(2_500);
  expect([docs.writes.length > 0, anna.writes.length > 0].filter(Boolean)).toHaveLength(1);
  // An agent on this computer changes the file.
  docs.files.set(NOTE, `${docs.files.get(NOTE)}agent\n`);
  await act(async () => docs.changes.forEach((changed) => changed()));
  await settle(1_500);
  expect(docs.body()).toBe("Anna first me\nagent\n");
  expect(anna.body).toBe(docs.body());
  expect(container.textContent).not.toContain("changed elsewhere");
  await act(async () => { anna.hide(); });
}, 20_000);

it("alone, it saves after a second as before", async () => {
  const docs = await page(new Channel(), "first\n");
  await vi.waitFor(async () => { await settle(30); expect(docs.body()).toBe("first\n"); }, { timeout: 5_000 });
  await act(async () => { docs.view().dispatch({ changes: { from: 0, insert: "x" }, userEvent: "input.type" }); });
  await settle(1_600);
  expect(docs.writes).toEqual([{ path: NOTE, content: "xfirst\n" }]);
}, 20_000);

it("somebody comes while an edit is not saved yet, and goes again", async () => {
  const channel = new Channel();
  const docs = await page(channel, "---\ntitle: T\n---\nfirst\n");
  await vi.waitFor(async () => { await settle(30); expect(docs.body()).toBe("first\n"); }, { timeout: 5_000 });
  const type = (text: string) => act(async () => { docs.view().dispatch({ changes: { from: 0, insert: text }, userEvent: "input.type" }); });
  await type("early ");
  const anna = new Computer(channel, "anna", "---\ntitle: T\n---\nfirst\n");
  await settle(1_500);
  expect([docs.body(), anna.body]).toEqual(["early first\n", "early first\n"]);
  await act(async () => { anna.hide(); });
  await settle(500);
  await type("late ");
  await settle(3_000);
  // Anna may have been the one that saved: her file has not come to this disk in this test, so a
  // new saver holds back. What is typed is never lost: it is written when the page is left.
  await act(async () => root.unmount());
  root = createRoot(container);
  await settle(300);
  expect(docs.files.get(NOTE)).toBe("---\ntitle: T\n---\nlate early first\n");
}, 25_000);

it("a note that is left gives nothing more to the other one, and takes nothing", async () => {
  const channel = new Channel();
  const docs = await page(channel, "first\n");
  await vi.waitFor(async () => { await settle(30); expect(docs.body()).toBe("first\n"); }, { timeout: 5_000 });
  const anna = new Computer(channel, "anna", "first\n");
  await settle(600);
  await act(async () => { docs.view().dispatch({ changes: { from: 0, insert: "mine " }, userEvent: "input.type" }); });
  const row = [...container.querySelectorAll<HTMLElement>("[data-rp-id]")].find((one) => one.dataset.rpId === "/docs/other.md")!;
  await act(async () => { row.click(); });
  await vi.waitFor(async () => { await settle(30); expect(docs.body()).toBe("other\n"); }, { timeout: 5_000 });
  anna.type(0, "anna ");
  await settle(1_500);
  expect(docs.body()).toBe("other\n");
  expect(docs.files.get("/docs/other.md")).toBe("other\n");
  // What was typed in the last moment before leaving is in the file, which sync brings to Anna; it may be on her
  // screen already. Both wrote at the start in the same moment: either may stand first.
  expect(docs.files.get(NOTE)).toContain("mine ");
  expect(["anna mine first\n", "mine anna first\n", "anna first\n"]).toContain(anna.body);
  await act(async () => { anna.hide(); });
}, 25_000);

it("a note that is read twice while it opens is no edit of anybody", async () => {
  // The panel reads it, and so does the note's live stream when it is there first.
  const waits = [120, 320];
  const reads: number[] = [];
  const docs = await page(new Channel(), "first\n", () => new Promise((resolve) => {
    reads.push(Date.now());
    setTimeout(resolve, waits[reads.length - 1] ?? 0);
  }));
  await vi.waitFor(async () => { await settle(30); expect(docs.body()).toBe("first\n"); }, { timeout: 5_000 });
  await settle(600);
  expect(reads.length).toBeGreaterThan(1);
  expect(container.textContent).not.toContain("Your edits are still here");
  // Somebody else's change still comes.
  docs.files.set(NOTE, "first\nsecond\n");
  await act(async () => docs.changes.forEach((changed) => changed()));
  await settle(800);
  expect(docs.body()).toBe("first\nsecond\n");
}, 20_000);

/** The native Mirror wrote the note: what came through sync. */
const synced = (docs: Awaited<ReturnType<typeof page>>, text: string) => {
  docs.files.set(NOTE, text);
  return act(async () => docs.tell("resource-updated", { resourceId: "r1", projectId: "p1", changeType: "content", origin: "remote", paths: ["note.md"] }));
};
const plan = (day: string) => `The plan for the week\n\nWe meet on ${day} in the small room.\n`;

for (const access of ["read", "write"] as const) {
  it(`a file that changed past an open note of somebody else is shown when they have left (${access})`, async () => {
    const channel = new Channel();
    const docs = await page(channel, plan("Monday"), undefined, access);
    await vi.waitFor(async () => { await settle(30); expect(docs.body()).toBe(plan("Monday")); }, { timeout: 5_000 });
    const anna = new Computer(channel, "anna", plan("Monday"));
    await settle(600);
    // A program on Anna's computer wrote the file. Her page has not noticed, and sync brings it here.
    await synced(docs, plan("Tuesday"));
    await settle(1_000);
    await act(async () => { anna.hide(); });
    await settle(4_000);
    expect(container.textContent).not.toContain("Your edits are still here");
    expect(docs.body()).toBe(plan("Tuesday"));
    await synced(docs, plan("Friday"));
    // The one who left may still bring this very change: that is waited for (NOBODY_MS).
    await settle(9_500);
    expect(docs.body()).toBe(plan("Friday"));
    expect(container.textContent).not.toContain("Your edits are still here");
    expect(docs.writes).toEqual([]);
  }, 40_000);
}

it("a program outside RightPlace writes the open note: it is shown within one look at the folder", async () => {
  const docs = await page(new Channel(), plan("Monday"));
  await vi.waitFor(async () => { await settle(30); expect(docs.body()).toBe(plan("Monday")); }, { timeout: 5_000 });
  await settle(200);
  docs.files.set(NOTE, plan("Tuesday"));
  await settle(5_800);
  expect(docs.body()).toBe(plan("Tuesday"));
}, 25_000);

const newest = `${plan("Monday")}\nA line from outside.\n`;
/** The page showed Monday's plan, was closed, and the file changed. Now it opens where Anna still has the plan of before. */
async function backToANewerFile(annaWrites: boolean) {
  const first = await page(new Channel(), plan("Monday"));
  await vi.waitFor(async () => { await settle(30); expect(first.body()).toBe(plan("Monday")); }, { timeout: 5_000 });
  await settle(300);
  await act(async () => root.unmount());
  root = createRoot(container);
  first.files.set(NOTE, newest);
  const channel = new Channel();
  const anna = new Computer(channel, "anna", plan("Monday"), annaWrites);
  await settle(200);
  const docs = await page(channel, "", undefined, "write", first.files);
  await settle(1_500);
  return { anna, docs };
}

it("a newer file is not written over with what a Viewer still shows", async () => {
  const { anna, docs } = await backToANewerFile(false);
  await settle(8_000);
  expect(docs.files.get(NOTE)).toBe(newest);
  expect([docs.body(), anna.body]).toEqual([newest, newest]);
  await act(async () => { anna.hide(); });
}, 40_000);

it("a newer file is not written over with what an Editor still shows, also when they have left", async () => {
  const { anna, docs } = await backToANewerFile(true);
  anna.type(0, "Anna: ");
  await settle(3_000);
  expect(docs.files.get(NOTE)).toBe(newest);
  await act(async () => { anna.hide(); });
  await settle(3_000);
  expect(docs.body()).toBe(`Anna: ${newest}`);
  expect(docs.files.get(NOTE)).toBe(`Anna: ${newest}`);
}, 40_000);

it("the newer file reaches an Editor who still shows the older one, and both go on with it", async () => {
  const { anna, docs } = await backToANewerFile(true);
  anna.disk = newest;
  anna.changedOnDisk(false);
  await settle(5_000);
  expect([docs.body(), anna.body, docs.files.get(NOTE)]).toEqual([newest, newest, newest]);
  await act(async () => { docs.view().dispatch({ changes: { from: 0, insert: "Mine: " }, userEvent: "input.type" }); });
  await settle(3_000);
  expect([docs.body(), anna.body]).toEqual([`Mine: ${newest}`, `Mine: ${newest}`]);
  await act(async () => { anna.hide(); });
}, 40_000);

it("an older file does not take back what the others have newer", async () => {
  // This computer is behind: sync brings the newer file a moment later.
  const channel = new Channel();
  const anna = new Computer(channel, "anna", newest);
  await settle(200);
  const docs = await page(channel, plan("Monday"));
  await settle(2_000);
  expect(docs.body()).toBe(newest);
  await synced(docs, newest);
  await settle(5_000);
  await act(async () => { anna.hide(); });
  await settle(2_000);
  expect([docs.body(), docs.files.get(NOTE)]).toEqual([newest, newest]);
}, 40_000);
