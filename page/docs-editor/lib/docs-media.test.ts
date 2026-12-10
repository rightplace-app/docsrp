import { describe, expect, it, vi } from "vitest";
import type { FileEntry } from "../adapter/types.js";
import { listDocsMediaAssets } from "./docs-media.js";
import { pathBasename } from "./path-utils.js";

const root = "/docs";

function file(id: string, size = 100): FileEntry {
  return { id, name: pathBasename(id), type: "file", size };
}

describe("listDocsMediaAssets", () => {
  it("keeps existing image paths, follows folders outside the host listing depth, and skips package internals", async () => {
    const listEntries = vi.fn(async ({ path }: { path: string }) => path === root ? [
      file("/docs/Legacy image.PNG"),
      file("/docs/note.md"),
      file("/docs-old/outside.png"),
      { id: "/docs/media", name: "media", type: "folder" as const, children: [file("/docs/media/Current image.png")] },
      { id: "/docs/Archive", name: "Archive", type: "folder" as const },
      { id: "/docs/diagram.rpcanvas", name: "diagram.rpcanvas", type: "folder" as const, children: [file("/docs/diagram.rpcanvas/assets/private.png")] },
    ] : [file("/docs/Archive/Nested img.webp", 200)]);

    const assets = await listDocsMediaAssets({ listEntries }, root, new AbortController().signal);

    expect(assets.map(({ relativePath, bytes }) => [relativePath, bytes])).toEqual([
      ["Archive/Nested img.webp", 200],
      ["Legacy image.PNG", 100],
      ["media/Current image.png", 100],
    ]);
    expect(listEntries.mock.calls.map(([{ path }]) => path)).toEqual([root, "/docs/Archive"]);
  });

  it("stops before issuing additional reads if the library is closed while loading", async () => {
    const request = new AbortController();
    const listEntries = vi.fn(async () => {
      request.abort();
      return [{ id: "/docs/Archive", name: "Archive", type: "folder" as const }];
    });

    await expect(listDocsMediaAssets({ listEntries }, root, request.signal)).resolves.toEqual([]);
    expect(listEntries).toHaveBeenCalledOnce();
  });
});
