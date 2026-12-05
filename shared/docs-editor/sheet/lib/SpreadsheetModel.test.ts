// SpreadsheetModel — unit tests against a mock data source.
// React-free; we hand-build a SpreadsheetDataSource that records calls.

import { describe, expect, it, vi } from "vitest";
import { SpreadsheetModel, type ModelEvents } from "./SpreadsheetModel.js";
import type {
  GridData,
  Sheet,
  SheetView,
  SpreadsheetDataSource,
  SpreadsheetMeta,
} from "../adapter/index.js";

function makeSheet(id: string, name: string): Sheet {
  return {
    id,
    name,
    sortOrder: 0,
    colCount: 1,
    rowCount: 1,
    createdAt: 0,
    updatedAt: 0,
  };
}

function makeGrid(marker: string): GridData {
  return {
    rows: [
      { rowIndex: 0, cells: { A: { raw: marker, display: marker } } },
    ],
    colWidths: [null],
    colCount: 1,
    rowCount: 1,
    cellStyles: {},
  };
}

function makeViews(sheetId: string): SheetView[] {
  return [
    {
      id: `${sheetId}-v1`,
      sheetId,
      name: "default",
      configJson: "{}",
      sortOrder: 0,
      createdAt: 0,
      updatedAt: 0,
    },
  ];
}

const META: SpreadsheetMeta = {
  title: "test",
  schemaVersion: 1,
  createdAt: 0,
  updatedAt: 0,
};

interface MockDsOpts {
  sheets?: Sheet[];
  firstSheetId?: string | null;
  gridFor?: (sheetId: string) => GridData;
  viewsFor?: (sheetId: string) => SheetView[];
}

function makeMockDataSource(opts: MockDsOpts = {}): SpreadsheetDataSource & {
  calls: { init: number; getGrid: string[]; getViews: string[]; flush: number };
} {
  const calls = { init: 0, getGrid: [] as string[], getViews: [] as string[], flush: 0 };
  const sheets = opts.sheets ?? [makeSheet("s1", "Sheet 1"), makeSheet("s2", "Sheet 2")];
  const firstSheetId = opts.firstSheetId ?? "s1";
  const ds = {
    type: "spreadsheet" as const,
    capabilities: {
      formulas: true,
      cellStyles: true,
      undo: true,
      redo: true,
      views: true,
      multiSheet: true,
    },
    init: vi.fn(async () => {
      calls.init++;
      return {
        meta: META,
        sheets,
        firstSheetId,
        grid: firstSheetId ? (opts.gridFor?.(firstSheetId) ?? makeGrid(firstSheetId)) : null,
        views: firstSheetId ? (opts.viewsFor?.(firstSheetId) ?? makeViews(firstSheetId)) : [],
      };
    }),
    open: vi.fn(async () => META),
    getSheets: vi.fn(async () => sheets),
    createSheet: vi.fn(async (name: string) => makeSheet(`new-${name}`, name)),
    renameSheet: vi.fn(async () => {}),
    deleteSheet: vi.fn(async () => {}),
    getGrid: vi.fn(async (sheetId: string) => {
      calls.getGrid.push(sheetId);
      return opts.gridFor?.(sheetId) ?? makeGrid(sheetId);
    }),
    setCell: vi.fn(async () => {}),
    setCellsBatch: vi.fn(async () => {}),
    clearCells: vi.fn(async () => {}),
    resizeGrid: vi.fn(async () => {}),
    setColWidth: vi.fn(async () => {}),
    insertRows: vi.fn(async () => {}),
    deleteRows: vi.fn(async () => {}),
    insertCols: vi.fn(async () => {}),
    deleteCols: vi.fn(async () => {}),
    setCellsStyleBatch: vi.fn(async () => {}),
    undo: vi.fn(async () => true),
    redo: vi.fn(async () => true),
    getViews: vi.fn(async (sheetId: string) => {
      calls.getViews.push(sheetId);
      return opts.viewsFor?.(sheetId) ?? makeViews(sheetId);
    }),
    saveView: vi.fn(async () => makeViews("x")[0]),
    deleteView: vi.fn(async () => {}),
    importCsv: vi.fn(async () => ({ rowsImported: 0, colsCreated: 0 })),
    exportCsv: vi.fn(async () => null),
    importCsvText: vi.fn(async () => ({ rowsImported: 0, colsCreated: 0 })),
    exportCsvText: vi.fn(async () => ""),
    importFile: vi.fn(async () => makeSheet("imp", "imp")),
    exportSheet: vi.fn(async () => null),
    getConfig: vi.fn(async () => ({ mode: "free-form" as const, format: "spreadsheet", autoSave: true })),
    getColumns: vi.fn(async () => []),
    addColumn: vi.fn(async () => {
      throw new Error("not implemented in mock");
    }),
    updateColumn: vi.fn(async () => {
      throw new Error("not implemented in mock");
    }),
    deleteColumn: vi.fn(async () => {}),
    reorderColumns: vi.fn(async () => {}),
    flush: vi.fn(async () => { calls.flush++; }),
    watchStart: vi.fn(async () => null),
    watchStop: vi.fn(async () => {}),
  } satisfies SpreadsheetDataSource;
  return Object.assign(ds, { calls });
}

interface MockEvents extends ModelEvents {
  fire: (name: string, payload: unknown) => Promise<void>;
  listenMock: ReturnType<typeof vi.fn>;
}

function makeMockEvents(): MockEvents {
  const handlers = new Map<string, Set<(p: unknown) => void>>();
  const listen = vi.fn(async (name: string, cb: (p: unknown) => void) => {
    let set = handlers.get(name);
    if (!set) {
      set = new Set();
      handlers.set(name, set);
    }
    set.add(cb);
    return () => {
      set!.delete(cb);
    };
  });
  const fire = async (name: string, payload: unknown) => {
    const set = handlers.get(name);
    if (!set) return;
    for (const cb of [...set]) cb(payload);
  };
  return { listen, fire, listenMock: listen };
}

describe("SpreadsheetModel.load", () => {
  it("seeds sheets, firstSheetId, and the first sheet's grid + views", async () => {
    const ds = makeMockDataSource();
    const events = makeMockEvents();
    const model = await SpreadsheetModel.load({ ds, resourceId: "r1", events });

    expect(model.sheets.map((s) => s.id)).toEqual(["s1", "s2"]);
    expect(model.firstSheetId).toBe("s1");
    expect(model.getGrid("s1")).toBeDefined();
    expect(model.getViews("s1")).toHaveLength(1);
    expect(ds.calls.init).toBe(1);
    expect(events.listenMock).toHaveBeenCalledWith("spreadsheet.changed", expect.any(Function));
  });

  it("does NOT preload other sheets — getGrid is undefined for them", async () => {
    const ds = makeMockDataSource();
    const events = makeMockEvents();
    const model = await SpreadsheetModel.load({ ds, resourceId: "r1", events });
    expect(model.getGrid("s2")).toBeUndefined();
  });
});

describe("SpreadsheetModel.loadGrid / loadViews", () => {
  it("populates the cache and emits", async () => {
    const ds = makeMockDataSource();
    const events = makeMockEvents();
    const model = await SpreadsheetModel.load({ ds, resourceId: "r1", events });
    const cb = vi.fn();
    model.subscribe(cb);

    const g = await model.loadGrid("s2");
    expect(model.getGrid("s2")).toBe(g);
    expect(cb).toHaveBeenCalled();
    expect(ds.calls.getGrid).toEqual(["s2"]);
  });

  it("dedups concurrent loadGrid calls for the same sheet", async () => {
    const ds = makeMockDataSource();
    const events = makeMockEvents();
    const model = await SpreadsheetModel.load({ ds, resourceId: "r1", events });

    const [a, b] = await Promise.all([model.loadGrid("s2"), model.loadGrid("s2")]);
    expect(a).toBe(b);
    expect(ds.calls.getGrid).toEqual(["s2"]); // only one fetch
  });
});

describe("SpreadsheetModel.setGrid / invalidateSheet", () => {
  it("setGrid replaces the cached grid and emits", async () => {
    const ds = makeMockDataSource();
    const events = makeMockEvents();
    const model = await SpreadsheetModel.load({ ds, resourceId: "r1", events });
    const cb = vi.fn();
    model.subscribe(cb);

    const newGrid = makeGrid("X");
    model.setGrid("s1", newGrid);
    expect(model.getGrid("s1")).toBe(newGrid);
    expect(cb).toHaveBeenCalled();
  });

  it("setViews replaces the cached views and emits", async () => {
    const ds = makeMockDataSource();
    const events = makeMockEvents();
    const model = await SpreadsheetModel.load({ ds, resourceId: "r1", events });
    const cb = vi.fn();
    model.subscribe(cb);

    const newViews = makeViews("custom");
    model.setViews("s1", newViews);
    expect(model.getViews("s1")).toBe(newViews);
    expect(cb).toHaveBeenCalled();
  });

  it("invalidateSheet drops the sheet's cached grid + views and emits", async () => {
    const ds = makeMockDataSource();
    const events = makeMockEvents();
    const model = await SpreadsheetModel.load({ ds, resourceId: "r1", events });
    const cb = vi.fn();
    model.subscribe(cb);

    model.invalidateSheet("s1");
    expect(model.getGrid("s1")).toBeUndefined();
    expect(model.getViews("s1")).toBeUndefined();
    expect(cb).toHaveBeenCalled();
  });
});

describe("SpreadsheetModel.refetchIfCached", () => {
  it("no-ops for sheets that aren't currently cached", async () => {
    const ds = makeMockDataSource();
    const events = makeMockEvents();
    const model = await SpreadsheetModel.load({ ds, resourceId: "r1", events });

    await model.refetchIfCached("s2");
    expect(ds.calls.getGrid).toEqual([]); // no fetch for uncached sheet
  });

  it("re-fetches and emits for sheets that are cached", async () => {
    const ds = makeMockDataSource();
    const events = makeMockEvents();
    const model = await SpreadsheetModel.load({ ds, resourceId: "r1", events });
    const cb = vi.fn();
    model.subscribe(cb);

    await model.refetchIfCached("s1");
    expect(ds.calls.getGrid).toEqual(["s1"]);
    expect(cb).toHaveBeenCalled();
  });
});

describe("SpreadsheetModel — cross-window listener", () => {
  it("refetches the active sheet when spreadsheet.changed fires for matching resourceId", async () => {
    const ds = makeMockDataSource();
    const events = makeMockEvents();
    const model = await SpreadsheetModel.load({ ds, resourceId: "r1", events });

    await events.fire("spreadsheet.changed", { resourceId: "r1", sheetId: "s1" });
    // Allow the model's internal promise to resolve
    await Promise.resolve();
    await Promise.resolve();
    expect(ds.calls.getGrid).toEqual(["s1"]);
  });

  it("ignores spreadsheet.changed for other resourceIds", async () => {
    const ds = makeMockDataSource();
    const events = makeMockEvents();
    const model = await SpreadsheetModel.load({ ds, resourceId: "r1", events });

    await events.fire("spreadsheet.changed", { resourceId: "OTHER", sheetId: "s1" });
    await Promise.resolve();
    expect(ds.calls.getGrid).toEqual([]);
  });
});

describe("SpreadsheetModel.dispose", () => {
  it("calls the listener unsubscriber so further events are ignored", async () => {
    const ds = makeMockDataSource();
    const events = makeMockEvents();
    const model = await SpreadsheetModel.load({ ds, resourceId: "r1", events });

    await model.dispose();
    await events.fire("spreadsheet.changed", { resourceId: "r1", sheetId: "s1" });
    await Promise.resolve();
    expect(ds.calls.getGrid).toEqual([]);
  });
});

describe("Docs CSV notifications", () => {
  it("reloads the open sheet from the applied CSV and its layout, scoped to a single file", async () => {
    const ds = makeMockDataSource();
    const events = makeMockEvents();
    const onDiskChange = vi.fn();
    const updateCapabilities = vi.fn(async () => {});
    const model = await SpreadsheetModel.load({
      ds, events, resourceId: "r1", relativePath: "Team/Budget.csv", onDiskChange, updateCapabilities,
    });

    await events.fire("resource-updated", { resourceId: "r1", changeType: "content", paths: ["Other/Budget.csv"] });
    await events.fire("@rightplace/docs.sheetChanged", { resourceId: "r2", path: "Team/Budget.csv" });
    expect(onDiskChange).not.toHaveBeenCalled();

    await events.fire("resource-updated", { resourceId: "r1", changeType: "content", paths: ["Team/Budget.csv"] });
    expect(ds.calls.getGrid).toEqual(["s1"]);
    expect(updateCapabilities).not.toHaveBeenCalled();

    await events.fire("resource-updated", { resourceId: "r1", changeType: "content", paths: ["Team/Budget.csv.layout.json"] });
    await Promise.resolve();
    expect(ds.calls.getGrid).toEqual(["s1", "s1"]);
    expect(updateCapabilities).toHaveBeenCalledTimes(1);
    expect(ds.calls.getViews).toContain("s1");

    await events.fire("@rightplace/docs.sheetChanged", { resourceId: "r1", path: "Team/Budget.csv" });
    expect(onDiskChange).toHaveBeenCalledTimes(3);
    await model.dispose();
    await events.fire("@rightplace/docs.sheetChanged", { resourceId: "r1", path: "Team/Budget.csv" });
    expect(onDiskChange).toHaveBeenCalledTimes(3);
  });
});

describe("SpreadsheetModel.subscribe", () => {
  it("does not call newly added subscribers during the in-flight emit", async () => {
    const ds = makeMockDataSource();
    const events = makeMockEvents();
    const model = await SpreadsheetModel.load({ ds, resourceId: "r1", events });

    const cbA = vi.fn();
    const cbB = vi.fn();
    model.subscribe(() => {
      cbA();
      // Add a new subscriber during emit; it must NOT be called this round.
      model.subscribe(cbB);
    });
    model.setGrid("s1", makeGrid("X"));
    expect(cbA).toHaveBeenCalledTimes(1);
    expect(cbB).not.toHaveBeenCalled();
  });

  it("returned unsubscribe detaches the callback", async () => {
    const ds = makeMockDataSource();
    const events = makeMockEvents();
    const model = await SpreadsheetModel.load({ ds, resourceId: "r1", events });
    const cb = vi.fn();
    const off = model.subscribe(cb);
    off();
    model.setGrid("s1", makeGrid("X"));
    expect(cb).not.toHaveBeenCalled();
  });
});
