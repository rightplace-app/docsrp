// @vitest-environment jsdom

import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { SmartTable } from "@rightplace/smart-table";
import type { ColumnSchema, GridRow } from "../adapter/index.js";
import { buildTypedColumns } from "./typedColumns.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it.each([
  ["singleSelect", "Ready"],
  ["multiSelect", '["pending","Ready"]'],
] as const)("uses the table's custom editor for %s CSV cells", async (type, savedValue) => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const onCellEdit = vi.fn();
  const field: ColumnSchema = {
    id: "status", name: "Status", type, colIndex: 0, sortOrder: 0,
    options: { choices: [{ id: "ready", label: "Ready" }] },
    isPrimary: false, createdAt: 0, updatedAt: 0,
  };

  try {
    await act(async () => root.render(
      <SmartTable<GridRow>
        columns={buildTypedColumns([field], { onRenameField: vi.fn() })}
        data={[{ rowIndex: 0, cells: { A: { raw: "pending", display: "pending" } } }]}
        rowKey="rowIndex"
        spreadsheetMode
        editable
        onCellEdit={onCellEdit}
      />,
    ));
    const cell = host.querySelector('td[data-col-id="A"]')!;
    expect(cell.textContent).toContain("pending");
    await act(async () => cell.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })));

    const editor = cell.querySelector(".comp-select-editor")!;
    const choice = [...editor.querySelectorAll("button")].find((button) => button.textContent === "Ready")!;
    await act(async () => choice.click());
    if (type === "multiSelect") {
      const done = [...editor.querySelectorAll("button")].find((button) => button.textContent === "Done")!;
      await act(async () => done.click());
    }
    expect(typeof onCellEdit.mock.calls[0]?.[2]).toBe("string");
    expect(onCellEdit).toHaveBeenCalledWith("0", "A", savedValue);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
