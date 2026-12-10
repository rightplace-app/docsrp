// @vitest-environment jsdom

import { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  listeners: [] as Array<(event: { payload: unknown }) => void>,
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(
    async (_event: string, listener: (event: { payload: unknown }) => void) => {
      mocks.listeners.push(listener);
      return () => {};
    },
  ),
}));

import { useResourceSync as useDocsResourceSync } from "./use-resource-sync";

let root: Root | null = null;
let container: HTMLDivElement | null = null;
let markLocalSave: (() => void) | null = null;

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function DocsHarness({ onDelete }: { onDelete: () => void }) {
  const sync = useDocsResourceSync("docs-sync-delete-1", { onDelete });
  useEffect(() => {
    markLocalSave = sync.markLocalSave;
  }, [sync]);
  return null;
}


beforeEach(() => {
  mocks.listeners = [];
  markLocalSave = null;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  container?.remove();
  container = null;
});

describe("bundle resource sync deletion lifecycle", () => {
  it("does not suppress Docs deletion after a local save", async () => {
    const onDelete = vi.fn();
    await act(async () => {
      root?.render(<DocsHarness onDelete={onDelete} />);
      await Promise.resolve();
    });

    act(() => {
      markLocalSave?.();
      mocks.listeners[0]?.({
        payload: {
          resourceId: "docs-sync-delete-1",
          projectId: "project-1",
          changeType: "deleted",
        },
      });
    });

    expect(onDelete).toHaveBeenCalledTimes(1);
  });

  it("delivers a content event to the editor, with the reconnected reason (a remote apply must reach the reload-or-keep decision)", async () => {
    const onContentChange = vi.fn();
    let mark: (() => void) | null = null;
    function Harness() {
      const sync = useDocsResourceSync("docs-sync-content-1", { onContentChange });
      useEffect(() => { mark = sync.markLocalSave; }, [sync]);
      return null;
    }
    await act(async () => {
      root?.render(<Harness />);
      await Promise.resolve();
    });
    const emit = (extra: Record<string, unknown> = {}) =>
      act(() => {
        mocks.listeners[0]?.({ payload: { resourceId: "docs-sync-content-1", projectId: "p", changeType: "content", ...extra } });
      });
    emit();
    expect(onContentChange).toHaveBeenCalledTimes(1);
    emit({ reason: "reconnected" });
    expect(onContentChange).toHaveBeenLastCalledWith({ reason: "reconnected" });
    // A native remote apply reaches the editor during the local-save window.
    act(() => { mark?.(); });
    emit({ origin: "remote", paths: ["note.md"] });
    expect(onContentChange).toHaveBeenCalledTimes(3);
    expect(onContentChange).toHaveBeenLastCalledWith({ reason: undefined, paths: ["note.md"] });
    // The legacy own-save echo still uses the desktop suppression window.
    emit();
    expect(onContentChange).toHaveBeenCalledTimes(3);
    emit();
    expect(onContentChange).toHaveBeenCalledTimes(4);
    // Another Resource's event is ignored.
    act(() => { mocks.listeners[0]?.({ payload: { resourceId: "other", projectId: "p", changeType: "content" } }); });
    expect(onContentChange).toHaveBeenCalledTimes(4);
  });
});
