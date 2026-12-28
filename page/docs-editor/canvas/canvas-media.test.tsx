// @vitest-environment jsdom
import { webcrypto } from "node:crypto";
import { copyFile, mkdtemp, mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, dirname, sep } from "node:path";
import { existsSync } from "node:fs";
import type { AppletCtx } from "@rightplace/applet-sdk/v2";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { DocsDataSource } from "../adapter/types.js";
import type { DocsMediaAsset } from "../lib/docs-media.js";
import DocsCanvasHost from "./DocsCanvasHost.js";
import type CanvasPage from "./CanvasPage.js";

vi.hoisted(() => {
  // jsdom includes Darwin in its default user agent, unlike a macOS WebView.
  Object.defineProperty(navigator, "userAgent", {
    configurable: true, value: process.platform === "win32" ? "Windows NT" : "Macintosh",
  });
});

const surface = vi.hoisted(() => ({
  api: { addFiles: vi.fn(), getFiles: vi.fn(() => ({})), getSceneElements: vi.fn(() => []),
    getAppState: () => ({ zoom: { value: 1 }, scrollX: 0, scrollY: 0, viewBackgroundColor: "white" }),
    updateScene: vi.fn() },
  drop: undefined as ((event: { payload: { type: string; paths: string[] } }) => Promise<void>) | undefined,
}));

vi.mock("./engine/CanvasSurface", () => ({
  CanvasSurface: ({ excalidrawAPI, renderTopRightUI }: {
    excalidrawAPI: (api: typeof surface.api) => void; renderTopRightUI: () => React.ReactNode;
  }) => { excalidrawAPI(surface.api); return renderTopRightUI(); },
}));
vi.mock("@excalidraw/excalidraw", () => ({
  THEME: { LIGHT: "light", DARK: "dark" },
  MainMenu: Object.assign(() => null, { Item: () => null, Separator: () => null,
    DefaultItems: { ClearCanvas: () => null, ChangeCanvasBackground: () => null, ToggleTheme: () => null } }),
}));
vi.mock("../../host.js", () => ({
  getCurrentWebview: () => ({
    onDragDropEvent: async (handler: NonNullable<typeof surface.drop>) => { surface.drop = handler; return () => {}; },
  }),
  listen: async () => () => {},
  callMethod: async () => null,
}));
vi.mock("@rightplace/stock-images-picker", () => ({
  StockImageDetailModal: () => null, StockImagesPicker: () => null, StockImagesAlphaBadge: () => null,
  STOCK_IMAGES_PICKER_MODAL: {}, useDesignBundleAccess: () => false,
}));
vi.mock("./components/CanvasPageDropdown.js", () => ({ default: () => null }));
vi.mock("./lib/use-is-light.js", () => ({ useIsLight: () => true }));

/** As Docs' backend: it reads files of the Docs folder only, never a temp file or a Finder path. */
const readInside = (docs: string) => async ({ path }: { path: string }) => {
  if (!path.startsWith(docs + sep)) throw new Error("not_found: outside the Docs folder");
  return (await readFile(path)).toString("base64");
};

/** As the panel's import: Core copies files from anywhere into `media/`. */
const importInto = (docs: string) => async (paths: string[]) => {
  await mkdir(join(docs, "media"), { recursive: true });
  return Promise.all(paths.map(async (path) => {
    const copied = join(docs, "media", `${crypto.randomUUID()}-${basename(path)}`);
    await copyFile(path, copied);
    return copied;
  }));
};

it("reuses a Docs image, stores a dropped image beside it, and reloads both from their saved paths", async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal("crypto", webcrypto);
  vi.stubGlobal("Image", class {
    naturalWidth = 48;
    naturalHeight = 24;
    onload?: () => void;
    set src(_value: string) { queueMicrotask(() => this.onload?.()); }
  });
  const scratch = await mkdtemp(join(tmpdir(), "docs-canvas-media-"));
  const docs = join(scratch, "docs");
  const media = join(docs, "media");
  const canvas = join(docs, "notes", "Diagram.rpcanvas");
  const scene = join(canvas, "canvas.json");
  const sharedPng = join(media, "Shared image.png");
  const droppedPng = join(scratch, "drop.png");
  const sharedBytes = Buffer.from([137, 80, 78, 71, 1]);
  const droppedBytes = Buffer.from([137, 80, 78, 71, 2]);
  const originalScene = JSON.stringify({ version: 2, pages: [{ id: "page", name: "Page 1", elements: [], appState: {} }], fileMetas: [] });
  await mkdir(media, { recursive: true });
  await mkdir(canvas, { recursive: true });
  await writeFile(sharedPng, sharedBytes);
  await writeFile(droppedPng, droppedBytes);
  await writeFile(scene, originalScene);
  const ctx = {} as AppletCtx;
  const readFileBase64 = vi.fn(readInside(docs));
  const importImages = vi.fn(importInto(docs));
  const writeBinary = vi.fn(async ({ path, data }: { path: string; data: number[] }) => {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, Buffer.from(data));
  });
  const readScene = vi.fn(async ({ path }: { path: string }) => ({ content: await readFile(path, "utf8") }));
  const adapter = {
    readFile: readScene,
    readFileBase64,
    listEntries: async ({ path }: { path: string }) => (await readdir(path)).map((name) => ({ name, type: "file" })),
    writeFile: async ({ path, content }: { path: string; content: string }) => writeFile(path, content),
    writeBinary,
  } as unknown as DocsDataSource;
  const openLibrary = vi.fn<React.ComponentProps<typeof CanvasPage>["onOpenMediaLibrary"]>();
  const onSaved = vi.fn();
  const container = document.createElement("div");
  document.body.append(container);
  const mount = () => <DocsCanvasHost ctx={ctx} adapter={adapter} filePath={canvas} folderPath={docs}
    onSaved={onSaved} onImportImages={importImages} onOpenMediaLibrary={openLibrary} />;
  const asset: DocsMediaAsset = { path: sharedPng, relativePath: "media/Shared image.png", name: "Shared image.png" };
  let root = createRoot(container);
  try {
    await act(async () => root.render(mount()));
    const getLibraryButton = () => container.querySelector<HTMLButtonElement>('button[aria-label="Media library"]');
    await vi.waitFor(async () => {
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
      expect(getLibraryButton()).toBeTruthy();
    });
    surface.api.getSceneElements.mockImplementation(() => surface.api.updateScene.mock.lastCall?.[0]?.elements ?? []);
    surface.api.getFiles.mockImplementation(() => Object.fromEntries(surface.api.addFiles.mock.calls.flatMap(([files]) => files.map((file: { id: string }) => [file.id, file]))));
    await act(async () => { getLibraryButton()!.click(); });
    await act(async () => { expect(await openLibrary.mock.lastCall![0](asset)).toBe(true); });
    expect(writeBinary).not.toHaveBeenCalled();
    importImages.mockRejectedValueOnce(new Error("Write refused"));
    const expectedError = vi.spyOn(console, "error").mockImplementationOnce(() => {});
    await act(async () => { await surface.drop!({ payload: { type: "drop", paths: [droppedPng] } }); });
    expect(expectedError).toHaveBeenCalledWith("[canvas] image drop failed:", expect.any(Error));
    expectedError.mockRestore();
    expect(surface.api.getSceneElements()).toHaveLength(1);
    expect(await readFile(scene, "utf8")).toBe(originalScene);
    await act(async () => { await surface.drop!({ payload: { type: "drop", paths: [droppedPng] } }); });
    await act(async () => root.unmount());
    await vi.waitFor(async () => { expect(await readFile(scene, "utf8")).not.toEqual(originalScene); });
    const saved = JSON.parse(await readFile(scene, "utf8"));
    const [shared, dropped] = saved.fileMetas;
    expect(shared.mediaPath).toBe(asset.relativePath);
    expect(saved.pages[0].elements).toHaveLength(2);
    expect(await readFile(join(docs, dropped.mediaPath))).toEqual(droppedBytes);
    expect(await readdir(canvas)).toEqual(["canvas.json"]);
    expect(await readdir(media)).toHaveLength(2);

    readFileBase64.mockClear();
    root = createRoot(container);
    await act(async () => root.render(mount()));
    await act(async () => {
      await vi.waitFor(() => {
        expect(readFileBase64).toHaveBeenCalledWith({ basePath: docs, path: sharedPng });
        expect(readFileBase64).toHaveBeenCalledWith({ basePath: docs, path: join(docs, dropped.mediaPath) });
      });
      await Promise.all(readFileBase64.mock.results.map(({ value }) => value));
    });
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
    await rm(scratch, { recursive: true, force: true });
  }
});

it("follows a rename of the open canvas without loading it again, and saves pending edits first", async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal("crypto", webcrypto);
  vi.stubGlobal("Image", class {
    naturalWidth = 48;
    naturalHeight = 24;
    onload?: () => void;
    set src(_value: string) { queueMicrotask(() => this.onload?.()); }
  });
  surface.api.updateScene.mockClear();
  surface.api.addFiles.mockClear();
  const scratch = await mkdtemp(join(tmpdir(), "docs-canvas-rename-"));
  const docs = join(scratch, "docs");
  const before = join(docs, "Old name.rpcanvas");
  const after = join(docs, "New name.rpcanvas");
  const droppedPng = join(scratch, "drop.png");
  const originalScene = JSON.stringify({ version: 2, pages: [{ id: "page", name: "Page 1", elements: [], appState: {} }], fileMetas: [] });
  await mkdir(before, { recursive: true });
  await writeFile(join(before, "canvas.json"), originalScene);
  await writeFile(droppedPng, Buffer.from([137, 80, 78, 71, 3]));
  const readScene = vi.fn(async ({ path }: { path: string }) => ({ content: await readFile(path, "utf8") }));
  const writeScene = vi.fn(async ({ path, content }: { path: string; content: string }) => writeFile(path, content));
  const adapter = {
    readFile: readScene,
    readFileBase64: readInside(docs),
    listEntries: async ({ path }: { path: string }) => (await readdir(path)).map((name) => ({ name, type: "file" })),
    writeFile: writeScene,
    writeBinary: async ({ path, data }: { path: string; data: number[] }) => {
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, Buffer.from(data));
    },
  } as unknown as DocsDataSource;
  let flush: (() => Promise<void>) | null = null;
  const registerFlush = (next: (() => Promise<void>) | null) => { flush = next; };
  const container = document.createElement("div");
  document.body.append(container);
  const mount = (filePath: string) => <DocsCanvasHost ctx={{} as AppletCtx} adapter={adapter} filePath={filePath}
    folderPath={docs} onSaved={() => {}} onImportImages={importInto(docs)} onOpenMediaLibrary={() => {}} registerFlush={registerFlush} />;
  const root = createRoot(container);
  try {
    await act(async () => root.render(mount(before)));
    await vi.waitFor(async () => {
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
      expect(surface.api.updateScene).toHaveBeenCalled();
    });
    surface.api.getSceneElements.mockImplementation(() => surface.api.updateScene.mock.lastCall?.[0]?.elements ?? []);
    surface.api.getFiles.mockImplementation(() => Object.fromEntries(surface.api.addFiles.mock.calls.flatMap(([files]) => files.map((file: { id: string }) => [file.id, file]))));
    const scenesRead = readScene.mock.calls.length;

    // An edit waits in the save debounce when the rename starts: the rename writes it first.
    await act(async () => { await surface.drop!({ payload: { type: "drop", paths: [droppedPng] } }); });
    expect(writeScene).not.toHaveBeenCalled();
    await act(async () => { await flush!(); });
    expect(writeScene).toHaveBeenCalledWith(expect.objectContaining({ path: join(before, "canvas.json") }));
    await rename(before, after);
    await act(async () => root.render(mount(after)));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

    // Still the same page: nothing read again, and the next edit goes to the new path only.
    expect(readScene.mock.calls.length).toBe(scenesRead);
    writeScene.mockClear();
    await act(async () => { await surface.drop!({ payload: { type: "drop", paths: [droppedPng] } }); });
    await act(async () => { await flush!(); });
    expect(writeScene).toHaveBeenCalledWith(expect.objectContaining({ path: join(after, "canvas.json") }));
    expect(writeScene.mock.calls.every(([{ path }]) => path.startsWith(after))).toBe(true);
    expect(existsSync(before)).toBe(false);
    expect(JSON.parse(await readFile(join(after, "canvas.json"), "utf8")).pages[0].elements).toHaveLength(2);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
    await rm(scratch, { recursive: true, force: true });
  }
});
