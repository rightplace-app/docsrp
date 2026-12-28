// @vitest-environment jsdom
// The sheet and the canvas as Docs mounts them, with somebody else in the same file: this
// computer's selection goes out on the file's stream, and nothing of the other one is saved.

import { webcrypto } from "node:crypto";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ConfirmProvider, ToastProvider } from "@rightplace/ui";
import type { AppletCtx, EphemeralSnapshot } from "@rightplace/applet-sdk/v2";

const surface = vi.hoisted(() => ({ props: {} as Record<string, unknown>, collaborators: [] as Map<string, { username: string }>[] }));
vi.mock("../canvas/engine/CanvasSurface", () => ({
  CanvasSurface: (props: Record<string, unknown> & { excalidrawAPI: (api: unknown) => void }) => {
    surface.props = props;
    props.excalidrawAPI({
      addFiles() {}, getFiles: () => ({}), getSceneElements: () => [], scrollToContent() {}, history: { clear() {} },
      onScrollChange: () => () => {}, getAppState: () => ({ zoom: { value: 1 }, scrollX: 0, scrollY: 0, offsetLeft: 0, offsetTop: 0, viewBackgroundColor: "white" }),
      updateScene: ({ collaborators }: { collaborators?: Map<string, { username: string }> }) => { if (collaborators) surface.collaborators.push(collaborators); },
    });
    return null;
  },
}));
vi.mock("@excalidraw/excalidraw", () => ({ THEME: { LIGHT: "light", DARK: "dark" }, MainMenu: Object.assign(() => null, { Item: () => null, Separator: () => null, DefaultItems: {} }) }));
vi.mock("@rightplace/stock-images-picker", () => ({
  StockImageDetailModal: () => null, StockImagesPicker: () => null, StockImagesAlphaBadge: () => null, STOCK_IMAGES_PICKER_MODAL: {}, useDesignBundleAccess: () => false,
}));

import { setDocsCtx } from "../../host";
import { createDocsDataSource } from "../adapter/index";
import DocsCanvasHost from "../canvas/DocsCanvasHost";
import DocsSheetHost from "../sheet/DocsSheetHost";
import { streamName } from "./live-value";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("crypto", webcrypto);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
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

function together(state: unknown, answers: Record<string, unknown> = {}) {
  const sent: Record<string, unknown>[] = [];
  const close = vi.fn(async () => undefined);
  const snapshot = { status: "ready", failure: null, peers: [{ peerId: "p", deviceId: "d", surfaceId: "s", state }] } as EphemeralSnapshot;
  const open = vi.fn(async (_stream: string) => ({
    set: async (value: Record<string, unknown>) => { sent.push(value); },
    subscribe: (listener: (next: EphemeralSnapshot) => void) => { listener(snapshot); return () => undefined; },
    snapshot: () => snapshot,
    close,
  }));
  const people = [{ accountId: "me", name: "Ryan", me: true, picture: null, role: "owner" }, { accountId: "anna", name: "Anna", me: false, picture: null, role: "editor" }];
  const ctx = {
    resourceId: "r1", resourceFolderPath: "/d", resource: { access: "write", shared: false },
    methods: { "@rightplace/docs.runSheetCommand": async ({ command }: { command: string }) => ({ result: answers[command] ?? null, csvChanged: false }) },
    sdk: {
      ephemeral: { open },
      people: { list: async () => people, onChanged: async () => () => undefined },
      events: { listen: async () => () => {} },
      appletState: { get: async () => null, set: async () => {} },
      viewState: { get: async () => null, set: async () => {} },
    },
  } as unknown as AppletCtx;
  setDocsCtx(ctx);
  return { ctx, open, close, sent };
}

it("a sheet opens the file's stream and tells the selected cell", async () => {
  const grid = { rowCount: 2, colCount: 1, rows: [0, 1].map((rowIndex) => ({ rowIndex, cells: { A: { raw: `v${rowIndex}`, display: `v${rowIndex}` } } })), colWidths: {}, cellStyles: {} };
  const { ctx, open, close, sent } = together({ v: 1, who: "anna", n: 1, sheet: { cell: { r: "1", c: "A" }, range: null, edit: null } }, {
    cmd_sheet_init: { sheets: [{ id: "s1", name: "Live" }], firstSheetId: "s1", grid, views: [], columns: [], formatting: false },
    cmd_sheet_get_grid: grid, cmd_sheet_get_views: [], cmd_sheet_get_columns: [], docs_csv_status: {},
  });
  await act(async () => root.render(
    <ConfirmProvider><ToastProvider>
      <DocsSheetHost ctx={ctx} adapter={createDocsDataSource(ctx)} filePath="/d/sub/Live.csv" folderPath="/d" onSaved={() => {}} />
    </ToastProvider></ConfirmProvider>,
  ));
  await vi.waitFor(async () => {
    await settle(50);
    expect(sent.some((value) => value.who === "me" && "sheet" in value)).toBe(true);
  }, { timeout: 8_000 });
  expect(open).toHaveBeenCalledWith(await streamName("sub/Live.csv"));
  await act(async () => root.unmount());
  root = createRoot(container);
  expect(close).toHaveBeenCalled();
}, 15_000);

it("a canvas shows the other pointer by name, tells its own, and saves nothing for it", async () => {
  const scene = JSON.stringify({ version: 2, pages: [{ id: "a", name: "First", order: 0, elements: [], appState: {} }], fileMetas: [] });
  const { ctx, sent } = together({ v: 1, who: "anna", n: 1, canvas: { page: "a", x: 5, y: 6, ids: [] } });
  const adapter = {
    readFile: async () => ({ content: scene }), readFileBase64: async () => "", listEntries: async () => [{ name: "canvas.json", type: "file" }],
    writeFile: vi.fn(async () => {}), writeBinary: vi.fn(async () => {}),
  };
  await act(async () => root.render(
    <DocsCanvasHost ctx={ctx} adapter={adapter as never} filePath="/d/Map.rpcanvas" folderPath="/d" onSaved={() => {}} onImportImages={async () => []} onOpenMediaLibrary={() => {}} />,
  ));
  await vi.waitFor(async () => {
    await settle(20);
    expect([...(surface.collaborators.at(-1)?.values() ?? [])].map(({ username }) => username)).toEqual(["Anna"]);
  }, { timeout: 5_000 });
  await act(async () => {
    (surface.props.onPointerUpdate as (payload: unknown) => void)({ pointer: { x: 1, y: 2 } });
    (surface.props.onChange as (...args: unknown[]) => void)([], { zoom: { value: 1 }, viewBackgroundColor: "white", selectedElementIds: {} }, {});
  });
  await settle(1_700);
  expect(sent.at(-1)).toMatchObject({ who: "me", canvas: { page: "a", x: 1, y: 2 } });
  expect(adapter.writeFile).not.toHaveBeenCalled();
}, 15_000);
