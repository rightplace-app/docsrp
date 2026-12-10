// @vitest-environment jsdom
// A tab opened for one file keeps its UI state in memory only: no per-tab key is ever written. The primary
// tab keeps persisting exactly as before.
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import type { AppletCtx, AppletStateApi } from "@rightplace/applet-sdk/v2";
import { useDocsAppletState } from "./use-docs-applet-state";
import { openFilePathAtom, selectedFileAtom, expandedFoldersAtom } from "./state-atoms";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function makeCtx() {
  const set = vi.fn(async () => {});
  const get = vi.fn(async () => null);
  return { ctx: { sdk: { appletState: { get, set } } } as unknown as AppletCtx, set, get };
}

async function mount(ctx: AppletCtx, key: string, seed?: { openFilePath: string }) {
  let api: AppletStateApi | null = null;
  function Probe() {
    api = useDocsAppletState(ctx, key, { resourceId: "r1" }, seed);
    return null;
  }
  const root = createRoot(document.createElement("div"));
  await act(async () => {
    root.render(<Probe />);
  });
  await act(async () => {
    await Promise.resolve();
  });
  return { api: api!, unmount: () => act(() => root.unmount()) };
}

describe("useDocsAppletState", () => {
  it("a query-tab mount (seed) opens the seeded file and writes nothing, even after changes and a flush", async () => {
    const { ctx, set } = makeCtx();
    const { api, unmount } = await mount(ctx, "docs:r1", { openFilePath: "/p/docs/n/Notes/A.md" });
    const store = (ctx as { appletStore?: unknown }).appletStore;
    void store;
    // The seeded file is the tab's file.
    let seen: unknown;
    function Reader() {
      seen = [api.useAtomValue(openFilePathAtom), api.useAtomValue(selectedFileAtom)];
      return null;
    }
    const root = createRoot(document.createElement("div"));
    await act(async () => { root.render(<api.Provider><Reader /></api.Provider>); });
    expect(seen).toEqual(["/p/docs/n/Notes/A.md", ["/p/docs/n/Notes/A.md"]]);
    // Change UI state and flush: still no persistent write.
    function Writer() {
      const setFolders = api.useSetAtom(expandedFoldersAtom);
      setFolders(["Notes"] as never);
      return null;
    }
    await act(async () => { root.render(<api.Provider><Writer /></api.Provider>); });
    await act(async () => { await api.flush(); });
    expect(set).not.toHaveBeenCalled();
    await act(async () => root.unmount());
    unmount();
  });

  it("the primary mount (no seed) still persists through the applet state", async () => {
    const { ctx, set } = makeCtx();
    const { api, unmount } = await mount(ctx, "docs:r1");
    function Writer() {
      const setFile = api.useSetAtom(openFilePathAtom);
      setFile("/p/docs/n/B.md");
      return null;
    }
    const root = createRoot(document.createElement("div"));
    await act(async () => { root.render(<api.Provider><Writer /></api.Provider>); });
    await act(async () => { await api.flush(); });
    expect(set).toHaveBeenCalled();
    await act(async () => root.unmount());
    unmount();
  });
});
