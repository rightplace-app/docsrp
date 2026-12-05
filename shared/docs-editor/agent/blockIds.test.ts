import { describe, expect, it } from "vitest";
import { createBlockIdTracker, type DocLike, type MappingLike } from "./blockIds";

// A doc of top-level blocks, each `size` long, laid out from position 0.
function doc(sizes: number[], texts?: string[]): DocLike {
  return {
    forEach(fn) {
      let offset = 0;
      sizes.forEach((size, i) => {
        fn({ nodeSize: size, textContent: texts?.[i] ?? "", type: { name: "paragraph" } }, offset);
        offset += size;
      });
    },
  };
}

// Mapping for an insertion of `len` at `at` (positions >= at shift).
function insertAt(at: number, len: number): MappingLike {
  return { mapResult: (pos) => ({ pos: pos >= at ? pos + len : pos, deleted: false }) };
}

// Mapping for deleting [from, to).
function deleteRange(from: number, to: number): MappingLike {
  return {
    mapResult: (pos) => {
      if (pos >= from && pos < to) return { pos: from, deleted: true };
      return { pos: pos >= to ? pos - (to - from) : pos, deleted: false };
    },
  };
}

describe("createBlockIdTracker", () => {
  it("assigns b1..bN on reset", () => {
    const t = createBlockIdTracker();
    t.reset(doc([5, 7, 3]));
    expect(t.list().map((b) => b.id)).toEqual(["b1", "b2", "b3"]);
    expect(t.rangeOf("b2")).toEqual({ from: 5, to: 12 });
  });

  it("keeps ids of untouched blocks when typing inside a block", () => {
    const t = createBlockIdTracker();
    t.reset(doc([5, 7, 3]));
    t.apply(insertAt(8, 2), doc([5, 9, 3])); // typing inside b2
    expect(t.list().map((b) => b.id)).toEqual(["b1", "b2", "b3"]);
    expect(t.rangeOf("b3")).toEqual({ from: 14, to: 17 });
  });

  it("gives a new id to a block inserted above and keeps the others", () => {
    const t = createBlockIdTracker();
    t.reset(doc([5, 7]));
    t.apply(insertAt(0, 4), doc([4, 5, 7]));
    expect(t.list().map((b) => b.id)).toEqual(["b3", "b1", "b2"]);
  });

  it("drops the id of a deleted block", () => {
    const t = createBlockIdTracker();
    t.reset(doc([5, 7, 3]));
    t.apply(deleteRange(5, 12), doc([5, 3]));
    expect(t.rangeOf("b2")).toBeNull();
    expect(t.list().map((b) => b.id)).toEqual(["b1", "b3"]);
  });

  it("idAt finds the block that contains a position", () => {
    const t = createBlockIdTracker();
    t.reset(doc([5, 7, 3]));
    expect(t.idAt(0)).toBe("b1");
    expect(t.idAt(6)).toBe("b2");
    expect(t.idAt(99)).toBeNull();
  });
});
