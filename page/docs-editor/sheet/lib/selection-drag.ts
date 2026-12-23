// The selected cells of the sheet carry `data-rp-context`, so they can be dragged onto Agent Chat
// (the SDK's frame script runs the drag). SmartTable draws the cells and has no hook for this, so
// the attribute is put on its `td`s from outside and put again when rows scroll in.
//
// A press on a cell normally starts a new selection. On a marked cell it is held back: moving
// drags the selection, letting go without moving is the click it would have been. One selected
// cell stays unmarked, because dragging from it is how a selection is extended.

export interface MarkedRange {
  minRow: number;
  maxRow: number;
  minCol: number;
  maxCol: number;
}

const ATTR = "data-rp-context";
/** The same distance after which the SDK starts a drag. */
const THRESHOLD = 4;

export interface SelectionDrag {
  /** Mark the cells of the range (null: none). `recipe` is the `data-rp-context` value. */
  mark(range: MarkedRange | null, recipe: string): void;
  dispose(): void;
}

export function installSelectionDrag(root: HTMLElement): SelectionDrag {
  let range: MarkedRange | null = null;
  let recipe = "";
  let press: { cell: HTMLElement; event: MouseEvent; moved: boolean } | null = null;
  let replaying = false;

  const apply = () => {
    for (const cell of root.querySelectorAll<HTMLElement>("td[data-row-index][data-col-index]")) {
      const row = Number(cell.dataset.rowIndex);
      const col = Number(cell.dataset.colIndex);
      const inside = range !== null && row >= range.minRow && row <= range.maxRow && col >= range.minCol && col <= range.maxCol;
      if (!inside) cell.removeAttribute(ATTR);
      else if (cell.getAttribute(ATTR) !== recipe) cell.setAttribute(ATTR, recipe);
    }
  };
  // Rows come and go while scrolling; a row that moves keeps its element and gets a new index.
  const observer = new MutationObserver(() => { if (range) apply(); });
  observer.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-row-index", "data-col-index"] });

  const onDown = (event: MouseEvent) => {
    press = null;
    if (replaying || event.button !== 0 || event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) return;
    if (!(event.target instanceof Element) || event.target.closest("input, textarea, select, a, button, [contenteditable='true']")) return;
    const cell = event.target.closest<HTMLElement>(`td[${ATTR}]`);
    // An open editor takes the click first: it commits, or takes the cell as a formula reference.
    if (!cell || root.querySelector("td input, td textarea, td [contenteditable='true']")) return;
    event.preventDefault();
    event.stopPropagation();
    press = { cell, event, moved: false };
  };
  const onMove = (event: MouseEvent) => {
    if (press && Math.hypot(event.clientX - press.event.clientX, event.clientY - press.event.clientY) >= THRESHOLD) press.moved = true;
  };
  const onUp = () => {
    const held = press;
    press = null;
    if (!held || held.moved || !held.cell.isConnected) return;
    // The held press did not move the focus to the grid; the click does.
    held.cell.closest<HTMLElement>("[tabindex]")?.focus({ preventScroll: true });
    replaying = true;
    try {
      const { clientX, clientY, screenX, screenY, detail } = held.event;
      held.cell.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0, buttons: 1, clientX, clientY, screenX, screenY, detail }));
    } finally {
      replaying = false;
    }
    // The browser's own mouseup goes on to the table and ends the selection it just began.
  };
  const drop = () => { press = null; };

  root.addEventListener("mousedown", onDown, true);
  window.addEventListener("mousemove", onMove, true);
  window.addEventListener("mouseup", onUp, true);
  window.addEventListener("blur", drop);

  return {
    mark(next, nextRecipe) {
      range = next;
      recipe = nextRecipe;
      apply();
    },
    dispose() {
      observer.disconnect();
      root.removeEventListener("mousedown", onDown, true);
      window.removeEventListener("mousemove", onMove, true);
      window.removeEventListener("mouseup", onUp, true);
      window.removeEventListener("blur", drop);
      range = null;
      apply();
    },
  };
}
