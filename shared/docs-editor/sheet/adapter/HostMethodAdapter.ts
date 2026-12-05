// HostMethodAdapter — default `SpreadsheetDataSource` implementation.
//
// Routes every method to the host-registered Rust hooks declared in
// `applet.json::hooks.fromHost[]`. Bundle's `mount(container, ctx)` receives
// `ctx.methods`, a Proxy that resolves `<verb>` → fully qualified
// `spreadsheet.<verb>` and forwards through `cmd_method_invoke_devtool` to the
// `Handler::Rust` closure registered in
// `apps/rightplace-core/src-tauri/src/hooks/spreadsheet.rs`.
//
// Engine logic (formula eval, undo/redo, dual backend, CSV watcher) stays
// in Rust unchanged — this adapter is a thin transport layer.

import type { AppletCtx } from "@rightplace/applet-sdk/v2";
import type {
  GridWindow,
  CellEdit,
  CellRef,
  CellStyleEdit,
  ColumnPatch,
  ColumnSchema,
  DataSourceCapabilities,
  DataSourceType,
  GridData,
  ImportResult,
  ResourceRuntimeConfig,
  Sheet,
  SheetInitResult,
  SheetView,
  SheetWatchStatus,
  SpreadsheetDataSource,
  SpreadsheetMeta,
} from "./types.js";

// `ctx.methods.<verb>(params)` returns Promise<unknown>. Cast to the concrete
// shape at each call site — one-line wrappers keep this honest.
type HookFn = (params: unknown) => Promise<unknown>;
type MethodsProxy = Record<string, HookFn>;

export interface HostMethodAdapterOptions {
  ctx: Pick<AppletCtx, "methods">;
  resourceId: string;
  /**
   * Initial capabilities. Override when the resource is known to be CSV mode
   * before `init()` resolves; otherwise the adapter assumes full DB-mode
   * capabilities and corrects after the first `init` / `getCapabilities`.
   */
  type?: DataSourceType;
}

/** Hooks that never change the working copy, so they need no CSV flush. */
const CSV_READ_HOOKS = new Set([
  "init", "open", "bootstrap", "getConfig", "getCapabilities", "listSheets", "getGrid", "getRows", "getViews",
  "getColumns", "flush", "watchStart", "watchStop", "exportCsv", "exportCsvText", "fromHost",
]);

export class HostMethodAdapter implements SpreadsheetDataSource {
  type: DataSourceType;
  capabilities: DataSourceCapabilities = {
    formulas: true,
    cellStyles: true,
    undo: true,
    redo: true,
    views: true,
    multiSheet: true,
  };

  private readonly hooks: MethodsProxy;
  private readonly rawHooks: MethodsProxy;
  private readonly resourceId: string;
  private csvFlushTimer: ReturnType<typeof setTimeout> | undefined;
  /** CSV-format storage, learned from the Resource config on load. */
  private csvFiles = false;

  constructor(opts: HostMethodAdapterOptions) {
    const hooks = opts.ctx.methods as unknown as MethodsProxy;
    if (!hooks || typeof (hooks as object) !== "object") {
      throw new Error("HostMethodAdapter: ctx.methods unavailable");
    }
    this.rawHooks = hooks;
    // In CSV mode edits land in the working database; the CSV files are
    // written on flush. Flush shortly after any change settles so the files
    // stay current: a browser tab can close without ever unmounting.
    this.hooks = new Proxy(hooks, {
      get: (target, prop) => {
        const hook = (target as Record<string | symbol, unknown>)[prop];
        if (typeof prop !== "string" || typeof hook !== "function" || CSV_READ_HOOKS.has(prop)) return hook;
        return async (...args: unknown[]) => {
          const result = await (hook as (...a: unknown[]) => Promise<unknown>)(...args);
          this.scheduleCsvFlush();
          return result;
        };
      },
    }) as MethodsProxy;
    this.resourceId = opts.resourceId;
    this.type = opts.type ?? "spreadsheet";
  }

  private scheduleCsvFlush(): void {
    if (!this.csvFiles && this.type !== "csv") return;
    if (this.csvFlushTimer) clearTimeout(this.csvFlushTimer);
    this.csvFlushTimer = setTimeout(() => {
      this.csvFlushTimer = undefined;
      void this.flush().catch(() => {});
    }, 1500);
  }

  // Lifecycle ----------------------------------------------------------------
  async init(): Promise<SheetInitResult> {
    return (await this.hooks.init({ resourceId: this.resourceId })) as SheetInitResult;
  }
  async open(): Promise<SpreadsheetMeta> {
    return (await this.hooks.open({ resourceId: this.resourceId })) as SpreadsheetMeta;
  }
  async getConfig(): Promise<ResourceRuntimeConfig> {
    const config = (await this.hooks.getConfig({
      resourceId: this.resourceId,
    })) as ResourceRuntimeConfig;
    this.csvFiles = config?.format === "csv";
    return config;
  }

  // Sheets -------------------------------------------------------------------
  async getSheets(): Promise<Sheet[]> {
    return (await this.hooks.listSheets({ resourceId: this.resourceId })) as Sheet[];
  }
  async createSheet(name: string): Promise<Sheet> {
    return (await this.hooks.createSheet({ resourceId: this.resourceId, name })) as Sheet;
  }
  async renameSheet(sheetId: string, name: string): Promise<void> {
    await this.hooks.renameSheet({ resourceId: this.resourceId, sheetId, name });
  }
  async deleteSheet(sheetId: string): Promise<void> {
    await this.hooks.deleteSheet({ resourceId: this.resourceId, sheetId });
  }

  // Grid ---------------------------------------------------------------------
  async getGrid(sheetId: string): Promise<GridData> {
    return (await this.hooks.getGrid({ resourceId: this.resourceId, sheetId })) as GridData;
  }
  /** Present only when the host answers `getRows` (Docs CSV sheets). */
  getRows?: (sheetId: string, from: number, count: number) => Promise<GridWindow>;
  async setCell(sheetId: string, col: number, row: number, value: string): Promise<void> {
    await this.hooks.setCell({ resourceId: this.resourceId, sheetId, col, row, value });
  }
  async setCellsBatch(sheetId: string, edits: CellEdit[]): Promise<void> {
    await this.hooks.setCellsBatch({ resourceId: this.resourceId, sheetId, edits });
  }
  async clearCells(sheetId: string, cells: CellRef[]): Promise<void> {
    await this.hooks.clearCells({ resourceId: this.resourceId, sheetId, cells });
  }

  // Structural ---------------------------------------------------------------
  async resizeGrid(sheetId: string, colCount: number, rowCount: number): Promise<void> {
    await this.hooks.resizeGrid({ resourceId: this.resourceId, sheetId, colCount, rowCount });
  }
  async setColWidth(sheetId: string, col: number, width: number): Promise<void> {
    await this.hooks.setColWidth({ resourceId: this.resourceId, sheetId, col, width });
  }
  async insertRows(sheetId: string, atRow: number, count: number): Promise<void> {
    await this.hooks.insertRows({ resourceId: this.resourceId, sheetId, atRow, count });
  }
  async deleteRows(sheetId: string, fromRow: number, count: number): Promise<void> {
    await this.hooks.deleteRows({ resourceId: this.resourceId, sheetId, fromRow, count });
  }
  async insertCols(sheetId: string, atCol: number, count: number): Promise<void> {
    await this.hooks.insertCols({ resourceId: this.resourceId, sheetId, atCol, count });
  }
  async deleteCols(sheetId: string, fromCol: number, count: number): Promise<void> {
    await this.hooks.deleteCols({ resourceId: this.resourceId, sheetId, fromCol, count });
  }

  // Styles -------------------------------------------------------------------
  async setCellsStyleBatch(sheetId: string, edits: CellStyleEdit[]): Promise<void> {
    await this.hooks.setCellsStyleBatch({ resourceId: this.resourceId, sheetId, edits });
  }

  // History ------------------------------------------------------------------
  async undo(sheetId: string): Promise<boolean> {
    return (await this.hooks.undo({ resourceId: this.resourceId, sheetId })) as boolean;
  }
  async redo(sheetId: string): Promise<boolean> {
    return (await this.hooks.redo({ resourceId: this.resourceId, sheetId })) as boolean;
  }

  // Views --------------------------------------------------------------------
  async getViews(sheetId: string): Promise<SheetView[]> {
    return (await this.hooks.getViews({ resourceId: this.resourceId, sheetId })) as SheetView[];
  }
  async saveView(
    sheetId: string,
    name: string,
    configJson: string,
    id?: string,
  ): Promise<SheetView> {
    return (await this.hooks.saveView({
      resourceId: this.resourceId,
      sheetId,
      name,
      configJson,
      id: id ?? null,
    })) as SheetView;
  }
  async deleteView(viewId: string): Promise<void> {
    await this.hooks.deleteView({ resourceId: this.resourceId, viewId });
  }

  // CSV ----------------------------------------------------------------------
  // A null filePath asks the method to show RightPlace's own file dialog.
  // Only the isolated worker can; otherwise it fails with
  // `file_path_required` and the page uses its own dialog instead.
  async importCsv(sheetId: string, filePath: string | null, hasHeader: boolean): Promise<ImportResult | null> {
    return (await this.hooks.importCsv({
      resourceId: this.resourceId,
      sheetId,
      ...(filePath ? { filePath } : {}),
      hasHeader,
    })) as ImportResult | null;
  }
  async exportCsv(sheetId: string, filePath: string | null): Promise<{ savedTo?: string } | null> {
    return (await this.hooks.exportCsv({
      resourceId: this.resourceId,
      sheetId,
      ...(filePath ? { filePath } : {}),
    })) as { savedTo?: string } | null;
  }
  /** CSV content carried in the call, for hosts without a readable file
   *  (a browser tab). */
  async importCsvText(sheetId: string, csvText: string, hasHeader: boolean): Promise<ImportResult> {
    return (await this.hooks.importCsvText({
      resourceId: this.resourceId,
      sheetId,
      csvText,
      hasHeader,
    })) as ImportResult;
  }
  async exportCsvBlob(sheetId: string): Promise<Blob> {
    return (await this.rawHooks.exportCsvBlob({ resourceId: this.resourceId, sheetId })) as Blob;
  }
  async exportCsvText(sheetId: string): Promise<string> {
    const result = (await this.hooks.exportCsvText({ resourceId: this.resourceId, sheetId })) as { csv?: string };
    return String(result?.csv ?? "");
  }
  async importFile(filePath: string | null, sheetName: string): Promise<Sheet | null> {
    if (!filePath) {
      // Ask first, so a worker without RightPlace's dialog never creates a
      // sheet it would have to delete again.
      const capabilities = (await this.hooks.getCapabilities({ resourceId: this.resourceId })) as { hostFileDialogs?: boolean } | null;
      if (!capabilities?.hostFileDialogs) {
        throw Object.assign(new Error("file_path_required: choose the CSV file first"), { code: "file_path_required" });
      }
    }
    const sheet = (await this.hooks.createSheet({
      resourceId: this.resourceId,
      name: sheetName,
    })) as Sheet;
    let result: ImportResult | null;
    try {
      result = await this.importCsv(sheet.id, filePath, false);
    } catch (error) {
      await this.hooks.deleteSheet({ resourceId: this.resourceId, sheetId: sheet.id }).catch(() => undefined);
      throw error;
    }
    if (!result) {
      // The user cancelled RightPlace's file dialog.
      await this.hooks.deleteSheet({ resourceId: this.resourceId, sheetId: sheet.id });
      return null;
    }
    const sourceName = filePath ? null : result.sourceName?.replace(/\.(csv|tsv|txt)$/i, "");
    if (sourceName && sourceName !== sheetName) {
      await this.hooks.renameSheet({ resourceId: this.resourceId, sheetId: sheet.id, name: sourceName });
      return { ...sheet, name: sourceName };
    }
    return sheet;
  }
  async exportSheet(sheetId: string, filePath: string | null): Promise<{ savedTo?: string } | null> {
    return this.exportCsv(sheetId, filePath);
  }

  // Typed columns ------------------------------------------------------------
  async getColumns(sheetId: string): Promise<ColumnSchema[]> {
    return (await this.hooks.getColumns({
      resourceId: this.resourceId,
      sheetId,
    })) as ColumnSchema[];
  }
  async configureColumn(sheetId: string, col: number, patch: ColumnPatch | null): Promise<void> {
    // Unlike buffered cell edits, this command commits the layout before replying.
    await this.rawHooks.configureColumn({ resourceId: this.resourceId, sheetId, col, patch });
  }
  async addColumn(
    sheetId: string,
    def: { name: string; type: string; options?: unknown },
  ): Promise<ColumnSchema> {
    return (await this.hooks.addColumn({
      resourceId: this.resourceId,
      sheetId,
      name: def.name,
      fieldType: def.type,
      options: def.options,
    })) as ColumnSchema;
  }
  async updateColumn(
    sheetId: string,
    fieldId: string,
    patch: ColumnPatch,
  ): Promise<ColumnSchema> {
    return (await this.hooks.updateColumn({
      resourceId: this.resourceId,
      sheetId,
      fieldId,
      patch,
    })) as ColumnSchema;
  }
  async deleteColumn(sheetId: string, fieldId: string): Promise<void> {
    await this.hooks.deleteColumn({ resourceId: this.resourceId, sheetId, fieldId });
  }
  async reorderColumns(sheetId: string, orderedFieldIds: string[]): Promise<void> {
    await this.hooks.reorderColumns({
      resourceId: this.resourceId,
      sheetId,
      orderedFieldIds,
    });
  }

  // CSV-mode sync ------------------------------------------------------------
  async flush(): Promise<void> {
    if (this.csvFlushTimer) {
      clearTimeout(this.csvFlushTimer);
      this.csvFlushTimer = undefined;
    }
    await this.rawHooks.flush({ resourceId: this.resourceId });
  }
  /** `{ mode: "poll" }` when the worker cannot watch files and the caller
   *  should call again to pick up external CSV edits. */
  async watchStart(): Promise<SheetWatchStatus | null> {
    return (await this.hooks.watchStart({ resourceId: this.resourceId })) as SheetWatchStatus | null;
  }
  async watchStop(): Promise<void> {
    await this.hooks.watchStop({ resourceId: this.resourceId });
  }
}
