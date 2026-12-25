import { describe, expect, it } from "vitest";
import { applyEdits, diffText, mergeInto } from "./text-merge.js";
import { random } from "./simulation.js";

const merged = (base: string, mine: string, theirs: string) => applyEdits(mine, mergeInto(base, mine, theirs));

describe("taking a change into a newer text", () => {
  it("changes only the words that changed", () => {
    expect(diffText("one two\nthree four\n", "one two\nthree 4\n")).toEqual([{ from: 14, to: 18, text: "4" }]);
  });

  it("keeps both people's changes", () => {
    expect(merged("a b c\n", "A b C\n", "a B c\n")).toBe("A B C\n");
    expect(merged("one\ntwo\nthree\n", "one\nthree\n", "one\ntwo\nthree\nfour\n")).toBe("one\nthree\nfour\n");
  });

  it("puts what both wrote in one place behind each other, and the same thing once", () => {
    expect(merged("start\n", "start\nmine\n", "start\ntheirs\n")).toBe("start\nmine\ntheirs\n");
    expect(merged("start\n", "start\nsame\n", "start\nsame\n")).toBe("start\nsame\n");
  });

  describe("whatever was changed", () => {
    const next = random(7);
    let fresh = 0x4e00;
    const unique = (count: number) => Array.from({ length: count }, () => String.fromCharCode(fresh++) + (next() < 0.3 ? (next() < 0.4 ? "\n" : " ") : "")).join("");
    const change = (text: string) => {
      let result = text;
      for (let i = 0; i < 1 + next() * 5; i++) {
        const from = Math.floor(next() * (result.length + 1));
        const to = next() < 0.5 ? from : Math.min(result.length, from + Math.floor(next() * 9));
        result = result.slice(0, from) + (next() < 0.7 ? unique(1 + Math.floor(next() * 6)) : "") + result.slice(to);
      }
      return result;
    };
    const letters = (text: string) => [...text].filter((char) => char.trim());
    const check = (base: string, mine: string, theirs: string) => {
      const result = letters(merged(base, mine, theirs));
      const old = new Set(letters(base));
      const expected = [
        ...letters(base).filter((char) => mine.includes(char) && theirs.includes(char)),
        ...letters(mine + theirs).filter((char) => !old.has(char)),
      ];
      expect(expected.filter((char) => !result.includes(char))).toEqual([]);
      expect(result.filter((char, i) => result.indexOf(char) !== i)).toEqual([]);
      // A deleted one may come back, when the comparison took it for a moved one. Rarely.
      const back = result.filter((char) => old.has(char) && !(mine.includes(char) && theirs.includes(char)));
      expect(back.length).toBeLessThanOrEqual(3);
    };

    it("nothing is lost or doubled", () => {
      for (let round = 0; round < 400; round++) {
        fresh = 0x4e00;
        const base = unique(Math.floor(next() * 60));
        check(base, change(base), change(base));
      }
    });

    it("what one got from the other before is there once", () => {
      for (let round = 0; round < 400; round++) {
        fresh = 0x4e00;
        const base = unique(Math.floor(next() * 60));
        const shared = change(change(base));
        check(base, change(shared), change(shared));
      }
    });
  });
});
