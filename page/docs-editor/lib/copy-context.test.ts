import { describe, expect, it, vi } from "vitest";
import { contextRecipe, copyContext, itemsContext, rowRuns, sheetAddress, sheetContext } from "./copy-context.js";

const place = { resourceId: "R1", projectId: "P1", folderPath: "/p/docs" };

describe("copy rpid", () => {
  it("names a file by its path in the Docs folder", () => {
    const made = itemsContext(place, [{ path: "/p/docs/notes/Plan.md", type: "file" }]);
    expect(made).toMatchObject({ kind: "docs.file", title: "Plan.md", reuse: true });
    expect(made.refs).toEqual([
      { type: "docs.file", id: "notes/Plan.md", label: "Plan.md", resourceId: "R1" },
      { type: "resource", id: "R1", projectId: "P1" },
    ]);
    expect(made.text).toContain(`docs.readFile --args '{"path":"/p/docs/notes/Plan.md","basePath":"/p/docs"}'`);
  });

  it("keeps a quote in a name inside the shell argument", () => {
    expect(itemsContext(place, [{ path: "/p/docs/It's.md", type: "file" }]).text).toContain(`/p/docs/It'\\''s.md`);
  });

  it("stays within Core's 50 references for a large selection", () => {
    const items = Array.from({ length: 80 }, (_, i) => ({ path: `/p/docs/${i}.md`, type: "file" as const }));
    const made = itemsContext(place, items);
    expect(made.refs).toHaveLength(50);
    expect([...made.title].length).toBeLessThanOrEqual(100);
    expect(made.text).toContain("the first 49 are listed");
  });

  it("writes cells, rows and columns as a spreadsheet does", () => {
    const cols = { from: 1, to: 3 };
    expect(sheetAddress({ rows: [{ from: 2, to: 4 }], cols })).toBe("B3:D5");
    expect(sheetAddress({ rows: [{ from: 2, to: 2 }], cols: { from: 1, to: 1 } })).toBe("B3");
    expect(sheetAddress({ rows: rowRuns([8, 2, 3, 4]), cols, allCols: true })).toBe("3:5,9:9");
    expect(sheetAddress({ rows: [{ from: 0, to: 99 }], cols, allRows: true })).toBe("B:D");
    expect(sheetContext(place, "/p/docs/Budget.csv", { rows: [{ from: 2, to: 4 }], cols }).refs[0])
      .toEqual({ type: "docs.cells", id: "Budget.csv#B3:D5", label: "Budget.csv B3:D5", resourceId: "R1" });
  });

  it("copies the standard line, and the facts when no rpid can be made", async () => {
    const write = vi.fn(async () => {});
    const input = itemsContext(place, [{ path: "/p/docs/Plan.md", type: "file" }]);
    const sdk = (create: () => Promise<{ rpid: string }>) => ({ clipboard: { write }, contextIds: { create } }) as never;
    expect(await copyContext(sdk(async () => ({ rpid: "rpid:k3f9x2a7" })), input)).toBe("rpid:k3f9x2a7");
    expect(write).toHaveBeenLastCalledWith("“Plan.md” (rpid:k3f9x2a7, read it with `rprp context rpid:k3f9x2a7`)");
    expect(await copyContext(sdk(async () => { throw new Error("no"); }), input)).toBeNull();
    expect(write).toHaveBeenLastCalledWith(expect.stringContaining("Plan.md"));
    expect(JSON.parse(contextRecipe(input))).not.toHaveProperty("reuse");
  });
});
