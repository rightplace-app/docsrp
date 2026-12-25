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

async function page(channel: Channel, text: string) {
  const files = new Map([[NOTE, text], ["/docs/other.md", "other\n"]]);
  const writes: { path: string; content: string }[] = [];
  const listeners = new Map<string, Set<(event: { payload: unknown }) => void>>();
  const changes = new Set<() => void>();
  // Every file has a stream of its own.
  const [note, elsewhere] = [await streamName("note.md"), new Channel()];
  const ctx = {
    resourceId: "r1", projectId: "p1", resourceFolderPath: FOLDER, resource: { access: "write", shared: false }, methods: {}, hooks: {},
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
      if (!files.has(path)) throw new Error("not_found");
      return { content: files.get(path)! };
    },
    writeFile: async ({ path, content }: { path: string; content: string }) => {
      files.set(path, content);
      writes.push({ path, content });
    },
    listEntries: async () => [...files.keys()].map((id) => ({ id, name: id.slice(6), type: "file" })),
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
  return { files, writes, view, changes, body: () => view().state.doc.toString() };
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
  // Both wrote at the start in the same moment: either may stand first.
  expect(["anna mine first\n", "mine anna first\n"]).toContain(anna.body);
  await act(async () => { anna.hide(); });
}, 25_000);
