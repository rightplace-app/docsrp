import { describe, expect, it } from "vitest";
import { externalChangeAction, isOutsideChange } from "./external-change";

describe("external change to the open note", () => {
  it("reloads when nothing is unsaved, on desktop and in the browser", () => {
    expect(externalChangeAction({ browserMode: false, busy: false })).toBe("reload");
    expect(externalChangeAction({ browserMode: true, busy: false })).toBe("reload");
  });
  it("protects unsaved edits in the browser, and checks the disk text first on desktop", () => {
    expect(externalChangeAction({ browserMode: true, busy: true })).toBe("protect");
    expect(externalChangeAction({ browserMode: false, busy: true })).toBe("check");
  });
  it("the echo of the panel's own save is not an outside change", () => {
    expect(isOutsideChange("# A\n", "# A\n")).toBe(false);
    expect(isOutsideChange("# A\nremote\n", "# A\n")).toBe(true);
  });
});
