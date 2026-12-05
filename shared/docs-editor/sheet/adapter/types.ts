import type { ViewQuery } from "../lib/viewConfig.js";

// Adapter contract for the spreadsheet bundle.
//
// Lifted from `apps/rightplace-core/src/hooks/useSpreadsheet.ts:130-163`. The
// UI layer talks to this interface; concrete implementations live in
// `./HostMethodAdapter.ts` (default — routes to host-registered Rust hooks via
// `ctx.methods.<verb>`) and any future swap (mock, remote, in-process TS port).
//
// Keep wire-shape compatibility with `cmd_sheet_*` JSON: every field mirrors
// the Rust serde camelCase output. Don't introduce bundle-only fields here —
// they'd break the Phase-1 host-hook adapter that round-trips raw JSON.

// ── Wire types ──────────────────────────────────────────────────────────

export interface SheetWatchStatus {
  mode?: "poll";
  fileMissing?: boolean;
}

export interface SpreadsheetMeta {
  title: string;
  schemaVersion: number;
  createdAt: number;
  updatedAt: number;
}

export interface Sheet {
  id: string;
  name: string;
  sortOrder: number;
  colCount: number;
  rowCount: number;
  createdAt: number;
  updatedAt: number;
}

/** Airtable-style field type tag. Mirrors the registry in components/typedColumns.tsx. */
export type FieldType =
  | "text"
  | "longText"
  | "number"
  | "checkbox"
  | "date"
  | "singleSelect"
  | "multiSelect";

/** Typed-columns schema row. Mirrors Rust `ColumnSchema` (serde camelCase;
 *  `field_type` is serialized as `type`). Empty list = free-form sheet. */
export interface ColumnSchema {
  id: string;
  name: string;
  type: FieldType | (string & {});
  options: unknown;
  colIndex: number;
  sortOrder: number;
  width?: number | null;
  isPrimary: boolean;
  createdAt: number;
  updatedAt: number;
}

/** Partial field update; omitted keys are unchanged. */
export interface ColumnPatch {
  name?: string;
  type?: FieldType | (string & {});
  options?: unknown;
  width?: number;
}

export interface CellValue {
  raw: string;
  display: string;
}

export interface GridRow {
  rowIndex: number;
  cells: Record<string, CellValue>;
}

export interface BorderSide {
  style?: "solid" | "dashed" | "dotted";
  width?: number;
  color?: string;
}

export interface NumberFormat {
  decimals?: number;
  separator?: boolean;
}

export interface CellStyle {
  bold?: boolean;
  italic?: boolean;
  strikethrough?: boolean;
  textColor?: string;
  bgColor?: string;
  borderTop?: BorderSide;
  borderRight?: BorderSide;
  borderBottom?: BorderSide;
  borderLeft?: BorderSide;
  numberFormat?: NumberFormat;
  dateFormat?: string;
  textAlign?: "left" | "center" | "right";
  linkUrl?: string;
  colspan?: number;
}

export interface GridData {
  rows: GridRow[];
  colWidths: (number | null)[];
  colCount: number;
  rowCount: number;
  cellStyles: Record<string, CellStyle>;
}

/** One window of rows (`SpreadsheetDataSource.getRows`). */
export interface GridWindow {
  from: number;
  rows: GridRow[];
  rowCount: number;
  colCount: number;
}

/** The worker bounds each display window and ties it to a file and journal revision. */
export interface ViewRowWindow extends GridWindow {
  revision: string;
}

export interface ViewRowOrder {
  from: number;
  rowCount: number;
  revision: string;
  rowIndices: number[];
}

export interface SheetView {
  id: string;
  sheetId: string;
  name: string;
  configJson: string;
  sortOrder: number;
  createdAt: number;
  updatedAt: number;
}

export interface ImportResult {
  rowsImported: number;
  colsCreated: number;
  /** File name, when RightPlace's own dialog chose the file. */
  sourceName?: string;
}

export type DataSourceType = "spreadsheet" | "csv";

/** Resource-level runtime config (from the resource row's `configJson`), read
 *  once at model load. `mode` drives free-form vs typed-columns rendering. */
export interface ResourceRuntimeConfig {
  mode: "free-form" | "typed";
  format: string;
  autoSave: boolean;
}

export interface DataSourceCapabilities {
  formulas: boolean;
  cellStyles: boolean;
  undo: boolean;
  redo: boolean;
  views: boolean;
  multiSheet: boolean;
}

export interface CellEdit {
  col: number;
  row: number;
  value: string;
}

export interface CellRef {
  col: number;
  row: number;
}

export interface CellStyleEdit {
  col: number;
  row: number;
  style: CellStyle;
}

export interface SheetInitResult {
  meta: SpreadsheetMeta;
  sheets: Sheet[];
  firstSheetId: string | null;
  grid: GridData | null;
  views: SheetView[];
  columns?: ColumnSchema[];
}

// ── Adapter contract ────────────────────────────────────────────────────

export interface SpreadsheetDataSource {
  /** "spreadsheet" (data.db) or "csv" (CSV files + table.db cache). */
  readonly type: DataSourceType;

  /** Capability flags surfaced to the UI for feature gating. */
  readonly capabilities: DataSourceCapabilities;

  // Lifecycle ----------------------------------------------------------------
  init(): Promise<SheetInitResult>;
  open(): Promise<SpreadsheetMeta>;
  /** Read the resource row's runtime config (mode / format / autoSave). */
  getConfig(): Promise<ResourceRuntimeConfig>;

  // Sheets -------------------------------------------------------------------
  getSheets(): Promise<Sheet[]>;
  createSheet(name: string): Promise<Sheet>;
  renameSheet(sheetId: string, name: string): Promise<void>;
  deleteSheet(sheetId: string): Promise<void>;

  // Grid ---------------------------------------------------------------------
  getGrid(sheetId: string): Promise<GridData>;
  /** Rows `from..from+count` only (Docs CSV sheets: the grid loads by window;
   *  `getGrid` then returns the first window with the full `rowCount`). */
  getRows?(sheetId: string, from: number, count: number): Promise<GridWindow>;
  getViewRows?(sheetId: string, from: number, count: number, view: ViewQuery): Promise<ViewRowWindow>;
  getViewOrder?(sheetId: string, from: number, count: number, view: ViewQuery): Promise<ViewRowOrder>;
  setCell(sheetId: string, col: number, row: number, value: string): Promise<void>;
  setCellsBatch(sheetId: string, edits: CellEdit[]): Promise<void>;
  clearCells(sheetId: string, cells: CellRef[]): Promise<void>;

  // Structural ---------------------------------------------------------------
  resizeGrid(sheetId: string, colCount: number, rowCount: number): Promise<void>;
  setColWidth(sheetId: string, col: number, width: number): Promise<void>;
  insertRows(sheetId: string, atRow: number, count: number): Promise<void>;
  deleteRows(sheetId: string, fromRow: number, count: number): Promise<void>;
  insertCols(sheetId: string, atCol: number, count: number): Promise<void>;
  deleteCols(sheetId: string, fromCol: number, count: number): Promise<void>;

  // Styles -------------------------------------------------------------------
  setCellsStyleBatch(sheetId: string, edits: CellStyleEdit[]): Promise<void>;

  // History ------------------------------------------------------------------
  undo(sheetId: string): Promise<boolean>;
  redo(sheetId: string): Promise<boolean>;

  // Views --------------------------------------------------------------------
  getViews(sheetId: string): Promise<SheetView[]>;
  saveView(
    sheetId: string,
    name: string,
    configJson: string,
    id?: string,
  ): Promise<SheetView>;
  deleteView(viewId: string): Promise<void>;

  // CSV ----------------------------------------------------------------------
  /** A null filePath asks RightPlace to show its own file dialog; null
   *  result means the user cancelled it. */
  importCsv(sheetId: string, filePath: string | null, hasHeader: boolean): Promise<ImportResult | null>;
  exportCsv(sheetId: string, filePath: string | null): Promise<{ savedTo?: string } | null>;
  importCsvText(sheetId: string, csvText: string, hasHeader: boolean): Promise<ImportResult>;
  exportCsvText(sheetId: string): Promise<string>;
  exportCsvBlob?(sheetId: string): Promise<Blob>;
  importFile(filePath: string | null, sheetName: string): Promise<Sheet | null>;
  exportSheet(sheetId: string, filePath: string | null): Promise<{ savedTo?: string } | null>;

  // Typed column metadata ----------------------------------------------------
  getColumns(sheetId: string): Promise<ColumnSchema[]>;
  configureColumn?(sheetId: string, col: number, patch: ColumnPatch | null): Promise<void>;
  addColumn(
    sheetId: string,
    def: { name: string; type: FieldType | (string & {}); options?: unknown },
  ): Promise<ColumnSchema>;
  updateColumn(
    sheetId: string,
    fieldId: string,
    patch: ColumnPatch,
  ): Promise<ColumnSchema>;
  deleteColumn(sheetId: string, fieldId: string): Promise<void>;
  reorderColumns(sheetId: string, orderedFieldIds: string[]): Promise<void>;

  // CSV-mode sync ------------------------------------------------------------
  flush(): Promise<void>;
  watchStart(): Promise<SheetWatchStatus | null>;
  watchStop(): Promise<void>;
}
