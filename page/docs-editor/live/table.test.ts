import { describe, expect, it } from "vitest";
import { cellEdit, cellSpan, escapeCell, tableCells } from "./table";

const apply = (source: string, edit: { from: number; to: number; insert: string } | null) =>
  edit ? source.slice(0, edit.from) + edit.insert + source.slice(edit.to) : source;

describe("table cell edits", () => {
  const table = "| A | B |\n| --- | :-: |\n| 1 | 2 |\n| x \\| y | z |";

  it("reads cells without the delimiter row, unescaping pipes", () => {
    expect(tableCells(table)).toEqual([["A", "B"], ["1", "2"], ["x | y", "z"]]);
  });

  it("changes only the edited cell", () => {
    expect(apply(table, cellEdit(table, 1, 1, "two"))).toBe("| A | B |\n| --- | :-: |\n| 1 | two |\n| x \\| y | z |");
    expect(apply(table, cellEdit(table, 0, 0, "Head"))).toBe("| Head | B |\n| --- | :-: |\n| 1 | 2 |\n| x \\| y | z |");
    expect(apply(table, cellEdit(table, 2, 0, "a|b"))).toBe("| A | B |\n| --- | :-: |\n| 1 | 2 |\n| a\\|b | z |");
  });

  it("empties a cell and pads a short row", () => {
    expect(apply(table, cellEdit(table, 1, 0, ""))).toBe("| A | B |\n| --- | :-: |\n|  | 2 |\n| x \\| y | z |");
    expect(apply("| A | B |\n| - | - |\n| 1 |", cellEdit("| A | B |\n| - | - |\n| 1 |", 1, 1, "2"))).toBe("| A | B |\n| - | - |\n| 1 | 2 |");
  });

  it("handles rows without outer pipes", () => {
    expect(cellSpan("a | b", 1)).toEqual({ start: 3, end: 5 });
    expect(apply("a | b\n--- | ---\nc | d", cellEdit("a | b\n--- | ---\nc | d", 1, 0, "C"))).toBe("a | b\n--- | ---\n C | d");
  });

  it("keeps cell text on one line", () => {
    expect(escapeCell("one\ntwo")).toBe("one two");
  });
});
