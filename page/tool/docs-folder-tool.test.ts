import { describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => [] as Array<[string, Record<string, unknown>]>);
vi.mock("../host.js", () => ({ callMethod: async (name: string, params: Record<string, unknown>) => { calls.push([name, params]); return name.endsWith("Base64") ? "QQ==" : { content: "x" }; } }));
vi.mock("./ChooseFolder.js", () => ({ ChooseFolder: () => null, useToolFolder: () => ({}) }));
vi.mock("./DocsFileTool.js", () => ({ ToolFileView: () => null }));

import { shownEntries } from "./DocsFolderTool.js";
import { readToolFile, toolPicture, writeToolFile, type ToolFile } from "./tool-file.js";

describe("a folder open in the Docs tool", () => {
  it("lists folders first, then only what the tool opens", () => {
    const entry = (name: string, type = "file") => ({ id: `/w/${name}`, name, type });
    expect(shownEntries([entry("b.md"), entry("a10.html"), entry("a2.html"), entry("x.ts"), entry(".git", "folder"), entry("node_modules", "folder"), entry("sub", "folder")]).map((one) => one.name))
      .toEqual(["sub", "a2.html", "a10.html", "b.md"]);
  });

  it("is read and written with Docs' own methods, inside that folder", async () => {
    const file: ToolFile = { resourceId: "tool:@rightplace/docs:t", folder: "/w", path: "/w/a.md", name: "a.md", own: true };
    await readToolFile(file);
    await writeToolFile(file, "y", "ab");
    await toolPicture(file, "/w/p.png");
    expect(calls).toEqual([
      ["@rightplace/docs.readFile", { path: "/w/a.md", basePath: "/w" }],
      ["@rightplace/docs.writeFile", { path: "/w/a.md", content: "y", expectedSha256: "ab", basePath: "/w" }],
      ["@rightplace/docs.readFileBase64", { path: "/w/p.png", basePath: "/w" }],
    ]);
  });
});
