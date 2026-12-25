import { expect, it } from "vitest";
import { EDIT_TEXT_BYTES, MAX_IDS, VALUE_BYTES, byteLength, cleanText, cutText, fitValue, readValue, shortHash, streamName, type LiveValue } from "./live-value";

const place = { line: 3, col: 4, hash: shortHash("abc"), before: "" };
const cell = { r: "4", c: "C" };
const base = { v: 1 as const, who: "acc-1", n: 7 };
const whole: LiveValue = {
  ...base,
  md: { a: place, h: place, typing: true },
  sheet: { cell, range: [cell, { r: "7", c: "E" }], edit: { cell, text: "12", cut: false } },
  canvas: { page: "p1", x: 1.5, y: -2, ids: ["a", "b"] },
};

it("reads what it sends, also when only somebody is here", () => {
  expect(readValue(JSON.parse(JSON.stringify(whole)))).toEqual(whole);
  expect(readValue({ ...base, who: null })).toEqual({ ...base, who: null });
  expect(readValue({ ...base, canvas: { page: "p", x: null, y: null, ids: [] } })).not.toBeNull();
});

it.each([
  ["nothing", null], ["a list", []], ["another version", { ...base, v: 2 }], ["an unknown field", { ...base, html: "x" }],
  ["a negative counter", { ...base, n: -1 }], ["a missing field", { v: 1, n: 1 }], ["a name with a turned direction", { ...base, who: "a\u202eb" }],
  ["a line 0", { ...base, md: { a: { ...place, line: 0 }, h: place, typing: false } }],
  ["a wrong hash", { ...base, md: { a: { ...place, hash: "<b>" }, h: place, typing: false } }],
  ["an extra field inside", { ...base, md: { a: place, h: place, typing: false, html: "" } }],
  ["half a range", { ...base, sheet: { cell, range: [cell], edit: null } }],
  ["a long entry", { ...base, sheet: { cell, range: null, edit: { cell, text: "x".repeat(EDIT_TEXT_BYTES + 1), cut: false } } }],
  ["a pointer that is no number", { ...base, canvas: { page: "p", x: Infinity, y: 0, ids: [] } }],
  ["half a pointer", { ...base, canvas: { page: "p", x: 1, y: null, ids: [] } }],
  ["too many elements", { ...base, canvas: { page: "p", x: 0, y: 0, ids: Array(MAX_IDS + 1).fill("a") } }],
])("drops %s whole", (_what, raw) => {
  expect(readValue(raw)).toBeNull();
});

it("text loses what could make it look like other text", () => {
  expect(cleanText("a\u202eb\u0000c\nd\u2066e")).toBe("abc de");
  expect(readValue({ ...base, sheet: { cell, range: null, edit: { cell, text: "1\u202e2", cut: false } } })!.sheet!.edit!.text).toBe("12");
});

it("cuts between characters", () => {
  expect(cutText("가나다", 7)).toEqual({ text: "가나", cut: true });
  expect(cutText("가나", 6)).toEqual({ text: "가나", cut: false });
  expect(cutText("😀😀", 5)).toEqual({ text: "😀", cut: true });
});

it("a value always fits: the typed text goes first, then elements", () => {
  const far = { r: "r".repeat(128), c: "c".repeat(128) };
  const quotes: LiveValue = { ...base, sheet: { cell: far, range: [far, far], edit: { cell: far, text: '"'.repeat(EDIT_TEXT_BYTES), cut: false } } };
  const ids = { ...base, canvas: { page: "p".repeat(128), x: 0, y: 0, ids: Array.from({ length: MAX_IDS }, (_, i) => String(i).padStart(128, "x")) } };
  for (const value of [quotes, ids, whole]) {
    const fitted = fitValue(value);
    expect(byteLength(JSON.stringify(fitted))).toBeLessThanOrEqual(VALUE_BYTES);
    expect(readValue(fitted)).toEqual(fitted);
  }
  expect(fitValue(quotes).sheet!.edit!.cut).toBe(true);
  expect(fitValue(ids).canvas!.ids.length).toBeGreaterThan(0);
  expect(fitValue(whole)).toBe(whole);
});

it("one file has one stream name, on every operating system", async () => {
  const stream = await streamName("노트/a b.md".normalize("NFD"));
  expect(stream).toMatch(/^f-[0-9a-f]{28}$/);
  expect(await streamName("노트\\a b.md".normalize("NFC"))).toBe(stream);
  expect(await streamName("노트/a c.md")).not.toBe(stream);
});
