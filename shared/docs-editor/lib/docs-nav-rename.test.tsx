// @vitest-environment jsdom
// The inline rename of the real shared FileNavigator with Docs' opt-in
// `renameText`: the input shows the name without the hidden extension, and
// Docs' rule adds it back (DocsEditorPanel handleRename).

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FileNavigator, type FileNode } from "@rightplace/file-navigator";

import { displayName, renamedEntryName } from "./docs-nav";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const nodes: FileNode[] = [
  { id: "/d/Plan.md", name: "Plan.md", type: "file" },
  { id: "/d/Imported.MARKDOWN", name: "Imported.MARKDOWN", type: "file" },
  { id: "/d/Budget.csv", name: "Budget.csv", type: "file" },
  { id: "/d/Flow.rpcanvas", name: "Flow.rpcanvas", type: "file" },
  { id: "/d/v1.2", name: "v1.2", type: "folder", children: [] },
  { id: "/d/scan.pdf", name: "scan.pdf", type: "file" },
];

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => { cb(0); return 0; });
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

function renameInput(): HTMLInputElement {
  const input = container.querySelector<HTMLInputElement>(".comp-tree-node__rename-input");
  if (!input) throw new Error("no rename input");
  return input;
}

function type(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  act(() => {
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
}

function mount(renamingId: string, onRename: (id: string, name: string) => void, renameText?: (n: FileNode) => string) {
  act(() => {
    root.render(
      <FileNavigator data={nodes} renamingId={renamingId} onRename={onRename} onRenameCancel={() => undefined}
        renameText={renameText} />,
    );
  });
}

describe("Docs inline rename through the shared navigator", () => {
  it.each([
    ["/d/Plan.md", "Plan", "Roadmap", "Roadmap.md"],
    ["/d/Imported.MARKDOWN", "Imported", "Plan.v2", "Plan.v2.MARKDOWN"],
    ["/d/Budget.csv", "Budget", "Budget.csv", "Budget.csv"],
    ["/d/Flow.rpcanvas", "Flow", "report.v2", "report.v2.rpcanvas"],
    ["/d/v1.2", "v1.2", "v2.0 final", "v2.0 final"],
    ["/d/scan.pdf", "scan.pdf", "contract", "contract.pdf"],
  ])("%s: the input shows %s; typing %s saves %s", (id, shown, typed, saved) => {
    const node = nodes.find((n) => n.id === id)!;
    const onRename = vi.fn();
    mount(id, onRename, (n) => displayName(n.name, n.type));
    const input = renameInput();
    expect(input.value).toBe(shown);
    type(input, typed);
    if (typed === shown) {
      expect(onRename).not.toHaveBeenCalled();
      return;
    }
    expect(onRename).toHaveBeenCalledWith(id, typed);
    expect(renamedEntryName(node.name, onRename.mock.calls[0][1], node.type)).toBe(saved);
  });

  it("an unchanged name is a cancel, not a rename", () => {
    const onRename = vi.fn();
    mount("/d/Plan.md", onRename, (n) => displayName(n.name, n.type));
    type(renameInput(), "Plan");
    expect(onRename).not.toHaveBeenCalled();
  });

  it("without renameText other navigator users still see the full name", () => {
    const onRename = vi.fn();
    mount("/d/Plan.md", onRename);
    expect(renameInput().value).toBe("Plan.md");
  });
});
