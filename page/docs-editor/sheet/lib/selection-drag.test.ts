// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installSelectionDrag, type SelectionDrag } from "./selection-drag.js";

let root: HTMLElement;
let drag: SelectionDrag;
const tableDown = vi.fn();
const cell = (row: number, col: number) => root.querySelector<HTMLElement>(`[data-row-index="${row}"][data-col-index="${col}"]`)!;
const marked = () => [...root.querySelectorAll<HTMLElement>("[data-rp-context]")].map((td) => `${td.dataset.rowIndex}:${td.dataset.colIndex}`);
const mouse = (type: string, target: EventTarget, x = 0, init: MouseEventInit = {}) =>
  target.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, ...init }));

beforeEach(() => {
  document.body.innerHTML = `<div id="grid"><table><tbody>${[0, 1, 2].map((r) =>
    `<tr>${[0, 1, 2].map((c) => `<td data-row-index="${r}" data-col-index="${c}"></td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
  root = document.getElementById("grid")!;
  tableDown.mockClear();
  root.querySelector("tbody")!.addEventListener("mousedown", tableDown);
  drag = installSelectionDrag(root);
  drag.mark({ minRow: 0, maxRow: 1, minCol: 1, maxCol: 2 }, "{}");
});
afterEach(() => drag.dispose());

describe("dragging the selected cells", () => {
  it("marks exactly the selection, and follows it", () => {
    expect(marked()).toEqual(["0:1", "0:2", "1:1", "1:2"]);
    drag.mark(null, "");
    expect(marked()).toEqual([]);
  });

  it("follows a row that takes another position while scrolling", async () => {
    for (const td of root.querySelectorAll<HTMLElement>('[data-row-index="0"]')) td.dataset.rowIndex = "9";
    await new Promise((next) => setTimeout(next));
    expect(marked()).toEqual(["1:1", "1:2"]);
  });

  it("does not start a new selection when the press moves", () => {
    mouse("mousedown", cell(0, 1));
    mouse("mousemove", window, 10);
    mouse("mouseup", window, 10);
    expect(tableDown).not.toHaveBeenCalled();
  });

  it("is the usual click when it does not move", () => {
    mouse("mousedown", cell(0, 1));
    expect(tableDown).not.toHaveBeenCalled();
    mouse("mouseup", cell(0, 1), 1);
    expect(tableDown).toHaveBeenCalledOnce();
  });

  it("leaves other cells, extending keys and an open editor to the table", () => {
    mouse("mousedown", cell(2, 0));
    mouse("mousedown", cell(0, 1), 0, { shiftKey: true });
    cell(2, 2).append(document.createElement("input"));
    mouse("mousedown", cell(0, 1));
    expect(tableDown).toHaveBeenCalledTimes(3);
  });
});
