// @vitest-environment jsdom
// Docs' own tree rename input (DocsEditorPanel renderTreeNode): it shows the
// name without the hidden extension; the rule adds the extension back.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import DocsRenameInput from "./DocsRenameInput";
import { displayName, renamedEntryName } from "../lib/docs-nav";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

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

function input(): HTMLInputElement {
  return container.querySelector<HTMLInputElement>(".comp-docs-nav__rename-input")!;
}

function typeAndPress(value: string, key: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(input(), value);
    input().dispatchEvent(new Event("input", { bubbles: true }));
  });
  act(() => {
    input().dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
  });
}

function mount(name: string, type: "file" | "folder") {
  const onConfirm = vi.fn();
  const onCancel = vi.fn();
  act(() => root.render(<DocsRenameInput initial={displayName(name, type)} onConfirm={onConfirm} onCancel={onCancel} />));
  return { onConfirm, onCancel };
}

describe("Docs tree rename input", () => {
  it.each([
    ["Plan.md", "file", "Plan", "Roadmap", "Roadmap.md"],
    ["Plan.md", "file", "Plan", "Roadmap.md", "Roadmap.md"],
    ["Budget.csv", "file", "Budget", "report.v2", "report.v2.csv"],
    ["Flow.rpcanvas", "file", "Flow", "Launch", "Launch.rpcanvas"],
    ["v1.2", "folder", "v1.2", "v2.0 final", "v2.0 final"],
    ["scan.pdf", "file", "scan.pdf", "contract", "contract.pdf"],
  ] as const)("%s shows %s; %s saves as %s", (name, type, shown, typed, saved) => {
    const { onConfirm } = mount(name, type);
    expect(input().value).toBe(shown);
    expect(document.activeElement).toBe(input());
    typeAndPress(typed, "Enter");
    expect(onConfirm).toHaveBeenCalledWith(typed);
    expect(renamedEntryName(name, onConfirm.mock.calls[0][0], type)).toBe(saved);
  });

  it("an unchanged name or Escape cancels; blur after Enter does not rename twice", () => {
    let { onConfirm, onCancel } = mount("Plan.md", "file");
    typeAndPress("Plan", "Enter");
    expect(onConfirm).not.toHaveBeenCalled();
    expect(onCancel).toHaveBeenCalledTimes(1);
    act(() => root.render(<></>));
    ({ onConfirm, onCancel } = mount("Budget.csv", "file"));
    typeAndPress("Other", "Escape");
    act(() => input().dispatchEvent(new FocusEvent("blur")));
    expect(onConfirm).not.toHaveBeenCalled();
    expect(onCancel).toHaveBeenCalledTimes(1);
  });
});
