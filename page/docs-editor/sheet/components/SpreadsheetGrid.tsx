// SmartTable mount for the spreadsheet grid. Memoized internally so the
// parent's toolbar/popover renders don't cascade into the grid.

import type { CSSProperties, ReactNode } from "react";
import { useContext, useMemo } from "react";
import { SmartTable, type ColumnDef, type PasteCellStyle } from "@rightplace/smart-table";
import type { ContextMenuItem } from "@rightplace/ui";
import type { GridRow } from "../adapter/index.js";
import type { PersistedRange } from "../state/atoms.js";
import type { PreparedSpreadsheetUiEngine } from "@rightplace/smart-table";
import { useAppletVisibility } from "@rightplace/applet-sdk/v2";
import { LiveSheetFile } from "../../live/use-live-file.js";
import { useLiveSheet } from "../../live/sheet-live.js";
import "./spreadsheet-grid.css";

export const DOCS_SHEET_ROW_HEIGHT = 28;

export interface SpreadsheetGridInitialProps {
  scrollTop: number;
  scrollLeft: number;
  range: PersistedRange | null;
}

export interface SpreadsheetGridProps {
  preparedEngine?: PreparedSpreadsheetUiEngine;
  activeSheetId: string | null;
  data: GridRow[];
  columns: ColumnDef<GridRow>[];
  loading: boolean;
  editable: boolean;
  /** The grid shows the file's own row order and may be edited: fill handle and formula editor. */
  physicalView: boolean;
  autoSave: boolean;
  resetChangesKey: number;
  initialProps: SpreadsheetGridInitialProps;
  frozenRowCount: number;
  setFrozenRowCount: (n: number) => void;
  onCellEdit: (rowKey: string, columnId: string, value: unknown) => void;
  onPasteCells: (cells: { rowKey: string; columnId: string; value: string; style?: PasteCellStyle }[]) => { rowKey: string; columnId: string; value: unknown }[] | void;
  onChanges: (changes: { rowKey: string; columnId: string; oldValue: unknown; newValue: unknown; timestamp: number }[]) => void;
  onColumnResize: (columnId: string, width: number) => void;
  onCellRangeChange: (range: { minRow: number; maxRow: number; minCol: number; maxCol: number; columnIds: string[] } | null) => void;
  onScrollChange: (scrollTop: number, scrollLeft: number) => void;
  getCellStyle: (rowKey: string, colId: string) => CSSProperties | undefined;
  getCellBgColor: (rowKey: string, colId: string) => string | undefined;
  getCellBorderStyle: (rowKey: string, colId: string) => CSSProperties | undefined;
  getCellMerge: (rowKey: string, colId: string) => number | undefined;
  contextMenuExtra?: (ctx: { rowKey: string | null; columnId: string; selectedKeys: Set<string> }) => ContextMenuItem[];
  /** Typed-columns mode: allow header drag-reorder. */
  reorderable?: boolean;
  onColumnReorder?: (columnIds: string[]) => void;
  /** Typed-columns mode: expandable rows + per-record detail panel. */
  expandable?: boolean;
  renderDetailPanel?: (row: GridRow) => ReactNode;
  /** Typed-columns mode: extra items for a column header's right-click menu. */
  headerContextMenuExtra?: (columnId: string) => ContextMenuItem[];
}

export default function SpreadsheetGrid(props: SpreadsheetGridProps) {
  const isActive = useAppletVisibility() === "visible";
  // The others who have this sheet open: their cells, and what they type.
  const live = useLiveSheet(useContext(LiveSheetFile));
  const PreparedSmartTable = props.preparedEngine?.SmartTable ?? SmartTable;
  // Memoize the rendered SmartTable so toolbar-only state changes don't
  // cascade into the grid render path.
  const element = useMemo(
    () => (
      <PreparedSmartTable<GridRow>
        key={props.activeSheetId ?? "none"}
        data={props.data}
        columns={props.columns}
        rowKey="rowIndex"
        editable={props.editable}
        onCellEdit={props.onCellEdit}
        onPasteCells={props.onPasteCells}
        trackChanges={!props.autoSave}
        resetChangesKey={props.resetChangesKey}
        onChanges={props.onChanges}
        resizable
        fitParent
        virtualized
        showToolbar={false}
        showFooter={false}
        borderless={false}
        rowHeight={DOCS_SHEET_ROW_HEIGHT}
        spreadsheetMode
        enableFillHandle={props.physicalView}
        enableFormulaEditor={props.physicalView}
        showFormulaBar
        reorderable={props.reorderable}
        onColumnReorder={props.onColumnReorder}
        expandable={props.expandable}
        renderDetailPanel={props.renderDetailPanel}
        headerContextMenuExtra={props.headerContextMenuExtra}
        onColumnResize={props.onColumnResize}
        getCellStyle={props.getCellStyle}
        getCellBgColor={props.getCellBgColor}
        getCellBorderStyle={props.getCellBorderStyle}
        getCellMerge={props.getCellMerge}
        onCellRangeChange={props.onCellRangeChange}
        onScrollChange={props.onScrollChange}
        initialScrollTop={props.initialProps.scrollTop}
        initialScrollLeft={props.initialProps.scrollLeft}
        initialActiveRange={props.initialProps.range}
        isActive={isActive}
        frozenRowCount={props.frozenRowCount}
        onFrozenRowCountChange={props.setFrozenRowCount}
        contextMenuExtra={props.contextMenuExtra}
        loading={props.loading}
        onPresenceChange={live?.onPresenceChange}
        onEditPreview={live?.onEditPreview}
        peerPresence={live?.peerPresence}
        peerEdits={live?.peerEdits}
        className="docs-spreadsheet-grid__table"
      />
    ),
    [
      props.activeSheetId,
      isActive,
      PreparedSmartTable,
      props.data,
      props.columns,
      props.autoSave,
      props.resetChangesKey,
      props.frozenRowCount,
      props.initialProps,
      props.loading,
      props.editable,
      props.physicalView,
      props.onCellEdit,
      props.onPasteCells,
      props.onChanges,
      props.onColumnResize,
      props.onCellRangeChange,
      props.onScrollChange,
      props.getCellStyle,
      props.getCellBgColor,
      props.getCellBorderStyle,
      props.getCellMerge,
      props.setFrozenRowCount,
      props.contextMenuExtra,
      props.reorderable,
      props.onColumnReorder,
      props.expandable,
      props.renderDetailPanel,
      props.headerContextMenuExtra,
      live?.onPresenceChange,
      live?.onEditPreview,
      live?.peerPresence,
      live?.peerEdits,
    ],
  );

  return element;
}
