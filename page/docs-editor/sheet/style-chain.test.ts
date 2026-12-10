// "Style click -> save -> reopen" through the copied adapter chain (Docs design
// section 12): HostMethodAdapter -> sheet-methods -> runSheetCommand. The
// method's storage (sheet.rs, tested in methods-rs) is stood in for by a small
// fake that keeps the layout file the way the method does.

import { describe, expect, it, vi } from "vitest";

vi.mock("@rightplace/applet-host-compat/host-invoke", () => ({ isAppletBrowserMode: () => false }));

import type { AppletCtx } from "@rightplace/applet-sdk/v2";
import type { DocsDataSource } from "../adapter/types";
import { createDataSource } from "./adapter/index";
import { SpreadsheetModel } from "./lib/SpreadsheetModel";
import { createSheetMethods } from "./sheet-methods";

/** One CSV with an optional layout file, as sheet.rs keeps it. */
function fakeDocs(formatting: boolean) {
  const disk: { layout: Record<string, unknown> | null; cells: Record<string, string> } = {
    layout: formatting ? { cellStyles: {}, colWidths: {}, views: [] } : null,
    cells: { "0:0": "a" },
  };
  let pending: Record<string, unknown> | null = null;
  const calls: string[] = [];
  const adapter = {
    runSheetCommand: vi.fn(async ({ command, args }: { command: string; args?: Record<string, unknown> }) => {
      calls.push(command);
      const layout = (pending ?? disk.layout) as { cellStyles: Record<string, unknown>; colWidths: Record<string, number> } | null;
      const grid = () => ({
        rows: [{ rowIndex: 0, cells: { A: { raw: disk.cells["0:0"], display: disk.cells["0:0"] } } }],
        colWidths: [], colCount: 26, rowCount: 100, cellStyles: layout?.cellStyles ?? {},
      });
      switch (command) {
        case "cmd_sheet_init":
          return { result: { meta: { title: "t", schemaVersion: 1, createdAt: 0, updatedAt: 0 }, sheets: [{ id: "csv", name: "t" }], firstSheetId: "csv", grid: grid(), views: [], formatting: !!layout }, csvChanged: false };
        case "cmd_sheet_get_grid":
          return { result: grid(), csvChanged: false };
        case "cmd_sheet_set_cells_style_batch": {
          if (!layout) throw new Error("formatting_off");
          const next = structuredClone(layout);
          for (const edit of (args?.edits ?? []) as { col: number; row: number; style: object }[]) next.cellStyles[`${edit.col}:${edit.row}`] = edit.style;
          pending = next;
          return { result: null, csvChanged: false };
        }
        case "cmd_sheet_set_cell":
          disk.cells[`${args?.col}:${args?.row}`] = String(args?.value);
          return { result: null, csvChanged: false };
        case "cmd_sheet_flush":
          if (pending) { disk.layout = pending; pending = null; return { result: null, csvChanged: true }; }
          return { result: null, csvChanged: false };
        case "docs_csv_turn_on_formatting":
          disk.layout ??= { cellStyles: {}, colWidths: {}, views: [] };
          return { result: null, csvChanged: false };
        default:
          return { result: null, csvChanged: false };
      }
    }),
  } as unknown as DocsDataSource;
  return { adapter, disk, calls };
}

async function open(adapter: DocsDataSource) {
  const methods = createSheetMethods({
    manifestId: "@rightplace/docs",
    adapter, filePath: "/p/docs/t.csv", folderPath: "/p/docs", key: "k" + Math.random(), title: "t", real: {},
    onSaved: () => undefined,
    onFormatting: (on) => Object.assign(ds.capabilities, { cellStyles: on, views: on }),
  });
  const ctx = { resourceId: "r", methods, sdk: { events: { listen: async () => () => undefined } } } as unknown as AppletCtx;
  const ds = createDataSource(ctx, "r", { type: "csv" });
  Object.assign(ds.capabilities, { cellStyles: false, views: false });
  const model = await SpreadsheetModel.load({ ds, resourceId: "r", events: { listen: async () => () => undefined } });
  return { ds, model };
}

describe("Docs CSV formatting through the adapter chain", () => {
  it("a style click reaches the method, the flush saves it, and a reopen shows it", async () => {
    const docs = fakeDocs(true);
    const first = await open(docs.adapter);
    expect(first.model.capabilities.cellStyles).toBe(true);
    await first.ds.setCellsStyleBatch("csv", [{ col: 0, row: 0, style: { bold: true } }]);
    expect(docs.calls).toContain("cmd_sheet_set_cells_style_batch");
    await first.ds.flush();
    expect(docs.disk.layout?.cellStyles).toEqual({ "0:0": { bold: true } });
    const again = await open(docs.adapter);
    expect(again.model.getGrid("csv")?.cellStyles["0:0"]).toEqual({ bold: true });
  });

  it("formatting off: tools off until turned on; cell edits keep the styles", async () => {
    const docs = fakeDocs(false);
    const off = await open(docs.adapter);
    expect(off.model.capabilities.cellStyles).toBe(false);
    await docs.adapter.runSheetCommand({ path: "/p/docs/t.csv", basePath: "/p/docs", command: "docs_csv_turn_on_formatting" });
    const on = await open(docs.adapter);
    expect(on.model.capabilities.cellStyles).toBe(true);
    await on.ds.setCellsStyleBatch("csv", [{ col: 0, row: 0, style: { italic: true } }]);
    await on.ds.setCell("csv", 0, 0, "edited");
    await on.ds.flush();
    expect(docs.disk.cells["0:0"]).toBe("edited");
    expect(docs.disk.layout?.cellStyles).toEqual({ "0:0": { italic: true } });
  });
});
