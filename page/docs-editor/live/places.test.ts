import { Text } from "@codemirror/state";
import { expect, it } from "vitest";
import { findPlace, placeAt } from "./places";

const text = (...lines: string[]) => Text.of(lines);
const at = (doc: Text, line: number, col: number) => doc.line(line).from + col;
const doc = text("# Title", "", "First paragraph", "", "Second paragraph", "last");

it("finds the same place in the same text", () => {
  for (let position = 0; position <= doc.length; position++) expect(findPlace(doc, placeAt(doc, position))).toBe(position);
});

it("follows a line that moved", () => {
  const moved = text("new", "", ...doc.toJSON());
  expect(findPlace(moved, placeAt(doc, at(doc, 5, 3)))).toBe(at(moved, 7, 3));
});

it("finds the line somebody is typing in, and cuts the column", () => {
  const typed = text("# Title", "", "First paragraph that grew longer", "", "Second paragraph", "last");
  expect(findPlace(doc, placeAt(typed, at(typed, 3, 30)))).toBe(doc.line(3).to);
  const typedLast = text("intro", ...doc.toJSON().slice(0, 5), "last words");
  expect(findPlace(doc, placeAt(typedLast, typedLast.length))).toBe(doc.length);
});

it("draws nothing rather than a guess", () => {
  const other = text("a", "b", "c", "d", "e", "f", "g", "h");
  expect(findPlace(doc, placeAt(other, at(other, 7, 0)))).toBeNull();
  // Blank lines are all alike: one that moved is found only with its line before it.
  const blanks = text("x", "", "y", "");
  expect(findPlace(blanks, placeAt(text("q", "w", "z", "", "u"), 6))).toBe(at(blanks, 4, 0));
  expect(findPlace(blanks, placeAt(text("q", "w", "z", "k", "", "u"), 8))).toBeNull();
});
