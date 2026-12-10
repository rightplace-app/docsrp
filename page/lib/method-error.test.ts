import { describe, expect, it } from "vitest";
import { methodErrorText } from "./method-error";

describe("methodErrorText", () => {
  it("reads the host envelope, plain shapes and unknown values", () => {
    expect(methodErrorText({ error: { code: "failed", message: "synced folder is waiting for this device" } })).toBe(
      "failed: synced folder is waiting for this device",
    );
    expect(methodErrorText({ code: "conflict", message: "file changed" })).toBe("conflict: file changed");
    expect(methodErrorText(new Error("no folder"))).toBe("no folder");
    expect(methodErrorText("text")).toBe("text");
    expect(methodErrorText({ a: 1 })).toBe('{"a":1}');
    expect(methodErrorText(undefined)).toBe("undefined");
  });
});
