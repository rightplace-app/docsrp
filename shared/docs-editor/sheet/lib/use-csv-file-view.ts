import { useCallback, useEffect, useMemo, useState } from "react";
import type { GridRow, ViewRowOrder, ViewRowWindow } from "../adapter/types.js";
import type { ViewConfig, ViewQuery } from "./viewConfig.js";

const ORDER_PAGE = 200_000;
const VIEW_PAGE = 200;
const VIEW_PREFETCH = 100;

interface CsvFileViewOptions {
  sheetId: string | null;
  config: ViewConfig;
  sourceRevision: number;
  loadOrder: (from: number, count: number, view: ViewQuery) => Promise<ViewRowOrder>;
  loadRows: (from: number, count: number, view: ViewQuery) => Promise<ViewRowWindow>;
}

interface OrderSnapshot {
  queryKey: string;
  key: string;
  revision: string;
  rowIndices: number[];
}

interface RowsSnapshot {
  order: OrderSnapshot;
  from: number;
  rows: Map<number, GridRow>;
}

const EMPTY_ROWS = new Map<number, GridRow>();

export function useCsvFileView({ sheetId, config, sourceRevision, loadOrder, loadRows }: CsvFileViewOptions) {
  const queryText = JSON.stringify({ sorts: config.sorts, filters: config.filters });
  const query = useMemo(() => JSON.parse(queryText) as ViewQuery, [queryText]);
  const active = !!sheetId && (query.sorts.length > 0 || query.filters.length > 0);
  const [attempt, setAttempt] = useState(0);
  const queryKey = JSON.stringify([sheetId, queryText]);
  const key = JSON.stringify([queryKey, sourceRevision, attempt]);
  const [orderSnapshot, setOrder] = useState<OrderSnapshot>();
  const [rowsSnapshot, setRows] = useState<RowsSnapshot>();
  const [error, setError] = useState<{ key: string; message: string }>();
  const [viewportPage, setViewportPage] = useState(0);
  const order = active && orderSnapshot?.key === key ? orderSnapshot : undefined;
  const displayedOrder = active && orderSnapshot?.queryKey === queryKey ? orderSnapshot : undefined;
  const rows = rowsSnapshot?.order === order ? rowsSnapshot : undefined;
  const displayedRows = rowsSnapshot?.order === displayedOrder ? rowsSnapshot : undefined;
  const failure = active && error?.key === key ? error.message : undefined;

  const showRows = useCallback((firstVisibleRow: number) => {
    setViewportPage(Math.max(0, Math.floor(firstVisibleRow / VIEW_PAGE)));
  }, []);

  const retry = useCallback(() => setAttempt((count) => count + 1), []);

  useEffect(() => {
    if (!active) return;
    let current = true;
    const load = async () => {
      const rowIndices: number[] = [];
      let first: ViewRowOrder | undefined;
      do {
        const from = rowIndices.length;
        const page = await loadOrder(from, ORDER_PAGE, query);
        if (!current) return;
        first ??= page;
        if (page.revision !== first.revision || page.rowCount !== first.rowCount) {
          throw new Error("The CSV changed while its view was loading.");
        }
        if (page.from !== from || from + page.rowIndices.length > first.rowCount
          || (page.rowIndices.length === 0 && from < first.rowCount)) {
          throw new Error("The CSV returned an incomplete row order.");
        }
        for (const row of page.rowIndices) rowIndices.push(row);
      } while (rowIndices.length < first.rowCount);
      setOrder({ key, queryKey, revision: first.revision, rowIndices });
    };
    void load().catch((reason) => {
      if (current) setError({ key, message: reason instanceof Error ? reason.message : String(reason) });
    });
    return () => { current = false; };
  }, [active, key, loadOrder, query, queryKey]);

  const rowCount = order?.rowIndices.length ?? 0;
  const lastPage = Math.max(0, Math.ceil(rowCount / VIEW_PAGE) - 1);
  const from = Math.min(viewportPage, lastPage) * VIEW_PAGE;
  const to = Math.min(rowCount, from + VIEW_PAGE + VIEW_PREFETCH);
  const visibleReady = !!order && (rowCount === 0 || rows?.from === from);

  useEffect(() => {
    if (!order || rowCount === 0) return;
    let current = true;
    const load = async () => {
      const loaded = new Map<number, GridRow>();
      for (let offset = from; offset < to;) {
        const window = await loadRows(offset, to - offset, query);
        if (!current) return;
        if (window.revision !== order.revision || window.rowCount !== rowCount) {
          throw new Error("The CSV changed while its view was loading.");
        }
        if (window.from !== offset || window.rows.length === 0 || offset + window.rows.length > to) {
          throw new Error("The CSV returned an incomplete view window.");
        }
        for (const row of window.rows) {
          if (row.rowIndex !== order.rowIndices[offset++]) {
            throw new Error("The CSV returned a row outside its view order.");
          }
          loaded.set(row.rowIndex, row);
        }
      }
      setRows({ order, from, rows: loaded });
    };
    void load().catch((reason) => {
      if (current) setError({ key, message: reason instanceof Error ? reason.message : String(reason) });
    });
    return () => { current = false; };
  }, [from, key, loadRows, order, query, rowCount, to]);

  return {
    active,
    rowIndices: displayedOrder?.rowIndices,
    rows: displayedRows?.rows ?? EMPTY_ROWS,
    loading: active && !failure && !visibleReady,
    failure,
    showRows,
    retry,
  };
}
