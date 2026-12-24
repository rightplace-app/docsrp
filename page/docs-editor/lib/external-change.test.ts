import { describe, expect, it } from "vitest";
import { concernsFile, dataChangeAction, externalChangeAction, isOutsideChange } from "./external-change";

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
  it("a data change leaves the note alone when the disk text is our own save", () => {
    expect(dataChangeAction({ diskText: "# A\n", saved: "# A\n", busy: false })).toBe("none");
    expect(dataChangeAction({ diskText: "# A\n", saved: "# A\n", busy: true })).toBe("none");
  });
  it("a data change reloads a clean note and protects unsaved edits", () => {
    expect(dataChangeAction({ diskText: "# A\nagent\n", saved: "# A\n", busy: false })).toBe("reload");
    expect(dataChangeAction({ diskText: "# A\nagent\n", saved: "# A\n", busy: true })).toBe("protect");
  });
});

it("an event that names paths concerns only those files", () => {
  const concerns = (paths: string[] | undefined) => concernsFile(paths, "/p/notes/sub/a.html", "/p/notes");
  expect(concerns(undefined)).toBe(true);
  expect(concerns(["sub/a.html"])).toBe(true);
  expect(concerns(["sub"])).toBe(true);
  expect(concerns(["/p/notes/sub/a.html"])).toBe(true);
  expect(concerns(["a.md", "other/a.html"])).toBe(false);
});
