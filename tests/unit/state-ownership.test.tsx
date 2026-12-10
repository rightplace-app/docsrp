// @vitest-environment jsdom

import { act } from "react";
import { createRoot } from "react-dom/client";
import { createAppletStore } from "@rightplace/applet-sdk/v2";
import { afterEach, describe, expect, it, vi } from "vitest";
import { navigatorCollapsedAtom } from "../../page/docs-editor/lib/state-atoms";

const mounted = vi.hoisted(() => ({
  state: null as null | { flush(): Promise<void> },
}));

vi.mock("../../page/pages/DocsPage.js", () => ({
  default: ({ state }: { state: { flush(): Promise<void> } }) => {
    mounted.state = state;
    return null;
  },
}));

import App from "../../page/App";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => {
  mounted.state = null;
});

describe("Docs Applet state ownership", () => {
  it("hydrates the existing resource key and writes with its resource and project owners", async () => {
    const container = document.createElement("div");
    const root = createRoot(container);
    const store = createAppletStore();
    const get = vi.fn().mockResolvedValue('{"navigatorCollapsed":true}');
    const set = vi.fn().mockResolvedValue(undefined);
    const ctx = { resourceId: "res-1", projectId: "proj-1", appletStore: store, sdk: { appletState: { get, set } } };

    await act(async () => root.render(<App ctx={ctx as never} />));
    expect(get).toHaveBeenCalledWith({
      placeId: "", paneId: "", tabId: "", scopeKey: "docs:res-1",
      resourceId: "res-1", projectId: "proj-1",
    });
    expect(store.get(navigatorCollapsedAtom)).toBe(true);

    await act(async () => {
      store.set(navigatorCollapsedAtom, false);
      await mounted.state?.flush();
    });
    expect(set).toHaveBeenCalledOnce();
    expect(set.mock.calls[0][0]).toMatchObject({
      placeId: "", paneId: "", tabId: "", scopeKey: "docs:res-1",
      resourceId: "res-1", projectId: "proj-1",
    });
    expect(JSON.parse(set.mock.calls[0][0].valueJson).navigatorCollapsed).toBe(false);
    await act(async () => root.unmount());
  });

  it("keeps a resource-independent fallback slot global", async () => {
    const container = document.createElement("div");
    const root = createRoot(container);
    const get = vi.fn().mockResolvedValue(null);
    const ctx = { projectId: "proj-1", sdk: { appletState: { get, set: vi.fn() } } };

    await act(async () => root.render(<App ctx={ctx as never} />));
    expect(get).toHaveBeenCalledWith({
      placeId: "", paneId: "", tabId: "", scopeKey: "docs:_",
      resourceId: "", projectId: "",
    });
    await act(async () => root.unmount());
  });
});
