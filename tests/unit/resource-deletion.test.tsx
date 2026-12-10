// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  syncHandlers: null as null | { onMetaChange?: () => void; onDelete?: () => void },
}));

vi.mock("@rightplace/applet-sdk/v2", () => ({
  useRefreshAppletDataOnToolCompleted: vi.fn(),
}));

vi.mock("../../page/docs-editor/DocsEditorPanel", () => ({
  default: () => <div data-testid="docs-editor">Docs editor</div>,
}));

vi.mock("../../page/docs-editor/adapter/index", () => ({
  createDocsDataSource: () => ({}),
}));

vi.mock("../../page/docs-editor/lib/use-resource-sync", () => ({
  useResourceSync: (
    _resourceId: string,
    handlers: { onMetaChange?: () => void; onDelete?: () => void },
  ) => {
    mocks.syncHandlers = handlers;
    return { markLocalSave: () => {} };
  },
}));

vi.mock("../../page/docs-editor/lib/use-pane-actions", () => ({
  usePaneActions: () => ({
    updateTabMeta: vi.fn(),
    newTab: vi.fn(),
  }),
}));

import DocsPage from "../../page/pages/DocsPage";

let root: Root | null = null;
let container: HTMLDivElement | null = null;

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

beforeEach(() => {
  mocks.syncHandlers = null;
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

describe("DocsPage deletion lifecycle", () => {
  it("waits for initResource before mounting the editor", async () => {
    let finishInit: (() => void) | undefined;
    const initResource = vi.fn(
      () => new Promise<void>((resolve) => {
        finishInit = resolve;
      }),
    );
    const ctx = {
      resourceId: "docs-new-1",
      resourceFolderPath: "/Users/example/project/rightplace/docs/notes",
      methods: {
        "@rightplace/docs.initResource": initResource,
      },
      sdk: {
        events: {
          listen: vi.fn(async () => () => {}),
        },
      },
    };

    await act(async () => {
      root?.render(<DocsPage ctx={ctx as never} state={{} as never} />);
    });

    expect(initResource).toHaveBeenCalledWith({
      resourceId: "docs-new-1",
      folderPath: "/Users/example/project/rightplace/docs/notes",
    });
    expect(container?.textContent).toContain("Preparing Docs");
    expect(container?.textContent).not.toContain("Docs editor");

    await act(async () => finishInit?.());

    expect(container?.textContent).toContain("Docs editor");
  });

  it("unmounts the editor instead of reloading the deleted resource", async () => {
    const ctx = {
      resourceId: "docs-delete-1",
      resourceFolderPath: "rightplace/docs/notes",
      sdk: {
        events: {
          listen: vi.fn(async () => () => {}),
        },
      },
    };

    await act(async () => {
      root?.render(<DocsPage ctx={ctx as never} state={{} as never} />);
    });

    expect(container?.textContent).toContain("Docs editor");

    act(() => {
      mocks.syncHandlers?.onDelete?.();
    });

    expect(container?.textContent).not.toContain("Docs editor");
  });
});
