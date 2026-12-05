import { describe, it, expect } from "vitest";
import {
  parseViewConfig,
  serializeViewConfig,
  isEmptyView,
  EMPTY_VIEW,
} from "./viewConfig.js";

describe("parseViewConfig", () => {
  it("returns EMPTY_VIEW for null / empty / malformed input", () => {
    expect(parseViewConfig(null)).toEqual(EMPTY_VIEW);
    expect(parseViewConfig(undefined)).toEqual(EMPTY_VIEW);
    expect(parseViewConfig("")).toEqual(EMPTY_VIEW);
    expect(parseViewConfig("not json{")).toEqual(EMPTY_VIEW);
  });

  it("parses a full config", () => {
    const json = JSON.stringify({
      v: 1,
      sorts: [{ col: 2, dir: "asc" }],
      filters: [{ col: 0, op: "contains", value: "foo" }],
      frozenRows: 1,
    });
    const cfg = parseViewConfig(json);
    expect(cfg.sorts).toEqual([{ col: 2, dir: "asc" }]);
    expect(cfg.filters).toEqual([{ col: 0, op: "contains", value: "foo" }]);
    expect(cfg.frozenRows).toBe(1);
  });

  it("preserves unknown top-level keys across a round-trip", () => {
    const json = JSON.stringify({ v: 1, sorts: [], filters: [], frozenRows: 0, futureThing: { a: 1 } });
    const cfg = parseViewConfig(json);
    const out = JSON.parse(serializeViewConfig(cfg));
    expect(out.futureThing).toEqual({ a: 1 });
  });
});

describe("isEmptyView", () => {
  it("is true with no sorts and no filters", () => {
    expect(isEmptyView(EMPTY_VIEW)).toBe(true);
    expect(isEmptyView({ ...EMPTY_VIEW, frozenRows: 3 })).toBe(true);
  });
  it("is false when a sort or filter exists", () => {
    expect(isEmptyView({ ...EMPTY_VIEW, sorts: [{ col: 0, dir: "asc" }] })).toBe(false);
    expect(isEmptyView({ ...EMPTY_VIEW, filters: [{ col: 0, op: "isEmpty" }] })).toBe(false);
  });
});
