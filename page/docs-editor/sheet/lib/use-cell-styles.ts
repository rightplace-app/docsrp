// Cell-style readers extracted from SpreadsheetPage.tsx. These are
// SmartTable's getCellStyle / getCellBgColor / getCellBorderStyle /
// getCellMerge callbacks. Pure-ish closures over the displayGrid +
// rowIndexMap inputs.

import type * as React from "react";
import { useCallback } from "react";
import type { BorderSide, GridData, GridRow } from "../adapter/index.js";
import { ROW_NUM_COL, isDateLike, isNumericValue, letterToCol } from "./cell-utils.js";

export interface UseCellStylesArgs {
  displayGrid: GridData | null | undefined;
  rowIndexMap: Map<number, GridRow>;
}

export function useCellStyles({ displayGrid, rowIndexMap }: UseCellStylesArgs) {
  const getCellStyle = useCallback(
    (rowKey: string, colId: string): React.CSSProperties | undefined => {
      if (colId === ROW_NUM_COL) return undefined;
      const colIndex = letterToCol(colId);
      if (colIndex == null) return undefined;
      const rowIdx = parseInt(rowKey);
      const style = displayGrid?.cellStyles[`${colIndex}:${rowIdx}`];
      const css: React.CSSProperties = {};

      const rowData = rowIndexMap.get(rowIdx);
      if (rowData) {
        const cellVal =
          rowData.cells[colId]?.display ?? rowData.cells[colId]?.raw ?? "";
        if (cellVal && (isNumericValue(cellVal) || isDateLike(cellVal))) {
          css.textAlign = "right";
        }
      }

      if (style?.textAlign) css.textAlign = style.textAlign;

      if (style?.bold) css.fontWeight = "bold";
      if (style?.italic) {
        css.fontStyle = "italic";
        css.fontSynthesis = "style";
      }
      if (style?.strikethrough) css.textDecorationLine = "line-through";
      if (style?.textColor) css.color = style.textColor;
      if (Object.keys(css).length === 0) return undefined;
      return css;
    },
    [displayGrid, rowIndexMap],
  );

  const getCellBgColor = useCallback(
    (rowKey: string, colId: string): string | undefined => {
      if (colId === ROW_NUM_COL) return undefined;
      const colIndex = letterToCol(colId);
      if (colIndex == null) return undefined;
      const style = displayGrid?.cellStyles[`${colIndex}:${parseInt(rowKey)}`];
      return style?.bgColor || undefined;
    },
    [displayGrid],
  );

  const getCellBorderStyle = useCallback(
    (rowKey: string, colId: string): React.CSSProperties | undefined => {
      if (colId === ROW_NUM_COL) return undefined;
      const colIndex = letterToCol(colId);
      if (colIndex == null) return undefined;
      const style = displayGrid?.cellStyles[`${colIndex}:${parseInt(rowKey)}`];
      if (!style) return undefined;

      const css: React.CSSProperties = {};
      const fmt = (b: BorderSide) =>
        `${b.width ?? 1}px ${b.style ?? "solid"} ${b.color ?? "#000000"}`;
      if (style.borderTop) css.borderTop = fmt(style.borderTop);
      if (style.borderRight) css.borderRight = fmt(style.borderRight);
      if (style.borderBottom) css.borderBottom = fmt(style.borderBottom);
      if (style.borderLeft) css.borderLeft = fmt(style.borderLeft);
      if (Object.keys(css).length === 0) return undefined;
      return css;
    },
    [displayGrid],
  );

  const getCellMerge = useCallback(
    (rowKey: string, colId: string): number | undefined => {
      if (colId === ROW_NUM_COL) return undefined;
      const colIndex = letterToCol(colId);
      if (colIndex == null) return undefined;
      const style = displayGrid?.cellStyles[`${colIndex}:${parseInt(rowKey)}`];
      return style?.colspan ?? undefined;
    },
    [displayGrid],
  );

  return { getCellStyle, getCellBgColor, getCellBorderStyle, getCellMerge };
}
