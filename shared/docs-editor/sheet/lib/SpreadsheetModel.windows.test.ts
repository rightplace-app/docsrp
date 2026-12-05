import { describe, expect, it, vi } from "vitest";

vi.mock("@rightplace/applet-host-compat/host-invoke", () => ({ isAppletBrowserMode: () => false }));

import { MAX_WINDOWS, SpreadsheetModel, WINDOW_ROWS } from "./SpreadsheetModel";
import type { GridData, GridRow, SpreadsheetDataSource } from "../adapter/index";

const ROWS = 1_000_000;
const row = (i: number): GridRow => ({ rowIndex: i, cells: { A: { raw: `r${i}`, display: `r${i}` } } });
const windowOf = (from: number) => Array.from({ length: WINDOW_ROWS }, (_, k) => row(from + k));

function source() {
  const requests: number[] = [];
  const grid = (): GridData => ({ rows: windowOf(0), colWidths: [], colCount: 1, rowCount: ROWS, cellStyles: {} });
  const ds = {
    type: "csv",
    capabilities: { formulas: true, cellStyles: false, undo: false, redo: false, views: false, multiSheet: false },
    getConfig: async () => ({ mode: "free-form", format: "csv", autoSave: true }),
    init: async () => ({ meta: { title: "t", schemaVersion: 1, createdAt: 0, updatedAt: 0 }, sheets: [], firstSheetId: "csv", grid: grid(), views: [] }),
    getGrid: async () => grid(),
    getRows: async (_sheet: string, from: number) => {
      requests.push(from);
      return { from, rows: windowOf(from), rowCount: ROWS, colCount: 1 };
    },
  } as unknown as SpreadsheetDataSource;
  return { ds, requests };
}

const events = { listen: async () => () => undefined };
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("SpreadsheetModel windows (Docs CSV sheets)", () => {
  it("loads the viewport's windows once and keeps the full row count", async () => {
    const { ds, requests } = source();
    const model = await SpreadsheetModel.load({ ds, resourceId: "r", events });
    expect(model.getGrid("csv")?.rowCount).toBe(ROWS);
    model.ensureRows("csv", 500_000, 500_100);
    model.ensureRows("csv", 500_000, 500_100);
    await flush();
    expect(requests).toEqual([500_000]);
    const rows = model.getGrid("csv")!.rows;
    expect(rows.find((r) => r.rowIndex === 500_050)?.cells.A.raw).toBe("r500050");
    expect(rows.find((r) => r.rowIndex === 10)?.cells.A.raw).toBe("r10");
  });

  it("drops the farthest windows beyond the cap", async () => {
    const { ds } = source();
    const model = await SpreadsheetModel.load({ ds, resourceId: "r", events });
    for (let w = 1; w <= MAX_WINDOWS + 10; w++) model.ensureRows("csv", w * WINDOW_ROWS, w * WINDOW_ROWS);
    await flush();
    model.ensureRows("csv", (MAX_WINDOWS + 10) * WINDOW_ROWS, (MAX_WINDOWS + 10) * WINDOW_ROWS);
    const loaded = new Set(model.getGrid("csv")!.rows.map((r) => Math.floor(r.rowIndex / WINDOW_ROWS)));
    expect(loaded.size).toBeLessThanOrEqual(MAX_WINDOWS);
    expect(loaded.has(MAX_WINDOWS + 10)).toBe(true);
    expect(loaded.has(0)).toBe(false);
  });

  it("keeps and re-reads other windows when the first window arrives again", async () => {
    const { ds, requests } = source();
    const model = await SpreadsheetModel.load({ ds, resourceId: "r", events });
    model.ensureRows("csv", 4_000, 4_000);
    await flush();
    model.setGrid("csv", await ds.getGrid("csv"));
    await flush();
    expect(requests).toEqual([4_000, 4_000]);
    expect(model.getGrid("csv")!.rows.some((r) => r.rowIndex === 4_000)).toBe(true);
  });
});
