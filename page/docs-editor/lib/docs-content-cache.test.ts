import { describe, expect, it } from "vitest";
import { DocsContentCache } from "./docs-content-cache";

describe("DocsContentCache.relocatePrefix", () => {
  it("relocates a single file entry and all nested entries under a renamed folder", () => {
    const cache = new DocsContentCache();
    cache.set("/docs/FolderA/note.md", "<p>a</p>", "a");
    cache.set("/docs/FolderA/sub/deep.md", "<p>b</p>", "b");
    cache.set("/docs/FolderAB/other.md", "<p>c</p>", "c");

    cache.relocatePrefix("/docs/FolderA", "/docs/FolderB");

    expect(cache.get("/docs/FolderA/note.md")).toBeNull();
    expect(cache.get("/docs/FolderA/sub/deep.md")).toBeNull();
    expect(cache.get("/docs/FolderB/note.md")?.markdown).toBe("a");
    expect(cache.get("/docs/FolderB/sub/deep.md")?.markdown).toBe("b");
    // Sibling with a shared prefix is untouched.
    expect(cache.get("/docs/FolderAB/other.md")?.markdown).toBe("c");
  });
});
