import { describe, expect, it, vi } from "vitest";
import { cleanColWidths, colWidthsKey, columnWidthTarget, docsFileOf, loadDeviceColWidths, saveDeviceColWidths, withColumnWidth } from "./device-col-widths";

function ctxWith(store: Map<string, unknown>, fail = false) {
  return {
    sdk: {
      viewState: {
        get: vi.fn(async (key: string) => { if (fail) throw new Error("down"); return store.get(key) ?? null; }),
        set: vi.fn(async (key: string, value: unknown) => { if (fail) throw new Error("down"); store.set(key, value); }),
        delete: vi.fn(),
      },
    },
  } as never;
}

describe("device column widths", () => {
  it("keys by the file and recognises a Docs file", () => {
    expect(colWidthsKey("/docs/Budget.csv")).toBe("csv:colWidths:/docs/Budget.csv");
    expect(docsFileOf("docs:/docs/Budget.csv")).toBe("/docs/Budget.csv");
    expect(docsFileOf("res-1")).toBeNull();
  });

  it("keeps only sane widths of whatever was stored", () => {
    expect(cleanColWidths({ 0: 120.4, 3: 80, "x": 50, 4: -1, 5: "wide", 6: 99999, 2: 0 })).toEqual({ 0: 120, 3: 80 });
    expect(cleanColWidths(null)).toEqual({});
    expect(cleanColWidths("nope")).toEqual({});
  });

  it("restores what was saved, per file", async () => {
    const store = new Map<string, unknown>();
    const ctx = ctxWith(store);
    await saveDeviceColWidths(ctx, "/d/a.csv", { 1: 150 });
    await saveDeviceColWidths(ctx, "/d/b.csv", { 0: 60 });
    expect(await loadDeviceColWidths(ctx, "/d/a.csv")).toEqual({ 1: 150 });
    expect(await loadDeviceColWidths(ctx, "/d/b.csv")).toEqual({ 0: 60 });
    expect(await loadDeviceColWidths(ctx, "/d/none.csv")).toEqual({});
  });

  it("a host without viewState or a failing store gives no error", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await expect(saveDeviceColWidths({ sdk: {} } as never, "/d/a.csv", { 1: 9 })).resolves.toBeUndefined();
    expect(await loadDeviceColWidths({ sdk: {} } as never, "/d/a.csv")).toEqual({});
    const failing = ctxWith(new Map(), true);
    await expect(saveDeviceColWidths(failing, "/d/a.csv", { 1: 9 })).resolves.toBeUndefined();
    expect(await loadDeviceColWidths(failing, "/d/a.csv")).toEqual({});
    warn.mockRestore();
  });
});

describe("where a dragged width goes", () => {
  it("formatting off in Docs: this device only; formatting on, or not a Docs file: the layout as before", () => {
    expect(columnWidthTarget("/d/a.csv", false)).toBe("device");
    expect(columnWidthTarget("/d/a.csv", true)).toBe("layout");
    expect(columnWidthTarget(null, false)).toBe("layout");
    expect(columnWidthTarget(null, true)).toBe("layout");
  });

  it("adds or replaces one column and keeps the others", () => {
    expect(withColumnWidth({ 0: 100 }, 2, 140.6)).toEqual({ 0: 100, 2: 141 });
    expect(withColumnWidth({ 0: 100, 2: 90 }, 2, 120)).toEqual({ 0: 100, 2: 120 });
  });

  it("the whole flow: drag with formatting off writes nothing to the engine, and the width is back after a reopen", async () => {
    const store = new Map<string, unknown>();
    const ctx = ctxWith(store);
    const engineCalls = vi.fn();
    let widths = await loadDeviceColWidths(ctx, "/d/a.csv");
    for (const [col, width] of [[1, 150], [1, 170], [3, 80]]) {
      if (columnWidthTarget("/d/a.csv", false) === "device") {
        widths = withColumnWidth(widths, col, width);
        await saveDeviceColWidths(ctx, "/d/a.csv", widths);
      } else engineCalls(col, width);
    }
    expect(engineCalls).not.toHaveBeenCalled();
    // A new session of the sheet (reopen) restores both columns.
    expect(await loadDeviceColWidths(ctx, "/d/a.csv")).toEqual({ 1: 170, 3: 80 });
  });
});
