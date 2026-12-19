import { describe, expect, it, vi } from "vitest";
import { buildDocsSeedTabPath, buildDocsTabPath, hostSupportsTabQuery, parseDocsSeedTabId, parseDocsTabPath, resolveTabFile, toRelativePath } from "./docs-tab-path";
import { createNewTabAdapter, openFileInNewTab } from "./open-in-new-tab";

describe("docs tab path", () => {
  const NAMES = ["Plan.md", "Notes/회의록 2026.md", "a b/c#d?e&f=g+h.md", "100% done/x.csv", "한글/日本語.md"];

  it.each(NAMES)("round-trips %s through the encoded query", (rel) => {
    const path = buildDocsTabPath("res-1", rel, "uuid-1");
    expect(path.startsWith("/tab/resource/res-1?docsTab=uuid-1&file=")).toBe(true);
    expect(path.split("?")[1]).not.toMatch(/[ #]/);
    expect(parseDocsTabPath(path)).toEqual({ docsTab: "uuid-1", file: rel });
  });

  it("restart restore: parsing the stored tab path again gives the same target", () => {
    const stored = buildDocsTabPath("res-1", "Notes/회의록.md", "u-9");
    expect(parseDocsTabPath(stored)).toEqual(parseDocsTabPath(`${stored}`));
  });

  it("two tabs for different files have different paths and targets", () => {
    const a = buildDocsTabPath("res-1", "A.md", "u-1");
    const b = buildDocsTabPath("res-1", "B.md", "u-2");
    expect(a).not.toBe(b);
    expect(parseDocsTabPath(a)!.file).toBe("A.md");
    expect(parseDocsTabPath(b)!.file).toBe("B.md");
  });

  it("the primary tab (no query) and malformed queries mean no target", () => {
    expect(parseDocsTabPath("/tab/resource/res-1")).toBeNull();
    expect(parseDocsTabPath(undefined)).toBeNull();
    expect(parseDocsTabPath("/tab/resource/res-1?docsTab=u")).toBeNull();
    expect(parseDocsTabPath("/tab/resource/res-1?file=A.md")).toBeNull();
  });

  it("refuses absolute and escaping paths on parse and resolve", () => {
    for (const bad of ["/etc/passwd", "../x.md", "a/../../x.md", "C:\\x.md", "C:/x.md", "./a.md", ""]) {
      expect(parseDocsTabPath(`/tab/resource/r?docsTab=u&file=${encodeURIComponent(bad)}`)).toBeNull();
      expect(resolveTabFile("/p/rightplace/docs/n", bad)).toBeNull();
    }
    expect(resolveTabFile("/p/rightplace/docs/n", "Notes/A.md")).toMatch(/Notes.A\.md$/);
  });

  it("toRelativePath keeps only a path inside the folder, with / separators", () => {
    expect(toRelativePath("/p/docs/n", "/p/docs/n/Notes/A.md")).toBe("Notes/A.md");
    expect(toRelativePath("C:\\p\\docs\\n\\", "C:\\p\\docs\\n\\Notes\\A.md")).toBe("Notes/A.md");
    expect(toRelativePath("/p/docs/n", "/p/docs/other/A.md")).toBeNull();
    expect(toRelativePath("/p/docs/n", "/p/docs/n")).toBeNull();
    expect(toRelativePath("/p/docs/n", "/p/docs/n/../x.md")).toBeNull();
  });
});

describe("new tab adapter", () => {
  const sdk = (openTab = vi.fn(async (_args: Record<string, unknown>) => ({})), pane: string | null = "pane-1", tabQuery: unknown = true) => ({
    workspaces: { openTab, getFocusedPaneId: async () => pane, capabilities: tabQuery === null ? undefined : { tabQuery } },
  });
  const ctxOf = (s: unknown, tabPath?: string) => ({ sdk: s, tabPath }) as never;
  const target = { resourceId: "res-1", folderPath: "/p/docs/n" };

  it("is enabled only with the explicit tabQuery marker and openTab (ctx.tabPath is NOT the marker)", () => {
    expect(hostSupportsTabQuery(ctxOf(sdk()))).toBe(true);
    expect(hostSupportsTabQuery(ctxOf(sdk(undefined, "p", null)))).toBe(false);
    expect(hostSupportsTabQuery(ctxOf(sdk(undefined, "p", "yes")))).toBe(false);
    expect(hostSupportsTabQuery({})).toBe(false);
    // The primary tab has no tabPath, yet a host with the marker still enables the item.
    expect(createNewTabAdapter(ctxOf(sdk(), undefined), target)).not.toBeNull();
    // A tabPath on an old host without the marker does not.
    expect(createNewTabAdapter(ctxOf(sdk(undefined, "p", null), "/tab/resource/res-1?x=1"), target)).toBeNull();
    expect(createNewTabAdapter(ctxOf({ workspaces: { capabilities: { tabQuery: true } } }), target)).toBeNull();
    expect(createNewTabAdapter(ctxOf(sdk()), { resourceId: "res-1", folderPath: null })).toBeNull();
  });

  it("opens a resource tab in the focused pane with the relative file in the query, never an absolute path", async () => {
    const openTab = vi.fn(async (_args: Record<string, unknown>) => ({}));
    const adapter = createNewTabAdapter(ctxOf(sdk(openTab)), target, () => "u-1");
    expect(await openFileInNewTab(adapter, { path: "/p/docs/n/Notes/회의록 A.md", name: "회의록 A.md", sessionState: {} })).toBe(true);
    expect(openTab).toHaveBeenCalledTimes(1);
    expect(openTab).toHaveBeenCalledWith({
      type: "resource",
      resourceId: "res-1",
      path: "/tab/resource/res-1?docsTab=u-1&file=Notes%2F%ED%9A%8C%EC%9D%98%EB%A1%9D%20A.md",
      paneId: "pane-1",
    });
    expect(String(openTab.mock.calls[0][0].path)).not.toContain("/p/docs");
  });

  it("without a focused pane it still opens (host default pane) and a file outside the folder is refused", async () => {
    const openTab = vi.fn(async (_args: Record<string, unknown>) => ({}));
    const adapter = createNewTabAdapter(ctxOf(sdk(openTab, null)), target, () => "u-2")!;
    await adapter.open({ path: "/p/docs/n/A.md", name: "A.md", sessionState: {} });
    expect(openTab.mock.calls[0][0]).not.toHaveProperty("paneId");
    await expect(adapter.open({ path: "/elsewhere/A.md", name: "A.md", sessionState: {} })).rejects.toThrow("docs_new_tab_file_outside_folder");
    expect(openTab).toHaveBeenCalledTimes(1);
  });

  it("without an adapter nothing is opened", async () => {
    expect(await openFileInNewTab(null, { path: "A.md", name: "A.md", sessionState: {} })).toBe(false);
  });

  it("enables on framed hosts that expose workspaces.openResource even before capabilities.tabQuery is advertised", async () => {
    const openTab = vi.fn(async (_args: Record<string, unknown>) => ({}));
    const openResource = vi.fn(async (_args: Record<string, unknown>) => ({}));
    const iframeSdk = {
      workspaces: {
        openTab,
        openResource,
        getFocusedPaneId: () => Promise.reject(new Error("WORKSPACE_API_UNAVAILABLE_IN_IFRAME")),
      },
    };
    expect(hostSupportsTabQuery(ctxOf(iframeSdk))).toBe(true);
    const adapter = createNewTabAdapter(ctxOf(iframeSdk), target, () => "short123");
    expect(adapter).not.toBeNull();
    await adapter!.open({ path: "/p/docs/n/Sprints/Sprint 4.md", name: "Sprint 4.md", sessionState: {} });
    expect(openTab).toHaveBeenCalledWith({
      type: "resource",
      resourceId: "res-1",
      path: "/tab/resource/res-1?docsTab=short123&file=Sprints%2FSprint%204.md",
    });
  });

  it("falls back to openResource with a seed when an older host rejects a long tabPath", async () => {
    const openTab = vi.fn(async () => { throw new Error("tabPath is invalid"); });
    const openResource = vi.fn(async (_args: Record<string, unknown>) => ({}));
    const iframeSdk = { workspaces: { openTab, openResource } };
    const adapter = createNewTabAdapter(ctxOf(iframeSdk), target, () => "seed1234")!;
    await adapter.open({ path: "/p/docs/n/Notes/긴 파일 이름.md", name: "긴 파일 이름.md", sessionState: {} });
    expect(openResource).toHaveBeenCalledWith({
      resourceId: "res-1",
      tabPath: buildDocsSeedTabPath("res-1", "seed1234"),
      seed: { file: "Notes/긴 파일 이름.md" },
    });
    expect(parseDocsSeedTabId(buildDocsSeedTabPath("res-1", "seed1234"))).toBe("seed1234");
    expect(parseDocsSeedTabId(buildDocsTabPath("res-1", "A.md", "seed1234"))).toBeNull();
  });
});
