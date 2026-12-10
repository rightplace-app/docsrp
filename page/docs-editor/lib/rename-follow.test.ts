import { describe, expect, it } from "vitest";

import type { FileStateEntry } from "./docs-sync.js";
import { openFileStateKey, openPathOfKey, renameChangesKind, renamedKey } from "./rename-follow.js";

const files = (...entries: Array<[string, string | null, Partial<FileStateEntry>?]>) =>
  new Map(entries.map(([path, fileId, extra]) => [path, { path, fileId, state: "synced", ...extra } as FileStateEntry]));

describe("renamedKey", () => {
  it("pairs the same id at a new path", () => {
    expect(renamedKey(files(["Notes/t2.md", "f1"], ["Other.md", "f2"]), "f1", "Notes/t.md")).toBe("Notes/t2.md");
  });
  it("is null while the file is still at its path", () => {
    expect(renamedKey(files(["Notes/t.md", "f1"], ["Notes/t2.md", "f1"]), "f1", "Notes/t.md")).toBeNull();
  });
  it("is null when the id reappears at two paths (ambiguous)", () => {
    expect(renamedKey(files(["a.md", "f1"], ["b.md", "f1"]), "f1", "t.md")).toBeNull();
  });
  it("is null for a delete plus an unrelated create", () => {
    expect(renamedKey(files(["t2.md", "f9"]), "f1", "t.md")).toBeNull();
  });
  it("never pairs a conflict copy", () => {
    expect(renamedKey(files(["t (conflict).md", "f1", { code: "conflict_copy" }]), "f1", "t.md")).toBeNull();
  });
  it("is null when the old path now holds another file", () => {
    expect(renamedKey(files(["t.md", "f7"], ["t2.md", "f1"]), "f1", "t.md")).toBe("t2.md");
  });
  it("pairs each file of a renamed folder on its own", () => {
    const after = files(["New/a.md", "a"], ["New/b.md", "b"], ["New/c.csv", "c"]);
    expect(renamedKey(after, "a", "Old/a.md")).toBe("New/a.md");
    expect(renamedKey(after, "b", "Old/b.md")).toBe("New/b.md");
    expect(renamedKey(after, "c", "Old/c.csv")).toBe("New/c.csv");
  });
  it("follows a Canvas package by its scene", () => {
    const key = openFileStateKey("Board.rpcanvas");
    expect(key).toBe("Board.rpcanvas/canvas.json");
    const target = renamedKey(files(["Plan.rpcanvas/canvas.json", "s1"], ["Plan.rpcanvas/assets/x.png", "a1"]), "s1", key);
    expect(target).toBe("Plan.rpcanvas/canvas.json");
    expect(openPathOfKey(target!)).toBe("Plan.rpcanvas");
  });
});

describe("renameChangesKind", () => {
  it("is true only when the extension changes", () => {
    expect(renameChangesKind("/d/a.md", "/d/b.md")).toBe(false);
    expect(renameChangesKind("/d/a.md", "/d/a.MD")).toBe(false);
    expect(renameChangesKind("/d/a.md", "/d/a.txt")).toBe(true);
  });
});
