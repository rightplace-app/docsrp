// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import type { AppletCtx, AppletStateApi } from "@rightplace/applet-sdk/v2";
import { getAppletUiPersistenceStatus } from "@rightplace/applet-sdk/v2";
import { useNonEditorCloseFlush } from "./non-editor-close-flush";

vi.mock("@rightplace/applet-sdk/v2", () => ({
  flushAppletUiState: vi.fn(async () => {}),
  getAppletUiPersistenceStatus: vi.fn(() => ({ hydrating: false, pending: false, writing: false, errorCode: null })),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function makeCtx() {
  const registered: Array<(a: { signal: AbortSignal }) => Promise<void>> = [];
  const dispose = vi.fn();
  const registerCloseFlush = vi.fn((fn: (a: { signal: AbortSignal }) => Promise<void>) => {
    registered.push(fn);
    return dispose;
  });
  return { ctx: { viewActivity: { registerCloseFlush } } as unknown as AppletCtx, registered, registerCloseFlush, dispose };
}
const stateOk = { flush: vi.fn(async () => {}), getPersistenceStatus: () => ({ pending: false, writing: false, errorCode: null }) } as unknown as AppletStateApi;

function mount(ctx: AppletCtx, state: AppletStateApi, editorMounted: boolean) {
  const root = createRoot(document.createElement("div"));
  function Probe({ m }: { m: boolean }) {
    useNonEditorCloseFlush(ctx, state, m);
    return null;
  }
  act(() => root.render(<Probe m={editorMounted} />));
  return { render: (m: boolean) => act(() => root.render(<Probe m={m} />)), unmount: () => act(() => root.unmount()) };
}

describe("useNonEditorCloseFlush", () => {
  it("registers one flush on a screen without the editor and it resolves (safe to close)", async () => {
    const h = makeCtx();
    const m = mount(h.ctx, stateOk, false);
    expect(h.registerCloseFlush).toHaveBeenCalledTimes(1);
    await expect(h.registered[0]({ signal: new AbortController().signal })).resolves.toBeUndefined();
    m.unmount();
    expect(h.dispose).toHaveBeenCalledTimes(1);
  });

  it("registers nothing while the editor is mounted, and releases its flush when the editor mounts", () => {
    const h = makeCtx();
    const m = mount(h.ctx, stateOk, true);
    expect(h.registerCloseFlush).not.toHaveBeenCalled();
    m.render(false);
    expect(h.registerCloseFlush).toHaveBeenCalledTimes(1);
    m.render(true);
    expect(h.dispose).toHaveBeenCalledTimes(1);
    m.unmount();
  });

  it("never reports safe when the state write is unfinished or failed", async () => {
    for (const bad of [{ pending: true }, { writing: true }, { errorCode: "APPLET_STATE_WRITE_FAILED" }]) {
      const h = makeCtx();
      const state = { flush: vi.fn(async () => {}), getPersistenceStatus: () => ({ pending: false, writing: false, errorCode: null, ...bad }) } as unknown as AppletStateApi;
      const m = mount(h.ctx, state, false);
      await expect(h.registered[0]({ signal: new AbortController().signal })).rejects.toThrow("APPLET_STATE_FLUSH_INCOMPLETE");
      m.unmount();
    }
  });

  it("lets a view close when only its UI state read failed and nothing is pending", async () => {
    for (const errorCode of ["APPLET_UI_STATE_READ_FAILED", "APPLET_UI_STATE_READ_TIMEOUT"]) {
      vi.mocked(getAppletUiPersistenceStatus).mockReturnValueOnce({ revision: 0, hydrating: false, pending: false, writing: false, errorCode });
      const h = makeCtx();
      const m = mount(h.ctx, stateOk, false);
      await expect(h.registered[0]({ signal: new AbortController().signal })).resolves.toBeUndefined();
      m.unmount();
    }
  });

  it("still blocks a UI state write failure or an edit pending after a failed read", async () => {
    for (const bad of [
      { errorCode: "APPLET_STATE_WRITE_FAILED" },
      { errorCode: "APPLET_UI_STATE_READ_FAILED", pending: true },
    ]) {
      vi.mocked(getAppletUiPersistenceStatus).mockReturnValueOnce({ revision: 1, hydrating: false, pending: false, writing: false, ...bad });
      const h = makeCtx();
      const m = mount(h.ctx, stateOk, false);
      await expect(h.registered[0]({ signal: new AbortController().signal })).rejects.toThrow("APPLET_STATE_FLUSH_INCOMPLETE");
      m.unmount();
    }
  });
});
