import { describe, it, expect } from "vitest";
import { colToLetter, letterToCol } from "./cell-utils.js";

describe("colToLetter", () => {
  it("maps 0-based indices to spreadsheet letters", () => {
    expect(colToLetter(0)).toBe("A");
    expect(colToLetter(25)).toBe("Z");
    expect(colToLetter(26)).toBe("AA");
    expect(colToLetter(27)).toBe("AB");
    expect(colToLetter(701)).toBe("ZZ");
  });
  it("round-trips with letterToCol", () => {
    for (const i of [0, 1, 25, 26, 51, 52, 700, 701]) {
      expect(letterToCol(colToLetter(i))).toBe(i);
    }
  });
});
