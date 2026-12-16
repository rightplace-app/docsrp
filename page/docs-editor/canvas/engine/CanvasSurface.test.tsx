// @vitest-environment jsdom
import { expect, it, vi } from "vitest";

vi.mock("@excalidraw/excalidraw", () => ({ Excalidraw: () => null }));

it("points Excalidraw at the fonts the app serves", async () => {
  await import("./CanvasSurface.js");

  expect((window as { EXCALIDRAW_ASSET_PATH?: string }).EXCALIDRAW_ASSET_PATH)
    .toBe(new URL("/excalidraw-assets/", window.location.href).href);
});
