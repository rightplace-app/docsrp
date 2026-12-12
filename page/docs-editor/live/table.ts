// Markdown table edits for the live editor's table context menu (rows and columns as text).

import { isolateHistory } from "@codemirror/commands";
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
    view.dispatch({ changes: { from, to: end, insert: "" }, userEvent: "delete.table", annotations: isolateHistory.of("full") });
  } else {
    // Its own undo step, apart from typing in the cells around it.
    view.dispatch({ changes: { from, to, insert: next }, userEvent: "input.table", annotations: isolateHistory.of("full") });
  }
  view.focus();
}

/** Writes a cell's plain text as Markdown table cell text (pipes escaped, one line). */
export function escapeCell(text: string): string {
  return text.replace(/\r?\n/g, " ").replace(/(?<!\\)\|/g, "\\|").trim();
}

/** Reads Markdown table cell text as the plain text a cell shows. */
export function unescapeCell(text: string): string {
  return text.trim().replace(/\\\|/g, "|");
}

/** The rows of a table's Markdown as shown cell text, without the delimiter row. */
export function tableCells(source: string): string[][] {
  const lines = source.split("\n").filter((line) => line.trim() !== "");
  return lines.filter((_, i) => i !== 1).map((line) => splitRow(line).map(unescapeCell));
}

/** Offsets [start, end) of the text between the pipes around cell `col` of `line`. */
export function cellSpan(line: string, col: number): { start: number; end: number } | null {
  const pipes: number[] = [];
  for (let i = 0; i < line.length; i++) if (line[i] === "|" && line[i - 1] !== "\\") pipes.push(i);
  const first = line.length - line.trimStart().length;
  const last = line.trimEnd().length - 1;
  if (pipes[0] !== first) pipes.unshift(first - 1);
  if (pipes[pipes.length - 1] !== last || pipes.length < 2) pipes.push(last + 1);
  if (col + 1 >= pipes.length) return null;
  return { start: pipes[col] + 1, end: pipes[col + 1] };
}

/**
 * The change (offsets within `source`) that sets cell (`row`, `col`) to `text`. `row` counts the
 * header as 0 and body rows from 1, as in `editTable`. Only that cell's text changes; a row too
 * short for `col` is padded.
 */
export function cellEdit(source: string, row: number, col: number, text: string): { from: number; to: number; insert: string } | null {
  const lines = source.split("\n");
  const starts: number[] = [];
  const rows: number[] = [];
  let offset = 0;
  lines.forEach((line, i) => {
    starts.push(offset);
    if (line.trim() !== "") rows.push(i);
    offset += line.length + 1;
  });
  const lineIndex = row === 0 ? rows[0] : rows[row + 1];
  if (lineIndex === undefined) return null;
  const line = lines[lineIndex];
  const value = escapeCell(text);
  const span = cellSpan(line, col);
  if (span) {
    return { from: starts[lineIndex] + span.start, to: starts[lineIndex] + span.end, insert: value ? ` ${value} ` : "  " };
  }
  const cells = splitRow(line);
  while (cells.length <= col) cells.push("");
  cells[col] = value;
  return { from: starts[lineIndex], to: starts[lineIndex] + line.length, insert: joinRow(cells) };
}
