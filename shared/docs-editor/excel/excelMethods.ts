// shared/docs-editor/excel/excelMethods.ts
//
// Silent method resolver for the Excel viewer. Mirrors docx/lib/docxMethods.ts:
// the default `ctx.methods` proxy dispatches a global `applet-method-error`
// event on every rejection (→ AppletMethodErrorBridge toast) that a local
// try/catch cannot suppress. The Excel panel fires READ probes from effects
// that legitimately reject (file deleted mid-view, a workbook that isn't in the
// running binary's command set yet), so it routes through
// `cmd_method_invoke_devtool` directly — the caller renders its own state.

import type { AppletCtx } from "@rightplace/applet-sdk/v2";
import { hostInvoke } from "@rightplace/applet-host-compat/host-invoke";

type Method = (p: unknown) => Promise<unknown>;
type Methods = Record<string, Method>;

export function resolveExcelMethods(ctx: AppletCtx): Methods {
  const c = ctx as unknown as { resourceId?: string };
  const resourceId = c.resourceId ?? "";
  return new Proxy({} as Methods, {
    get(_t, prop: string | symbol): Method | undefined {
      if (typeof prop !== "string") return undefined;
      return (params: unknown) =>
        hostInvoke("cmd_method_invoke_devtool", {
          name: prop,
          resourceId,
          paneId: null,
          params: params ?? {},
        });
    },
  });
}

// ── Wire payload types (camelCase, from cmd_excel_*) ────────────────────

export interface ExcelSheetInfo {
  index: number;
  name: string;
  hidden: boolean;
}

export interface ExcelWorkbookInfo {
  ok: true;
  format: string;
  sheets: ExcelSheetInfo[];
}

/** A resolved cellXf. Native CellStyle fields are flattened onto the object. */
export interface ExcelResolvedStyle {
  id: number;
  numFmt?: string;
  isDate?: boolean;
  bold?: boolean;
  italic?: boolean;
  strikethrough?: boolean;
  textColor?: string;
  bgColor?: string;
  textAlign?: "left" | "center" | "right";
  colspan?: number;
  linkUrl?: string;
}

export interface ExcelMerge {
  r0: number;
  c0: number;
  r1: number;
  c1: number;
}

export interface ExcelSheetMeta {
  ok: true;
  rows: number;
  cols: number;
  styles: ExcelResolvedStyle[];
  merges: ExcelMerge[];
  colWidths: { c: number; width: number }[];
  rowHeights: { r: number; height: number }[];
  hyperlinks: { r: number; c: number; url: string }[];
}

export interface ExcelCell {
  t: string; // "s" | "n" | "b" | "d" | "e" | "z"
  v?: string | number | boolean | null;
  d?: string;
  f?: string;
  s?: number;
}

export interface ExcelRange {
  ok: true;
  rows: ExcelCell[][];
}

/** Display string for one cell (dates show their ISO form, numbers as-is). */
export function cellDisplay(cell: ExcelCell | undefined): string {
  if (!cell) return "";
  if (cell.t === "z") return "";
  if (cell.t === "d") return cell.d ?? String(cell.v ?? "");
  if (cell.v === null || cell.v === undefined) return "";
  return String(cell.v);
}

/** Spreadsheet column letters: 0→A, 25→Z, 26→AA. */
export function columnLetter(index: number): string {
  let n = index;
  let out = "";
  do {
    out = String.fromCharCode(65 + (n % 26)) + out;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return out;
}
