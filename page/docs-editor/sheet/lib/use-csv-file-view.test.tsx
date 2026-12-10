// @vitest-environment jsdom

import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { ViewRowOrder, ViewRowWindow } from "../adapter/types.js";
import { useCsvFileView } from "./use-csv-file-view.js";
import type { ViewConfig, ViewQuery } from "./viewConfig.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const config = (dir: "asc" | "desc"): ViewConfig => ({
  v: 1, sorts: [{ col: 0, dir }], filters: [], frozenRows: 0,
});
const viewRow = (rowIndex: number) => ({ rowIndex, cells: {} });

it("ignores a superseded query and verifies both the order and the displayed rows", async () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  let resolveOld!: (order: ViewRowOrder) => void;
  const old = new Promise<ViewRowOrder>((resolve) => { resolveOld = resolve; });
  const loadOrder = vi.fn(async (from: number, _count: number, view: ViewQuery): Promise<ViewRowOrder> => {
    if (view.sorts[0].dir === "asc") return old;
    return { from, rowCount: 3, revision: "current", rowIndices: from === 0 ? [401, 210] : [9] };
  });
  const loadRows = vi.fn(async (from: number): Promise<ViewRowWindow> => ({
    from, rowCount: 3, colCount: 2, revision: "current",
    rows: from === 0 ? [viewRow(401)] : [viewRow(210), viewRow(9)],
  }));
  let snapshot!: ReturnType<typeof useCsvFileView>;
  function View({ rules }: { rules: ViewConfig }) {
    snapshot = useCsvFileView({ sheetId: "csv", config: rules, sourceRevision: 0, loadOrder, loadRows });
    return null;
  }

  try {
    await act(async () => root.render(<View rules={config("asc")} />));
    expect(snapshot.loading).toBe(true);
    await act(async () => root.render(<View rules={config("desc")} />));
    expect(snapshot.rowIndices).toEqual([401, 210, 9]);
    expect([...snapshot.rows.keys()]).toEqual([401, 210, 9]);
    expect(snapshot.loading).toBe(false);
    await act(async () => resolveOld({ from: 0, rowCount: 1, revision: "old", rowIndices: [0] }));
    expect(snapshot.rowIndices).toEqual([401, 210, 9]);
    expect(snapshot.failure).toBeUndefined();
  } finally {
    await act(async () => root.unmount());
  }
});
