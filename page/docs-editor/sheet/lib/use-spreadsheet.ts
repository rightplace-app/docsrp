// `useSpreadsheet` — bundle port of the in-binary hook.
//
// Wires the spreadsheet UI to the host-registered Rust hooks via the
// `SpreadsheetDataSource` adapter (`./adapter/HostMethodAdapter.ts`). All
// `invoke("cmd_sheet_*")` and `listen("spreadsheet:changed")` from the
// original `apps/rightplace-core/src/hooks/useSpreadsheet.ts` route through
// `ctx.methods.<verb>` and `ctx.sdk.events.listen("spreadsheet.changed")`.
//
// Behaviour preserved:
//   - Auto-save buffering of pending cell edits when `autoSave === false`.
//   - Optimistic style overlay + revert on cancel.
//   - Sheet-id persistence via the `defineAppletState` slot mounted by
//     `SpreadsheetViewProviderShell`.
//   - CSV-mode watcher start/stop on mount/unmount, and flush on unmount.
//   - Backend-change refetch (cross-window sync).

import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { useAppletData } from "@rightplace/applet-sdk/v2";
import type { AppletCtx } from "@rightplace/applet-sdk/v2";
import type { SpreadsheetModel } from "./SpreadsheetModel.js";
import type { ViewQuery } from "./viewConfig.js";

import {
  type CellStyle,
  type ColumnPatch,
  type DataSourceCapabilities,
  type DataSourceType,
  type GridData,
  type Sheet,
  type SheetView,
  type SpreadsheetDataSource,
} from "../adapter/index.js";
import { useAtom } from "jotai";
import { activeSheetIdAtom } from "../state/atoms.js";

// Re-export the wire types so existing imports in copied page code still
// resolve once they're re-routed at this module path.
export type {
  BorderSide,
  CellEdit,
  CellRef,
  CellStyle,
  CellStyleEdit,
  CellValue,
  DataSourceCapabilities,
  DataSourceType,
  GridData,
  GridRow,
  ImportResult,
  NumberFormat,
  Sheet,
  SheetInitResult,
  SheetView,
  SpreadsheetDataSource,
  SpreadsheetMeta,
} from "../adapter/index.js";

// ── Local config + types ────────────────────────────────────────────────

export type SaveStatus = "idle" | "saving" | "saved";

type SpreadsheetMode = "free-form";

interface SpreadsheetConfig {
  autoSave: boolean;
  format: string;
  mode: SpreadsheetMode;
}

function parseConfig(configJson?: string): SpreadsheetConfig {
  if (!configJson) return { autoSave: true, format: "spreadsheet", mode: "free-form" };
  try {
    const config = JSON.parse(configJson);
    return {
      autoSave: config.autoSave !== false,
      format: config.format ?? "spreadsheet",
      mode: "free-form",
    };
  } catch {
    return { autoSave: true, format: "spreadsheet", mode: "free-form" };
  }
}

// ── Helpers ─────────────────────────────────────────────────────────────

function colLetters(n: number): string {
  let label = "";
  let v = n;
  do {
    label = String.fromCharCode(65 + (v % 26)) + label;
    v = Math.floor(v / 26) - 1;
  } while (v >= 0);
  return label;
}

// ── Hook ────────────────────────────────────────────────────────────────

export function useSpreadsheet(
  ctx: AppletCtx,
  resourceId: string | undefined,
  configJson?: string,
) {
  // Suspends on first load per (spreadsheet, resourceId).
  const model = useAppletData<SpreadsheetModel>();
  const ds = model.ds;

  // Resource config comes from the model (read server-side from the resource's
  // configJson at load). Fall back to parsing the passed string, then defaults.
  const { autoSave, format, mode } = useMemo(
    () => model.config ?? parseConfig(configJson),
    [model.config, configJson],
  );
  const autoSaveRef = useRef(autoSave);
  autoSaveRef.current = autoSave;
  const isCsv = format === "csv";

  // Force re-render on model emits.
  const [, force] = useReducer((x: number) => x + 1, 0);
  useEffect(() => model.subscribe(force), [model]);

  const [persistedActiveSheetId, setPersistedActiveSheetId] = useAtom(activeSheetIdAtom);
  const persistedSheetIdRef = useRef(persistedActiveSheetId);

  const sheets = model.sheets;
  const [activeSheetId, setActiveSheetId] = useState<string | null>(() => {
    const persisted = persistedSheetIdRef.current;
    if (persisted && model.sheets.some((s) => s.id === persisted)) return persisted;
    return model.firstSheetId;
  });
  const gridData: GridData | null = activeSheetId
    ? model.getGrid(activeSheetId) ?? null
    : null;
  const gridDataRef = useRef(gridData);
  gridDataRef.current = gridData;
  const views: SheetView[] = activeSheetId
    ? model.getViews(activeSheetId) ?? []
    : [];

  // Lazy-load grid + views on sheet switch.
  useEffect(() => {
    if (!activeSheetId) return;
    if (!model.getGrid(activeSheetId)) void model.loadGrid(activeSheetId);
    if (!model.getViews(activeSheetId)) void model.loadViews(activeSheetId);
  }, [model, activeSheetId]);

  const columns = activeSheetId ? model.getColumns(activeSheetId) : undefined;

  const refreshColumns = useCallback(async () => {
    if (activeSheetId) await model.loadColumns(activeSheetId);
  }, [model, activeSheetId]);

  const configureColumn = useCallback(async (col: number, patch: ColumnPatch | null) => {
    if (!activeSheetId || !ds.configureColumn) return;
    await ds.configureColumn(activeSheetId, col, patch);
    await refreshColumns();
  }, [activeSheetId, ds, refreshColumns]);

  // Loading is owned by Suspense now; loadError surfaces via the boundary.
  // These remain in the public return for backward compatibility with
  // existing SpreadsheetView consumers — they always render as no-load,
  // no-error here.
  const loading: false = false;
  const loadError: null = null;

  // ── Auto-save buffering ───────────────────────────────────────────────
  const [pendingEdits, setPendingEdits] = useState<
    Map<string, { sheetId: string; col: number; row: number; value: string }>
  >(new Map());
  const pendingEditsRef = useRef(pendingEdits);
  pendingEditsRef.current = pendingEdits;
  const [manualDirty, setManualDirty] = useState(false);
  const manualDirtyRef = useRef(manualDirty);
  manualDirtyRef.current = manualDirty;
  const [pendingStyleEdits, setPendingStyleEdits] = useState<
    Map<string, { col: number; row: number; originalStyle: CellStyle }>
  >(new Map());
  const isDirty = pendingEdits.size > 0 || pendingStyleEdits.size > 0 || manualDirty;
  const [saveStatus, setSaveStatus] = useState<SaveStatus>("idle");

  const activeSheetIdRef = useRef(activeSheetId);
  activeSheetIdRef.current = activeSheetId;

  const capabilities: DataSourceCapabilities = model.capabilities;

  // ── Merged grid data (overlay pending edits onto fetched grid) ────────
  // Row-indexed pending edits, scoped to the active sheet. Building the
  // map once per pendingEdits change lets us O(1)-test each row instead
  // of O(edits) inside the row map.
  const editsByRow = useMemo(() => {
    if (pendingEdits.size === 0) return null;
    const m = new Map<number, Array<{ col: number; value: string }>>();
    for (const [, e] of pendingEdits) {
      if (e.sheetId !== activeSheetId) continue;
      let arr = m.get(e.row);
      if (!arr) {
        arr = [];
        m.set(e.row, arr);
      }
      arr.push({ col: e.col, value: e.value });
    }
    return m;
  }, [pendingEdits, activeSheetId]);

  const mergedGridData = useMemo(() => {
    if (!gridData) return null;
    if (!editsByRow) return gridData;
    const rows = gridData.rows.map((row) => {
      const edits = editsByRow.get(row.rowIndex);
      if (!edits) return row;                          // unchanged: same reference
      const newCells = { ...row.cells };
      for (const e of edits) {
        newCells[colLetters(e.col)] = { raw: e.value, display: e.value };
      }
      return { ...row, cells: newCells };
    });
    return { ...gridData, rows };
  }, [gridData, editsByRow]);

  // ── Init removed — SpreadsheetModel.load handles it once per cache key.

  // ── Refetch grid (used by the refetch export) ─────────────────────────
  const refetchGrid = useCallback(async () => {
    if (!activeSheetIdRef.current) return;
    await model.refetchIfCached(activeSheetIdRef.current);
  }, [model]);

  // ── Cross-window listener moved into SpreadsheetModel — no per-mount setup needed.

  // ── CSV watcher: start on mount, stop on unmount ─────────────────────
  const [sheetFileMissing, setSheetFileMissing] = useState(false);
  const sheetFileMissingRef = useRef(false);
  useEffect(() => {
    if (!ds || !isCsv) return;
    let inFlight = false;
    let active = true;
    const check = () => {
      if (inFlight || document.visibilityState !== "visible") return;
      inFlight = true;
      void ds.watchStart()
        .then((status) => {
          if (!active) return;
          sheetFileMissingRef.current = status?.fileMissing === true;
          setSheetFileMissing(sheetFileMissingRef.current);
        })
        .catch((err) => console.error("[useSpreadsheet] watch start failed:", err))
        .finally(() => { inFlight = false; });
    };
    // The portable method checks once per call. Keep the backstop running
    // even when the first read fails while the file is being replaced.
    window.addEventListener("focus", check);
    document.addEventListener("visibilitychange", check);
    const timer = window.setInterval(check, 3000);
    check();
    return () => {
      active = false;
      window.removeEventListener("focus", check);
      document.removeEventListener("visibilitychange", check);
      window.clearInterval(timer);
      void ds.watchStop().catch(() => {});
    };
  }, [ds, isCsv]);

  // ── CSV flush on unmount ─────────────────────────────────────────────
  const dsRef = useRef(ds);
  dsRef.current = ds;
  const isCsvRef = useRef(isCsv);
  isCsvRef.current = isCsv;
  useEffect(() => {
    // A browser tab can be closed without unmounting; write the CSV files
    // when the page is hidden as well.
    const onHidden = () => {
      if (document.visibilityState === "hidden" && dsRef.current && isCsvRef.current && !sheetFileMissingRef.current) {
        void dsRef.current.flush().catch(() => {});
      }
    };
    document.addEventListener("visibilitychange", onHidden);
    return () => {
      document.removeEventListener("visibilitychange", onHidden);
      if (dsRef.current && isCsvRef.current && !sheetFileMissingRef.current) {
        void dsRef.current.flush().catch(() => {});
      }
    };
  }, []);

  // ── Flush pending edits ───────────────────────────────────────────────
  const flushPendingEdits = useCallback(async () => {
    const edits = pendingEditsRef.current;
    if (edits.size === 0 && !manualDirtyRef.current) {
      setPendingStyleEdits(new Map());
      setManualDirty(false);
      setSaveStatus("saved");
      return;
    }

    setSaveStatus("saving");
    const bySheet = new Map<string, { col: number; row: number; value: string }[]>();
    for (const [, edit] of edits) {
      let arr = bySheet.get(edit.sheetId);
      if (!arr) {
        arr = [];
        bySheet.set(edit.sheetId, arr);
      }
      arr.push({ col: edit.col, row: edit.row, value: edit.value });
    }

    for (const [sheetId, batch] of bySheet) {
      await ds.setCellsBatch(sheetId, batch);
    }

    if (isCsvRef.current) {
      await ds.flush().catch((err) =>
        console.error("[useSpreadsheet] flush failed:", err),
      );
    }

    setPendingEdits(new Map());
    setPendingStyleEdits(new Map());
    setManualDirty(false);
    setSaveStatus("saved");
    if (activeSheetIdRef.current) {
      const grid = await ds.getGrid(activeSheetIdRef.current);
      model.setGrid(activeSheetIdRef.current, grid);
    }
  }, [ds, model]);

  // Auto-flush when switching to auto-save ON while dirty
  const prevAutoSaveRef = useRef(autoSave);
  useEffect(() => {
    if (autoSave && !prevAutoSaveRef.current) {
      if (pendingEditsRef.current.size > 0) {
        void flushPendingEdits();
      }
      setManualDirty(false);
      setPendingStyleEdits(new Map());
    }
    prevAutoSaveRef.current = autoSave;
  }, [autoSave, flushPendingEdits]);

  // ── Switch active sheet ──────────────────────────────────────────────
  const switchSheet = useCallback(
    async (sheetId: string) => {
      if (pendingEditsRef.current.size > 0) {
        await flushPendingEdits();
      }
      setActiveSheetId(sheetId);
      setPersistedActiveSheetId(sheetId);
      // Lazy-load effect handles grid + views for the new sheet.
    },
    [flushPendingEdits, setPersistedActiveSheetId],
  );

  // ── Sheet operations ─────────────────────────────────────────────────
  const createSheet = useCallback(
    async (name: string) => {
      const sheet = await ds.createSheet(name);
      const sheetList = await ds.getSheets();
      model.sheets = sheetList;
      force();
      await switchSheet(sheet.id);
      return sheet;
    },
    [ds, model, switchSheet],
  );

  const renameSheet = useCallback(
    async (sheetId: string, name: string) => {
      await ds.renameSheet(sheetId, name);
      const sheetList = await ds.getSheets();
      model.sheets = sheetList;
      force();
    },
    [ds, model],
  );

  const deleteSheet = useCallback(
    async (sheetId: string) => {
      await ds.deleteSheet(sheetId);
      const sheetList = await ds.getSheets();
      model.sheets = sheetList;
      force();
      if (sheetList.length > 0 && activeSheetIdRef.current === sheetId) {
        await switchSheet(sheetList[0].id);
      }
    },
    [ds, model, switchSheet],
  );

  // ── Cell operations ──────────────────────────────────────────────────
  const setCell = useCallback(
    async (col: number, row: number, value: string) => {
      if (!ds || !activeSheetIdRef.current) return;
      if (autoSaveRef.current) {
        await ds.setCell(activeSheetIdRef.current, col, row, value);
        setSaveStatus("saved");
      } else {
        const key = `${activeSheetIdRef.current}:${col}:${row}`;
        setPendingEdits((prev) => {
          const next = new Map(prev);
          next.set(key, { sheetId: activeSheetIdRef.current!, col, row, value });
          return next;
        });
      }
    },
    [ds],
  );

  const setCellsBatch = useCallback(
    async (edits: { col: number; row: number; value: string }[]) => {
      if (!ds || !activeSheetIdRef.current) return;
      if (autoSaveRef.current) {
        await ds.setCellsBatch(activeSheetIdRef.current, edits);
      } else {
        setPendingEdits((prev) => {
          const next = new Map(prev);
          for (const edit of edits) {
            const key = `${activeSheetIdRef.current!}:${edit.col}:${edit.row}`;
            next.set(key, {
              sheetId: activeSheetIdRef.current!,
              col: edit.col,
              row: edit.row,
              value: edit.value,
            });
          }
          return next;
        });
      }
    },
    [ds],
  );

  const clearCells = useCallback(
    async (cells: { col: number; row: number }[]) => {
      if (!ds || !activeSheetIdRef.current) return;
      if (autoSaveRef.current) {
        await ds.clearCells(activeSheetIdRef.current, cells);
      } else {
        setPendingEdits((prev) => {
          const next = new Map(prev);
          for (const cell of cells) {
            const key = `${activeSheetIdRef.current!}:${cell.col}:${cell.row}`;
            next.set(key, {
              sheetId: activeSheetIdRef.current!,
              col: cell.col,
              row: cell.row,
              value: "",
            });
          }
          return next;
        });
      }
    },
    [ds],
  );

  // ── Structural operations (flush pending edits first) ────────────────
  const resizeGrid = useCallback(
    async (colCount: number, rowCount: number) => {
      if (!ds || !activeSheetIdRef.current) return;
      if (pendingEditsRef.current.size > 0) await flushPendingEdits();
      await ds.resizeGrid(activeSheetIdRef.current, colCount, rowCount);
    },
    [ds, flushPendingEdits],
  );

  const setColWidth = useCallback(
    async (col: number, width: number) => {
      if (!ds || !activeSheetIdRef.current) return;
      await ds.setColWidth(activeSheetIdRef.current, col, width);
    },
    [ds],
  );

  const insertRows = useCallback(
    async (atRow: number, count: number) => {
      if (!ds || !activeSheetIdRef.current) return;
      if (pendingEditsRef.current.size > 0) await flushPendingEdits();
      await ds.insertRows(activeSheetIdRef.current, atRow, count);
    },
    [ds, flushPendingEdits],
  );

  const deleteRows = useCallback(
    async (fromRow: number, count: number) => {
      if (!ds || !activeSheetIdRef.current) return;
      if (pendingEditsRef.current.size > 0) await flushPendingEdits();
      await ds.deleteRows(activeSheetIdRef.current, fromRow, count);
    },
    [ds, flushPendingEdits],
  );

  const insertCols = useCallback(
    async (atCol: number, count: number) => {
      if (!ds || !activeSheetIdRef.current) return;
      if (pendingEditsRef.current.size > 0) await flushPendingEdits();
      await ds.insertCols(activeSheetIdRef.current, atCol, count);
    },
    [ds, flushPendingEdits],
  );

  const deleteCols = useCallback(
    async (fromCol: number, count: number) => {
      if (!ds || !activeSheetIdRef.current) return;
      if (pendingEditsRef.current.size > 0) await flushPendingEdits();
      await ds.deleteCols(activeSheetIdRef.current, fromCol, count);
    },
    [ds, flushPendingEdits],
  );

  // ── History ──────────────────────────────────────────────────────────
  const undo = useCallback(async () => {
    if (!ds || !activeSheetIdRef.current) return;
    await ds.undo(activeSheetIdRef.current);
  }, [ds]);

  const redo = useCallback(async () => {
    if (!ds || !activeSheetIdRef.current) return;
    await ds.redo(activeSheetIdRef.current);
  }, [ds]);

  // ── Cell styles ──────────────────────────────────────────────────────
  const setCellsStyleBatch = useCallback(
    async (edits: { col: number; row: number; style: CellStyle }[]) => {
      if (!ds || !activeSheetIdRef.current) return;
      if (!autoSaveRef.current) {
        setManualDirty(true);
        const currentStyles = gridDataRef.current?.cellStyles ?? {};
        setPendingStyleEdits((prev) => {
          const next = new Map(prev);
          for (const edit of edits) {
            const key = `${edit.col}:${edit.row}`;
            if (!next.has(key)) {
              next.set(key, {
                col: edit.col,
                row: edit.row,
                originalStyle: currentStyles[key] ?? {},
              });
            }
          }
          return next;
        });
      }
      await ds.setCellsStyleBatch(activeSheetIdRef.current, edits);
    },
    [ds],
  );

  const patchCellStyles = useCallback((patches: Record<string, CellStyle>) => {
    const current = activeSheetIdRef.current ? model.getGrid(activeSheetIdRef.current) : null;
    if (current && activeSheetIdRef.current) {
      model.setGrid(activeSheetIdRef.current, {
        ...current,
        cellStyles: { ...current.cellStyles, ...patches },
      });
    }
  }, [model]);

  const revertStyles = useCallback(async () => {
    if (!activeSheetIdRef.current || pendingStyleEdits.size === 0) return;
    const edits: { col: number; row: number; style: CellStyle }[] = [];
    const localPatch: Record<string, CellStyle> = {};
    for (const [key, entry] of pendingStyleEdits) {
      edits.push({ col: entry.col, row: entry.row, style: entry.originalStyle });
      localPatch[key] = entry.originalStyle;
    }
    const current = model.getGrid(activeSheetIdRef.current);
    if (current) {
      model.setGrid(activeSheetIdRef.current, {
        ...current,
        cellStyles: { ...current.cellStyles, ...localPatch },
      });
    }
    await ds.setCellsStyleBatch(activeSheetIdRef.current, edits);
    setPendingStyleEdits(new Map());
    if (pendingEditsRef.current.size === 0) setManualDirty(false);
  }, [ds, model, pendingStyleEdits]);

  // ── CSV import/export ────────────────────────────────────────────────
  const importCsv = useCallback(
    async (filePath: string | null, hasHeader: boolean) => {
      if (!ds || !activeSheetIdRef.current) return null;
      return ds.importCsv(activeSheetIdRef.current, filePath, hasHeader);
    },
    [ds],
  );

  const exportCsv = useCallback(
    async (filePath: string | null) => {
      if (!ds || !activeSheetIdRef.current) return null;
      return ds.exportCsv(activeSheetIdRef.current, filePath);
    },
    [ds],
  );

  // CSV carried as text: a browser tab reads the chosen file itself and
  // downloads the export.
  const importCsvText = useCallback(
    async (csvText: string, hasHeader: boolean, sheetId?: string) => {
      const target = sheetId ?? activeSheetIdRef.current;
      if (!ds || !target) return null;
      return ds.importCsvText(target, csvText, hasHeader);
    },
    [ds],
  );
  const exportCsvBlob = useCallback(async () => {
    if (!activeSheetIdRef.current || !ds.exportCsvBlob) return null;
    return ds.exportCsvBlob(activeSheetIdRef.current);
  }, [ds]);

  const exportCsvText = useCallback(async () => {
    if (!ds || !activeSheetIdRef.current) return null;
    return ds.exportCsvText(activeSheetIdRef.current);
  }, [ds]);

  // ── Views ────────────────────────────────────────────────────────────
  const saveView = useCallback(
    async (name: string, cfgJson: string, id?: string) => {
      if (!activeSheetIdRef.current) return;
      const view = await ds.saveView(activeSheetIdRef.current, name, cfgJson, id);
      const v = await ds.getViews(activeSheetIdRef.current);
      model.setViews(activeSheetIdRef.current, v);
      return view;
    },
    [ds, model],
  );

  const deleteView = useCallback(
    async (viewId: string) => {
      await ds.deleteView(viewId);
      if (activeSheetIdRef.current) {
        const v = await ds.getViews(activeSheetIdRef.current);
        model.setViews(activeSheetIdRef.current, v);
      }
    },
    [ds, model],
  );

  // ── Import file as new sheet ─────────────────────────────────────────
  const importFile = useCallback(
    async (filePath: string | null, sheetName: string) => {
      const sheet = await ds.importFile(filePath, sheetName);
      if (!sheet) return null;
      const sheetList = await ds.getSheets();
      model.sheets = sheetList;
      force();
      await switchSheet(sheet.id);
      return sheet;
    },
    [ds, model, switchSheet],
  );

  // ── Export sheet ─────────────────────────────────────────────────────
  const exportSheet = useCallback(
    async (filePath: string | null) => {
      if (!ds || !activeSheetIdRef.current) return null;
      return ds.exportSheet(activeSheetIdRef.current, filePath);
    },
    [ds],
  );

  const loadViewOrder = useCallback((from: number, count: number, view: ViewQuery) => {
    if (!activeSheetId || !ds.getViewOrder) throw new Error("CSV views are unavailable.");
    return ds.getViewOrder(activeSheetId, from, count, view);
  }, [activeSheetId, ds]);

  /** Rows of the file itself, for what goes over all of them (the find). */
  const loadRows = useCallback((from: number, count: number) => {
    if (!activeSheetId || !ds.getRows) throw new Error("CSV rows are unavailable.");
    return ds.getRows(activeSheetId, from, count);
  }, [activeSheetId, ds]);

  const loadViewRows = useCallback((from: number, count: number, view: ViewQuery) => {
    if (!activeSheetId || !ds.getViewRows) throw new Error("CSV views are unavailable.");
    return ds.getViewRows(activeSheetId, from, count, view);
  }, [activeSheetId, ds]);

  const viewSourceRevision = activeSheetId ? model.getGridRevision(activeSheetId) : 0;

  // Docs CSV sheets load rows by window (SpreadsheetModel.ensureRows).
  const ensureRows = useCallback(
    (first: number, last: number) => {
      if (activeSheetIdRef.current) model.ensureRows(activeSheetIdRef.current, first, last);
    },
    [model],
  );

  return {
    ensureRows,
    loadViewOrder,
    loadRows,
    loadViewRows,
    viewSourceRevision,
    type: ds.type,
    capabilities,
    autoSave,
    mode,
    columns,
    configureColumn,
    refreshColumns,

    sheets,
    activeSheetId,
    setActiveSheetId: switchSheet,
    gridData,
    mergedGridData,
    loading,
    loadError,
    views,

    isDirty,
    saveStatus,
    sheetFileMissing,
    save: flushPendingEdits,
    clearPendingEdits: useCallback(() => {
      setPendingEdits(new Map());
      setManualDirty(false);
    }, []),

    createSheet,
    renameSheet,
    deleteSheet,

    setCell,
    setCellsBatch,
    clearCells,

    resizeGrid,
    setColWidth,
    insertRows,
    deleteRows,
    insertCols,
    deleteCols,

    undo,
    redo,

    setCellsStyleBatch,
    patchCellStyles,
    pendingStyleCount: pendingStyleEdits.size,
    revertStyles,

    importCsv,
    exportCsv,
    importCsvText,
    exportCsvText,
    exportCsvBlob,

    saveView,
    deleteView,

    importFile,
    exportSheet,

    refetch: refetchGrid,
  };
}
