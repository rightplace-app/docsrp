import { describe, expect, it } from "vitest";
import { isDocsSizeLimit } from "./docs-file-unavailable";

describe("isDocsSizeLimit", () => {
  it("recognizes the method result and the runner frame limits", () => {
    expect(isDocsSizeLimit({ code: "failed", message: "operation reply exceeds the runner frame size limit" })).toBe(true);
    expect(isDocsSizeLimit({ error: { code: "failed", message: "Size limit: result exceeds the size limit" } })).toBe(true);
    expect(isDocsSizeLimit(new Error("params exceed the size limit"))).toBe(false);
    expect(isDocsSizeLimit({ code: "failed", message: "resource root entry is unavailable" })).toBe(false);
  });
});
