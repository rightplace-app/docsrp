// Column widths of a CSV sheet whose formatting is OFF. With formatting off the user's file and its
// layout file are not touched (owner rule), so a dragged column width cannot go into the layout; it is
// remembered as this device's view state only (ctx.sdk.viewState, rule 14: no localStorage), keyed by the
// file, and applied again when the sheet is opened. With formatting on the layout holds the widths as before.

import type { AppletCtx } from "@rightplace/applet-sdk/v2";

export type ColWidths = Record<number, number>;

export const COL_WIDTHS_KEY_PREFIX = "csv:colWidths:";

export function colWidthsKey(filePath: string): string {
  return `${COL_WIDTHS_KEY_PREFIX}${filePath}`;
}

/** The sheet page's pseudo resource id of a Docs file is `docs:<path>`; anything else is not a Docs file. */
export function docsFileOf(resourceId: string): string | null {
  return resourceId.startsWith("docs:") ? resourceId.slice(5) : null;
}

/**
 * Where a dragged column width goes: "device" for a Docs file whose formatting is off (nothing is written to the
 * file or its layout), "layout" otherwise (the layout holds the widths, as before).
 */
export function columnWidthTarget(deviceFile: string | null, formattingOn: boolean): "device" | "layout" {
  return deviceFile && !formattingOn ? "device" : "layout";
}

/** The widths after dragging `col` to `width` pixels. */
export function withColumnWidth(widths: ColWidths, col: number, width: number): ColWidths {
  return { ...widths, [col]: Math.round(width) };
}

/** Keeps only sane entries (column index, width in pixels) of whatever was stored. */
export function cleanColWidths(value: unknown): ColWidths {
  const out: ColWidths = {};
  if (!value || typeof value !== "object") return out;
  for (const [key, width] of Object.entries(value as Record<string, unknown>)) {
    const col = Number(key);
    if (Number.isInteger(col) && col >= 0 && typeof width === "number" && Number.isFinite(width) && width > 0 && width < 10_000) out[col] = Math.round(width);
  }
  return out;
}

export async function loadDeviceColWidths(ctx: Pick<AppletCtx, "sdk">, filePath: string): Promise<ColWidths> {
  try {
    return cleanColWidths(await ctx.sdk?.viewState?.get(colWidthsKey(filePath)));
  } catch {
    return {};
  }
}

/** Never throws: a width that cannot be remembered is not worth an error message. */
export async function saveDeviceColWidths(ctx: Pick<AppletCtx, "sdk">, filePath: string, widths: ColWidths): Promise<void> {
  try {
    await ctx.sdk?.viewState?.set(colWidthsKey(filePath), widths);
  } catch (error) {
    console.warn("[docs] remembering the column width failed", error instanceof Error ? error.message : String(error));
  }
}
