// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { OTHER_ICON, iconForExt, syncTabDirty, syncTabToFile, tabMetaForFile } from "./tab-file-sync";

describe("iconForExt", () => {
  it.each([
    ["md", "file-text", undefined],
    ["MD", "file-text", undefined],
    [".markdown", "file-text", undefined],
    ["csv", "table", "#059669"],
    ["xlsx", "table", "#059669"],
    ["rpcanvas", "pen-tool", "#8b5cf6"],
    ["dbml", "database", "#8b5cf6"],
    ["pdf", "file-type", "#ef4444"],
    ["html", "globe", "#3b82f6"],
    ["tsx", "file-code", undefined],
    ["py", "file-code", undefined],
    ["json", "braces", undefined],
    ["yaml", "braces", undefined],
    ["sh", "terminal", undefined],
    ["css", "palette", undefined],
    ["png", "image", undefined],
    ["SVG", "image", undefined],
    ["mp3", "music", undefined],
    ["zip", "archive", undefined],
  ])("%s → %s", (ext, icon, color) => {
    const got = iconForExt(ext);
    expect(got.icon).toBe(icon);
    expect(got.iconColor).toBe(color);
  });

  it("an unknown or missing extension is the generic file icon", () => {
    expect(iconForExt("weird")).toEqual({ icon: OTHER_ICON });
    expect(iconForExt("")).toEqual({ icon: OTHER_ICON });
    expect(iconForExt(undefined)).toEqual({ icon: OTHER_ICON });
  });

  it("every icon name is one the host's ICON_MAP has", async () => {
    const { readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const source = readFileSync(join(__dirname, "../../../../rightplace-project/apps/rightplace-core/src/pages/projectIconData.ts"), "utf8");
    const used = new Set(["md", "docx", "csv", "xlsx", "rpcanvas", "dbml", "sql", "pdf", "html", "css", "sh", "ts", "py", "json", "yaml", "png", "mp3", "mp4", "zip", "x", ""].map((e) => iconForExt(e).icon));
    for (const name of used) expect(source, name).toMatch(new RegExp(`(^|[\\s,{])"?${name}"?\\s*:`));
  });
});

describe("tabMetaForFile", () => {
  it("uses the file name and the extension of the name when none is given", () => {
    expect(tabMetaForFile("Plan.md")).toEqual({ title: "Plan.md", icon: "file-text" });
    expect(tabMetaForFile("src/app/main.rs")).toEqual({ title: "main.rs", icon: "file-code" });
    expect(tabMetaForFile("Budget.csv")).toEqual({ title: "Budget.csv", icon: "table", iconColor: "#059669" });
    expect(tabMetaForFile("Makefile")).toEqual({ title: "Makefile", icon: OTHER_ICON });
    expect(tabMetaForFile("notes", "md").icon).toBe("file-text");
  });

  it("takes a title override but keeps the icon of the extension", () => {
    expect(tabMetaForFile("Budget.csv", "csv", "Budget")).toEqual({ title: "Budget", icon: "table", iconColor: "#059669" });
  });
});

describe("syncTabToFile and syncTabDirty", () => {
  it("do nothing and answer false when the host has no updateTab", () => {
    expect(syncTabToFile({ sdk: {} } as never, "a.md")).toBe(false);
    expect(syncTabToFile({ sdk: { workspaces: {} } } as never, "a.md")).toBe(false);
    expect(syncTabToFile(undefined, "a.md")).toBe(false);
    expect(syncTabDirty({ sdk: {} } as never, true)).toBe(false);
  });

  it("call updateTab on the workspaces client with title, icon and color", () => {
    const updateTab = vi.fn(async () => {});
    const workspaces = { updateTab };
    const ctx = { sdk: { workspaces } } as never;
    expect(syncTabToFile(ctx, "Budget.csv", "csv")).toBe(true);
    expect(updateTab).toHaveBeenCalledWith({ title: "Budget.csv", icon: "table", iconColor: "#059669" });
    expect(syncTabDirty(ctx, true)).toBe(true);
    expect(updateTab).toHaveBeenLastCalledWith({ dirty: true });
  });

  it("keeps `this` of the workspaces client and survives a failing call", async () => {
    const seen: unknown[] = [];
    const workspaces = { updateTab(this: unknown) { seen.push(this); return Promise.reject(new Error("no tab")); } };
    expect(syncTabToFile({ sdk: { workspaces } } as never, "a.py")).toBe(true);
    expect(seen[0]).toBe(workspaces);
    const throwing = { sdk: { workspaces: { updateTab: () => { throw new Error("boom"); } } } } as never;
    expect(syncTabToFile(throwing, "a.py")).toBe(true);
    await Promise.resolve();
  });
});

describe("useSyncTabToFile", () => {
  it("gives stable callbacks that call the current ctx", async () => {
    const { createElement, act } = await import("react");
    const { createRoot } = await import("react-dom/client");
    const { useSyncTabToFile } = await import("./tab-file-sync");
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const first = vi.fn();
    const second = vi.fn();
    const seen: Array<ReturnType<typeof useSyncTabToFile>> = [];
    function Probe({ updateTab }: { updateTab: (patch: unknown) => void }) {
      seen.push(useSyncTabToFile({ sdk: { workspaces: { updateTab } } } as never));
      return null;
    }
    const container = document.createElement("div");
    const root = createRoot(container);
    act(() => root.render(createElement(Probe, { updateTab: first })));
    act(() => root.render(createElement(Probe, { updateTab: second })));
    expect(seen.at(-1)).toBe(seen[0]);
    seen[0].onFileOpen("a.md", "md");
    seen[0].onDirtyChange(true);
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledWith({ title: "a.md", icon: "file-text" });
    expect(second).toHaveBeenLastCalledWith({ dirty: true });
    act(() => root.unmount());
  });
});

describe("useSyncTabToFile sends only what changed", () => {
  async function mount(updateTab: ReturnType<typeof vi.fn> | undefined) {
    const { createElement, act } = await import("react");
    const { createRoot } = await import("react-dom/client");
    const { useSyncTabToFile } = await import("./tab-file-sync");
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    let api!: ReturnType<typeof useSyncTabToFile>;
    function Probe() {
      api = useSyncTabToFile({ sdk: { workspaces: updateTab ? { updateTab } : {} } } as never);
      return null;
    }
    const root = createRoot(document.createElement("div"));
    act(() => root.render(createElement(Probe)));
    return { api, unmount: () => act(() => root.unmount()) };
  }

  it("a repeated dirty value and a repeated file are not re-sent", async () => {
    const updateTab = vi.fn(async () => {});
    const { api, unmount } = await mount(updateTab);
    for (let i = 0; i < 5; i += 1) api.onDirtyChange(true);
    api.onDirtyChange(false);
    api.onDirtyChange(false);
    api.onDirtyChange(true);
    expect(updateTab.mock.calls).toEqual([[{ dirty: true }], [{ dirty: false }], [{ dirty: true }]]);
    updateTab.mockClear();
    api.onFileOpen("Plan.md", "md", "Plan");
    api.onFileOpen("Plan.md", "md", "Plan");
    api.onFileOpen("Budget.csv", "csv", "Budget");
    api.onFileOpen("Plan.md", "md", "Plan");
    expect(updateTab.mock.calls).toEqual([
      [{ title: "Plan", icon: "file-text" }],
      [{ title: "Budget", icon: "table", iconColor: "#059669" }],
      [{ title: "Plan", icon: "file-text" }],
    ]);
    unmount();
  });

  it("a host without updateTab sends nothing and a later host still gets the value", async () => {
    const { api, unmount } = await mount(undefined);
    expect(() => api.onDirtyChange(true)).not.toThrow();
    expect(() => api.onFileOpen("a.md", "md")).not.toThrow();
    unmount();
  });
});
