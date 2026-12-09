// Markdown table edits for the live editor's table context menu (rows and columns as text).

import type { EditorView } from "@codemirror/view";

export type TableOp =
  | "rowAbove" | "rowBelow" | "colLeft" | "colRight" | "deleteRow" | "deleteCol" | "deleteTable";

export function splitRow(line: string): string[] {
  let text = line.trim();
  if (text.startsWith("|")) text = text.slice(1);
  if (text.endsWith("|") && !text.endsWith("\\|")) text = text.slice(0, -1);
  return text.split(/(?<!\\)\|/).map((cell) => cell.trim());
}

function joinRow(cells: string[]): string {
  return `| ${cells.join(" | ")} |`;
}

/**
 * Applies `op` to the table text. `row` counts the header as 0 and the first body row as 1 (the
 * delimiter row is not counted); `col` is 0-based. Returns null when the op would leave no table.
 */
export function editTable(source: string, op: TableOp, row: number, col: number): string | null {
  if (op === "deleteTable") return null;
  const lines = source.split("\n").filter((line) => line.trim() !== "");
  if (lines.length < 2) return source;
  const header = splitRow(lines[0]);
  const delimiter = splitRow(lines[1]);
  const body = lines.slice(2).map(splitRow);
  const width = Math.max(header.length, delimiter.length, ...body.map((r) => r.length));
  const pad = (cells: string[], fill: string) => [...cells, ...Array(Math.max(0, width - cells.length)).fill(fill)];
  let rows = [pad(header, ""), pad(delimiter, "---"), ...body.map((r) => pad(r, ""))];
  // Index into `rows` (which includes the delimiter at 1).
  const at = row === 0 ? 0 : row + 1;
  const empty = () => Array(rows[0].length).fill("");
  switch (op) {
    case "rowAbove":
      rows.splice(Math.max(2, at), 0, empty());
      break;
    case "rowBelow":
      rows.splice(at === 0 ? 2 : at + 1, 0, empty());
      break;
    case "deleteRow":
      if (at === 0) return null;
      rows.splice(at, 1);
      break;
    case "colLeft":
    case "colRight": {
      const index = op === "colLeft" ? col : col + 1;
      rows = rows.map((cells, i) => {
        const next = [...cells];
        next.splice(index, 0, i === 1 ? "---" : "");
        return next;
      });
      break;
    }
    case "deleteCol":
      if (rows[0].length <= 1) return null;
      rows = rows.map((cells) => cells.filter((_, i) => i !== col));
      break;
  }
  return rows.map(joinRow).join("\n");
}

/** Replaces the table at [from, to) after `op`; deleting the table removes its lines. */
export function applyTableOp(view: EditorView, from: number, to: number, op: TableOp, row: number, col: number): void {
  const source = view.state.sliceDoc(from, to);
  const next = editTable(source, op, row, col);
  if (next === null) {
    const end = Math.min(view.state.doc.length, to + (view.state.sliceDoc(to, to + 1) === "\n" ? 1 : 0));
    view.dispatch({ changes: { from, to: end, insert: "" }, userEvent: "delete.table" });
  } else {
    view.dispatch({ changes: { from, to, insert: next }, userEvent: "input.table" });
  }
  view.focus();
}
