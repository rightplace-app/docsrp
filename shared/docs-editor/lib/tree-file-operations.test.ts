import { describe, expect, it, vi } from "vitest";
import { movedDocsPath, moveSelectedDocsEntries, selectedRoots } from "./tree-file-operations.js";

describe("Docs tree file operations", () => {
  it("moves available entries and leaves conflicts and duplicate descendants in place", async () => {
    const rename = vi.fn(async (from: string) => {
      if (from.endsWith("Race.md")) throw new Error("Target already exists");
    });
    const result = await moveSelectedDocsEntries({
      paths: ["/docs/notes/A.md", "/docs/notes/Café.md", "/docs/notes/Race.md", "/docs/Archive/Child.md", "/docs/Archive"],
      base: "/docs",
      destination: "/docs/Target",
      existingNames: ["CAFE\u0301.md"],
      canMove: () => true,
      rename,
    });
    expect(result).toEqual({
      moved: [{ from: "/docs/notes/A.md", to: "/docs/Target/A.md" }, { from: "/docs/Archive", to: "/docs/Target/Archive" }],
      skipped: 2,
      failed: 0,
    });
    expect(rename).toHaveBeenCalledTimes(3);
    expect(movedDocsPath("/docs/Archive/Child.md", result.moved)).toBe("/docs/Target/Archive/Child.md");
  });

  it("moves back to the root and skips the current folder, outside paths, and a dirty file", async () => {
    const rename = vi.fn(async () => {});
    const result = await moveSelectedDocsEntries({
      paths: ["/docs/Target/A.md", "/docs/Target/Dirty.md", "/docs/Keep.md", "/docs-elsewhere/External.md"],
      base: "/docs",
      destination: "/docs",
      existingNames: ["Keep.md"],
      canMove: (path) => !path.endsWith("Dirty.md"),
      rename,
    });
    expect(result).toEqual({
      moved: [{ from: "/docs/Target/A.md", to: "/docs/A.md" }], skipped: 3, failed: 0,
    });
    expect(rename).toHaveBeenCalledTimes(1);
  });

  it("does not move a folder into its own descendants or report a failed rename as moved", async () => {
    const rename = vi.fn(async () => { throw new Error("Permission denied"); });
    const result = await moveSelectedDocsEntries({
      paths: ["/docs/Folder", "/docs/Note.md"],
      base: "/docs",
      destination: "/docs/Folder/Child",
      existingNames: [],
      canMove: () => true,
      rename,
    });
    expect(result).toEqual({ moved: [], skipped: 1, failed: 1 });
    expect(rename).toHaveBeenCalledOnce();
    expect(selectedRoots(["/docs/Folder/a", "/docs/Folder", "/docs/FolderExtra"])).toEqual(["/docs/Folder", "/docs/FolderExtra"]);
  });
});
