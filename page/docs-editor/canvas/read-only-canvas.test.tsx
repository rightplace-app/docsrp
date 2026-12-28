// @vitest-environment jsdom
// A canvas opened by a Viewer: Excalidraw is in its view mode, pages can be turned, and neither
// that nor a dropped image writes anything. Drawing left from before the role was lowered stays
// in view until the person asks for the saved canvas.

import { webcrypto } from "node:crypto";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AppletCtx } from "@rightplace/applet-sdk/v2";
import type { DocsDataSource } from "../adapter/types.js";

const surface = vi.hoisted(() => ({
  props: {} as Record<string, unknown>,
  scene: [] as unknown[],
  drop: undefined as ((event: { payload: { type: string; paths: string[] } }) => Promise<void>) | undefined,
}));
vi.mock("./engine/CanvasSurface", () => ({
  CanvasSurface: (props: Record<string, unknown> & { excalidrawAPI: (api: unknown) => void; renderTopRightUI: () => React.ReactNode; children: React.ReactNode }) => {
    surface.props = props;
    props.excalidrawAPI({
      addFiles() {}, getFiles: () => ({}), getSceneElements: () => surface.scene, scrollToContent() {}, history: { clear() {} },
      getAppState: () => ({ zoom: { value: 1 }, scrollX: 0, scrollY: 0, viewBackgroundColor: "white" }),
      updateScene: ({ elements }: { elements?: unknown[] }) => { if (elements) surface.scene = elements; },
    });
    return <>{props.renderTopRightUI()}{props.children}</>;
  },
}));
vi.mock("@excalidraw/excalidraw", () => {
  const item = (name: string) => () => <i data-menu={name} />;
  return {
    THEME: { LIGHT: "light", DARK: "dark" },
    MainMenu: Object.assign(({ children }: { children: React.ReactNode }) => <div>{children}</div>, {
      Item: ({ children }: { children: React.ReactNode }) => <i data-menu={String(children)} />, Separator: () => null,
      DefaultItems: { ClearCanvas: item("clear"), ChangeCanvasBackground: item("background"), ToggleTheme: item("theme") },
    }),
  };
});
vi.mock("../../host.js", () => ({
  getCurrentWebview: () => ({ onDragDropEvent: async (handler: NonNullable<typeof surface.drop>) => { surface.drop = handler; return () => {}; } }),
  listen: async () => () => {},
  callMethod: async () => null,
}));
vi.mock("@rightplace/stock-images-picker", () => ({
  StockImageDetailModal: () => null, StockImagesPicker: () => null, StockImagesAlphaBadge: () => null,
  STOCK_IMAGES_PICKER_MODAL: {}, useDesignBundleAccess: () => true,
}));

import { READ_ONLY_NOTICE, setAccessSource } from "../lib/read-only.js";
import DocsCanvasHost from "./DocsCanvasHost.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const page = (id: string, name: string, order: number) => ({ id, name, order, elements: [], appState: {} });
const SCENE = JSON.stringify({ version: 2, pages: [page("a", "First", 0), page("b", "Second", 1)], fileMetas: [] });

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("crypto", webcrypto);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  surface.scene = [];
  for (const level of ["log", "debug", "error"] as const) vi.spyOn(console, level).mockImplementation(() => {});
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  setAccessSource({});
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const settle = (ms: number) => act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });
const q = <T extends Element = HTMLButtonElement>(selector: string) => container.querySelector<T>(selector);
const menu = () => [...container.querySelectorAll("[data-menu]")].map((item) => item.getAttribute("data-menu"));

async function open(access: "read" | "write") {
  const resource = { access, shared: true };
  setAccessSource({ resource });
  const adapter = {
    readFile: vi.fn(async () => ({ content: SCENE })), readFileBase64: vi.fn(async () => ""),
    listEntries: async () => [{ name: "canvas.json", type: "file" }],
    writeFile: vi.fn(async () => {}), writeBinary: vi.fn(async () => {}),
  };
  await act(async () => root.render(
    <DocsCanvasHost ctx={{} as AppletCtx} adapter={adapter as unknown as DocsDataSource} filePath="/d/Map.rpcanvas" folderPath="/d"
      onSaved={() => {}} onImportImages={async () => []} onOpenMediaLibrary={() => {}} />,
  ));
  await vi.waitFor(async () => {
    await settle(20);
    expect(q(".comp-canvas-page-dropdown__trigger")).not.toBeNull();
  });
  await settle(100);
  return { adapter, resource };
}

async function draw(id: string) {
  const element = { id, version: 1, versionNonce: 1, isDeleted: false, type: "rectangle" };
  surface.scene = [element];
  await act(async () => (surface.props.onChange as (...args: unknown[]) => void)([element], { zoom: { value: 1 }, viewBackgroundColor: "white" }, {}));
}

it("a Viewer turns pages and exports; nothing is written", async () => {
  const { adapter } = await open("read");
  expect(surface.props.viewModeEnabled).toBe(true);
  expect(menu()).toEqual(["Export as PNG…", "Export as SVG…", "theme", "Help"]);
  expect(q(".comp-canvas__media-library, .comp-canvas__stock-image-btn")).toBeNull();

  await act(async () => q(".comp-canvas-page-dropdown__trigger")!.click());
  expect(q(".comp-canvas-page-dropdown__add, .comp-canvas-page-row__rename, .comp-canvas-page-row__delete, .comp-canvas-page-row__grip")).toBeNull();
  await act(async () => container.querySelectorAll<HTMLElement>(".comp-canvas-page-row__name")[1].click());
  expect(q(".comp-canvas-page-dropdown__trigger")!.textContent).toBe("Second");
  await act(async () => { await surface.drop!({ payload: { type: "drop", paths: ["/elsewhere/a.png"] } }); });
  await draw("late");
  await settle(1700);
  await act(async () => root.unmount());
  root = createRoot(container);
  expect(adapter.writeFile).not.toHaveBeenCalled();
  expect(adapter.writeBinary).not.toHaveBeenCalled();
}, 20_000);

it("drawing a lowered role kept from being saved is let go only when asked", async () => {
  const { adapter, resource } = await open("write");
  expect(surface.props.viewModeEnabled).toBeUndefined();
  expect(menu()).toEqual(["Export as PNG…", "Export as SVG…", "clear", "background", "theme", "Help"]);
  await draw("mine");
  resource.access = "read";
  await settle(2700);
  expect(adapter.writeFile).not.toHaveBeenCalled();
  const line = q<HTMLElement>(".page-resource-canvas__save-error")!;
  expect(line.getAttribute("role")).toBe("status");
  expect(line.textContent).toBe(`${READ_ONLY_NOTICE}Show saved canvas`);

  const reads = adapter.readFile.mock.calls.length;
  await act(async () => q(".page-resource-canvas__show-saved")!.click());
  await settle(200);
  expect(adapter.readFile.mock.calls.length).toBe(reads + 1);
  expect(surface.scene).toEqual([]);
  expect(q(".page-resource-canvas__save-error")).toBeNull();
}, 20_000);
