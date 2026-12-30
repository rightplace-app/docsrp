import { beforeEach, describe, expect, it, vi } from "vitest";

const seen = vi.hoisted(() => ({ calls: [] as Array<{ name: string; params: Record<string, unknown> }>, files: {} as Record<string, string> }));
vi.mock("../host.js", () => ({
  callMethod: async (method: string, params: Record<string, unknown>) => {
    const name = method.split(".").pop()!;
    if (name === "readToolFile" || name === "readToolPicture") {
      const found = seen.files[params.path as string];
      if (found === undefined) throw new Error("not there");
      return name === "readToolFile" ? { content: found } : found;
    }
    if (name === "listEntries") return [{ name: "HOME.md" }, null];
    seen.calls.push({ name, params });
    return null;
  },
}));

import { keepToolFile, placesOf, sessionOfFile } from "./keep-file.js";
import { asksForScripts, withScriptMark } from "../docs-editor/lib/script-mark";
import { linkedTextsOf, toolFileOf } from "./tool-file.js";

const at = (path: string) => ({ resourceId: "f1", folder: "/work", path, name: path.split("/").pop()! });
beforeEach(() => { seen.calls = []; seen.files = {}; });

describe("a tool's file that becomes a Docs", () => {
  it("is handed over in the form it was opened with", () => {
    expect(toolFileOf(sessionOfFile(at("/work/a.md")))).toEqual(at("/work/a.md"));
  });

  it("lays files out from the folder that holds them all", () => {
    expect([...placesOf(["/work/notes/plan.md"]).values()]).toEqual(["plan.md"]);
    expect([...placesOf(["/work/notes/plan.md", "/work/img/a.png"]).values()]).toEqual(["notes/plan.md", "img/a.png"]);
    expect([...placesOf(["/work/notes/plan.md", "/work/notes/img/a.png"]).values()]).toEqual(["plan.md", "img/a.png"]);
  });

  it("copies the file with the pictures that are there, and never over a page of the new Docs", async () => {
    seen.files = { "/work/notes/HOME.md": "![a](img/a.png) ![b](gone.png) ![c](https://x.example/c.png)", "/work/notes/img/a.png": "QUJD" };
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const path = await keepToolFile(at("/work/notes/HOME.md"), "/docs/new");
    expect(path).not.toBe("/docs/new/HOME.md");
    expect(path.startsWith("/docs/new/HOME")).toBe(true);
    expect(seen.calls).toEqual([
      { name: "createFolder", params: { path: "/docs/new/img", basePath: "/docs/new" } },
      { name: "writeBase64", params: { path: "/docs/new/img/a.png", basePath: "/docs/new", base64: "QUJD" } },
      { name: "writeFile", params: { path, basePath: "/docs/new", content: seen.files["/work/notes/HOME.md"], overwrite: false } },
    ]);
  });

  it("takes an HTML page's styles and scripts along", async () => {
    seen.files = { "/work/site/index.html": '<link rel="stylesheet" href="../css/a.css?v=1"><script src="b.js"></script><a href="c.html">c</a>', "/work/css/a.css": "a{}", "/work/site/b.js": "1" };
    expect(linkedTextsOf(seen.files["/work/site/index.html"])).toEqual(["../css/a.css?v=1", "b.js"]);
    expect(await keepToolFile(at("/work/site/index.html"), "/docs/new")).toBe("/docs/new/site/index.html");
    expect(seen.calls.filter((call) => call.name === "writeFile").map((call) => call.params.path)).toEqual(
      ["/docs/new/css/a.css", "/docs/new/site/b.js", "/docs/new/site/index.html"]);
    // Saving is no leave to run its scripts: the Docs asks as the tool did.
    const kept = seen.calls.at(-1)!.params.content as string;
    expect(kept.startsWith(seen.files["/work/site/index.html"])).toBe(true);
    expect(asksForScripts(kept)).toBe(true);
    expect(withScriptMark(kept)).toBe(kept);
    expect(asksForScripts(seen.files["/work/site/index.html"])).toBe(false);
  });
});
