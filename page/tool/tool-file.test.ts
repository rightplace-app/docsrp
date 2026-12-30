import { describe, expect, it } from "vitest";
import { picturePath, picturesOf, toolFileOf } from "./tool-file.js";

const file = { resourceId: "f1", folder: "/work", path: "/work/notes/plan.md", name: "plan.md" };

describe("a file handed to Docs as a tool", () => {
  it("takes the kinds it edits, named by the path", () => {
    const seed = { file: { appletId: "@rightplace/local-folder", ...file, name: "other.md" } };
    expect(toolFileOf(seed)).toEqual(file);
    expect(toolFileOf({ file: { ...seed.file, path: "/work/run.sh" } })).toBeNull();
    expect(toolFileOf({ file: { ...seed.file, appletId: "@acme/files" } })).toBeNull();
    expect(toolFileOf(null)).toBeNull();
  });

  it("finds its pictures inside the folder only", () => {
    expect(picturesOf('![a](img/a%20b.png "t") <img alt="" src="../c.jpg"> [l](x.png)')).toEqual(["img/a%20b.png", "../c.jpg"]);
    expect(picturePath(file, "img/a%20b.png")).toBe("/work/notes/img/a b.png");
    expect(picturePath(file, "../c.jpg")).toBe("/work/c.jpg");
    expect(picturePath(file, "/c.jpg")).toBe("/work/c.jpg");
    expect(picturePath(file, "../../secret.png")).toBeNull();
    expect(picturePath(file, "https://example.com/a.png")).toBeNull();
    expect(picturePath(file, "notes.txt")).toBeNull();
  });
});
