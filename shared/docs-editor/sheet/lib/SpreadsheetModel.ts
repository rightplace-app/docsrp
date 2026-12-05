// SpreadsheetModel — host-cached working model for a single
// `(spreadsheet, resourceId)` cache key. Owns the data source, sheets,
// lazily-filled grids/views, and the cross-window `spreadsheet.changed`
// listener. Constructed once per resource and reused across applet
// mounts; `dispose()` runs on cache eviction.
//
// React-free; tested in isolation against a mock data source.
//
// Docs CSV sheets (data source with `getRows`): the grid is held by window.
// `GridData.rowCount` is the whole sheet, `GridData.rows` only the loaded
// windows; the page already fills the rest with empty rows
// (SpreadsheetPage `baseRows`). `ensureRows` loads the windows a viewport
// needs and keeps at most `MAX_WINDOWS` of them. Design:
// docs/superpowers/specs/2026-11-25-docs-large-csv-mode-design.md.

import { isAppletBrowserMode } from "@rightplace/applet-host-compat/host-invoke";
import type {
  ColumnSchema,
  DataSourceCapabilities,
  GridData,
  GridRow,
  ResourceRuntimeConfig,
  Sheet,
  SheetView,
  SpreadsheetDataSource,
} from "../adapter/index.js";

interface SpreadsheetChangedPayload {
  resourceId: string;
  sheetId?: string;
  changeType?: string;
}

/** Minimal events surface the model needs. Mirrors the subset of
 *  `AppletSdk["events"]` that's used here so the constructor can be
 *  tested without dragging in the full SDK type. */
export interface ModelEvents {
  listen: (name: string, cb: (payload: unknown) => void) => Promise<() => void>;
}

export interface SpreadsheetModelLoadOpts {
  ds: SpreadsheetDataSource;
  resourceId: string;
  events: ModelEvents;
  relativePath?: string;
  onDiskChange?: () => void;
  updateCapabilities?: () => Promise<unknown>;
}

/** Rows per window request. */
export const WINDOW_ROWS = 200;
/** Loaded windows kept per sheet (the farthest from the viewport go first). */
export const MAX_WINDOWS = 50;

export class SpreadsheetModel {
  readonly ds: SpreadsheetDataSource;
  readonly resourceId: string;
  readonly capabilities: DataSourceCapabilities;

  /** Resource runtime config (mode / format / autoSave), read once at load. */
  config: ResourceRuntimeConfig | null = null;
  sheets: Sheet[] = [];
  firstSheetId: string | null = null;

  private gridBySheet = new Map<string, GridData>();
  private gridRevisionBySheet = new Map<string, number>();
  private viewsBySheet = new Map<string, SheetView[]>();
  private columnsBySheet = new Map<string, ColumnSchema[]>();
  private inFlightGrids = new Map<string, Promise<GridData>>();
  private inFlightViews = new Map<string, Promise<SheetView[]>>();
  private inFlightColumns = new Map<string, Promise<ColumnSchema[]>>();
  /** Windowed sheets: loaded rows by window index, and requests in flight. */
  private windowsBySheet = new Map<string, Map<number, GridRow[]>>();
  private inFlightWindows = new Map<string, Set<number>>();

  private subs = new Set<() => void>();
  private unlistenChanged: (() => void) | null = null;
  private disposed = false;

  private constructor(ds: SpreadsheetDataSource, resourceId: string) {
    this.ds = ds;
    this.resourceId = resourceId;
    this.capabilities = ds.capabilities;
  }

  /** Build, run `ds.init()`, seed first sheet, attach cross-window listener. */
  static async load(opts: SpreadsheetModelLoadOpts): Promise<SpreadsheetModel> {
    const model = new SpreadsheetModel(opts.ds, opts.resourceId);
    // Resource config (mode/format/autoSave). Best-effort — defaults to
    // free-form if the read fails so the grid still renders.
    try {
      model.config = await opts.ds.getConfig();
    } catch {
      model.config = null;
    }
    const result = await opts.ds.init();
    model.sheets = result.sheets;
    model.firstSheetId = result.firstSheetId;
    if (result.firstSheetId && result.grid) {
      model.storeGrid(result.firstSheetId, result.grid);
    }
    if (result.firstSheetId && result.views && result.views.length > 0) {
      model.viewsBySheet.set(result.firstSheetId, result.views);
    }
    if (result.firstSheetId && result.columns) {
      model.columnsBySheet.set(result.firstSheetId, result.columns);
    }
    const relativePath = opts.relativePath;
    if (relativePath !== undefined) {
      const reload = async (layoutChanged: boolean) => {
        const sheetId = model.firstSheetId;
        if (!sheetId || model.disposed) return;
        opts.onDiskChange?.();
        if (layoutChanged) await opts.updateCapabilities?.();
        await Promise.all([
          model.refetchIfCached(sheetId),
          layoutChanged ? model.loadViews(sheetId) : undefined,
          layoutChanged && model.columnsBySheet.has(sheetId) ? model.loadColumns(sheetId) : undefined,
        ]);
      };
      const offWatch = await opts.events.listen("@rightplace/docs.sheetChanged", (raw) => {
        const p = raw as { resourceId?: string; path?: string } | undefined;
        if (p?.resourceId === model.resourceId && p.path === relativePath) {
          void reload(true).catch(() => {});
        }
      });
      try {
        const offResource = await opts.events.listen("resource-updated", (raw) => {
          const p = raw as { resourceId?: string; changeType?: string; paths?: string[] } | undefined;
          if (p?.resourceId !== model.resourceId || (p.changeType && p.changeType !== "content")) return;
          const layoutChanged = !p.paths?.length || p.paths.includes(`${relativePath}.layout.json`);
          if (layoutChanged || p.paths?.includes(relativePath)) void reload(layoutChanged).catch(() => {});
        });
        model.unlistenChanged = () => { offWatch(); offResource(); };
      } catch (error) {
        offWatch();
        throw error;
      }
      return model;
    }
    model.unlistenChanged = await opts.events.listen("spreadsheet.changed", (raw) => {
      const p = raw as SpreadsheetChangedPayload | undefined;
      if (!p || p.resourceId !== model.resourceId) return;
      const sheetId = p.sheetId ?? model.firstSheetId;
      if (!sheetId) return;
      // Column schema changes invalidate the cached schema for that sheet.
      if (p.changeType && p.changeType.startsWith("column")) {
        if (model.columnsBySheet.has(sheetId)) void model.loadColumns(sheetId);
      }
      void model.refetchIfCached(sheetId);
    });
    // A browser tab receives changes made elsewhere as `resource-updated`
    // for its own Resource; `spreadsheet.changed` stays inside Core.
    if (isAppletBrowserMode()) {
      const unlistenResource = await opts.events.listen("resource-updated", (raw) => {
        const p = raw as { resourceId?: string; changeType?: string } | undefined;
        if (!p || p.resourceId !== model.resourceId || (p.changeType && p.changeType !== "content")) return;
        for (const sheetId of model.gridBySheet.keys()) void model.refetchIfCached(sheetId);
      });
      const unlistenChanged = model.unlistenChanged;
      model.unlistenChanged = () => { unlistenChanged?.(); unlistenResource(); };
    }
    return model;
  }

  getGrid(sheetId: string): GridData | undefined {
    return this.gridBySheet.get(sheetId);
  }

  getGridRevision(sheetId: string): number {
    return this.gridRevisionBySheet.get(sheetId) ?? 0;
  }

  getViews(sheetId: string): SheetView[] | undefined {
    return this.viewsBySheet.get(sheetId);
  }

  loadGrid(sheetId: string): Promise<GridData> {
    const existing = this.inFlightGrids.get(sheetId);
    if (existing) return existing;
    const p = (async () => {
      try {
        const g = await this.ds.getGrid(sheetId);
        if (this.disposed) return g;
        this.storeGrid(sheetId, g);
        this.emit();
        return g;
      } finally {
        this.inFlightGrids.delete(sheetId);
      }
    })();
    this.inFlightGrids.set(sheetId, p);
    return p;
  }

  loadViews(sheetId: string): Promise<SheetView[]> {
    const existing = this.inFlightViews.get(sheetId);
    if (existing) return existing;
    const p = (async () => {
      try {
        const v = await this.ds.getViews(sheetId);
        if (this.disposed) return v;
        this.viewsBySheet.set(sheetId, v);
        this.emit();
        return v;
      } finally {
        this.inFlightViews.delete(sheetId);
      }
    })();
    this.inFlightViews.set(sheetId, p);
    return p;
  }

  getColumns(sheetId: string): ColumnSchema[] | undefined {
    return this.columnsBySheet.get(sheetId);
  }

  loadColumns(sheetId: string): Promise<ColumnSchema[]> {
    const existing = this.inFlightColumns.get(sheetId);
    if (existing) return existing;
    const p = (async () => {
      try {
        const cols = await this.ds.getColumns(sheetId);
        if (this.disposed) return cols;
        this.columnsBySheet.set(sheetId, cols);
        this.emit();
        return cols;
      } finally {
        this.inFlightColumns.delete(sheetId);
      }
    })();
    this.inFlightColumns.set(sheetId, p);
    return p;
  }

  setGrid(sheetId: string, grid: GridData): void {
    this.storeGrid(sheetId, grid);
    this.emit();
  }

  /** Windowed sheets keep their other loaded windows when the first window
   *  arrives again (`getGrid` after a save), and read them again. */
  private storeGrid(sheetId: string, grid: GridData): void {
    if (!this.ds.getRows) {
      this.gridBySheet.set(sheetId, grid);
      return;
    }
    const windows = this.windowsBySheet.get(sheetId) ?? new Map<number, GridRow[]>();
    const others = [...windows.keys()].filter((index) => index !== 0);
    windows.clear();
    windows.set(0, grid.rows.filter((row) => row.rowIndex < WINDOW_ROWS));
    this.windowsBySheet.set(sheetId, windows);
    this.gridBySheet.set(sheetId, { ...grid, rows: this.rowsOf(windows) });
    for (const index of others) void this.loadWindow(sheetId, index);
  }

  private rowsOf(windows: Map<number, GridRow[]>): GridRow[] {
    return [...windows.keys()].sort((a, b) => a - b).flatMap((index) => windows.get(index) ?? []);
  }

  /** Load the windows covering rows `first..last` (windowed sheets only). */
  ensureRows(sheetId: string, first: number, last: number): void {
    if (!this.ds.getRows || !this.gridBySheet.has(sheetId)) return;
    const windows = this.windowsBySheet.get(sheetId) ?? new Map<number, GridRow[]>();
    this.windowsBySheet.set(sheetId, windows);
    const from = Math.max(0, Math.floor(first / WINDOW_ROWS));
    const to = Math.max(from, Math.floor(Math.max(first, last) / WINDOW_ROWS));
    for (let index = from; index <= to; index++) {
      if (!windows.has(index)) void this.loadWindow(sheetId, index);
    }
    // Keep the windows nearest the viewport.
    if (windows.size > MAX_WINDOWS) {
      const center = (from + to) / 2;
      const far = [...windows.keys()].sort((a, b) => Math.abs(b - center) - Math.abs(a - center));
      for (const index of far.slice(0, windows.size - MAX_WINDOWS)) windows.delete(index);
      const grid = this.gridBySheet.get(sheetId);
      if (grid) this.gridBySheet.set(sheetId, { ...grid, rows: this.rowsOf(windows) });
    }
  }

  private async loadWindow(sheetId: string, index: number): Promise<void> {
    const getRows = this.ds.getRows;
    if (!getRows) return;
    const pending = this.inFlightWindows.get(sheetId) ?? new Set<number>();
    this.inFlightWindows.set(sheetId, pending);
    if (pending.has(index)) return;
    pending.add(index);
    try {
      const window = await getRows.call(this.ds, sheetId, index * WINDOW_ROWS, WINDOW_ROWS);
      if (this.disposed) return;
      const windows = this.windowsBySheet.get(sheetId) ?? new Map<number, GridRow[]>();
      this.windowsBySheet.set(sheetId, windows);
      windows.set(index, window.rows);
      const grid = this.gridBySheet.get(sheetId);
      if (grid) {
        this.gridBySheet.set(sheetId, { ...grid, rowCount: window.rowCount, colCount: window.colCount, rows: this.rowsOf(windows) });
        this.emit();
      }
    } catch {
      // A failed window stays empty; the next scroll asks again.
    } finally {
      pending.delete(index);
    }
  }

  setViews(sheetId: string, views: SheetView[]): void {
    this.viewsBySheet.set(sheetId, views);
    this.emit();
  }

  invalidateSheet(sheetId: string): void {
    const had = this.gridBySheet.delete(sheetId);
    const hadV = this.viewsBySheet.delete(sheetId);
    if (had || hadV) this.emit();
  }

  async refetchIfCached(sheetId: string): Promise<void> {
    if (!this.gridBySheet.has(sheetId)) return;
    try {
      const g = await this.ds.getGrid(sheetId);
      if (this.disposed) return;
      this.storeGrid(sheetId, g);
      this.gridRevisionBySheet.set(sheetId, this.getGridRevision(sheetId) + 1);
      this.emit();
    } catch {
      // Swallow — caller (the cross-window listener) has no error path.
    }
  }

  subscribe(cb: () => void): () => void {
    this.subs.add(cb);
    return () => {
      this.subs.delete(cb);
    };
  }

  private emit(): void {
    // Snapshot to avoid re-entrant subscribe() during emit.
    for (const cb of [...this.subs]) cb();
  }

  /** Safe only when no mounted grid or resource read still owns the model. */
  canEvict(): boolean {
    return this.subs.size === 0
      && this.inFlightGrids.size === 0
      && this.inFlightViews.size === 0
      && this.inFlightColumns.size === 0
      && [...this.inFlightWindows.values()].every((pending) => pending.size === 0);
  }

  /** Grid/model values include class and host objects, so keep size unknown. */
  estimateSizeBytes(): null {
    return null;
  }

  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    if (this.unlistenChanged) {
      try {
        this.unlistenChanged();
      } catch {
        /* ignore */
      }
      this.unlistenChanged = null;
    }
    this.subs.clear();
    this.gridBySheet.clear();
    this.gridRevisionBySheet.clear();
    this.viewsBySheet.clear();
    this.columnsBySheet.clear();
    this.inFlightGrids.clear();
    this.inFlightViews.clear();
    this.inFlightColumns.clear();
    this.windowsBySheet.clear();
    this.inFlightWindows.clear();
  }
}
