// @vitest-environment jsdom
// Docs CSV sheets (owner, 2026-11-25): with formatting off the toolbar shows
// "Turn on formatting" in the place of the formatting tools; with it on, the
// copied formatting tools are back and Bold reaches onToggleStyle.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import SpreadsheetToolbar, { type SpreadsheetToolbarProps } from "./SpreadsheetToolbar";
import { SHEET_STRINGS } from "../sheet-strings";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} unobserve() {} });
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

function props(cellStyles: boolean, extra: Partial<SpreadsheetToolbarProps> = {}): SpreadsheetToolbarProps {
  const noop = () => undefined;
  return new Proxy(
    {
      dsType: "csv",
      activeStyle: {},
      activeNumberFormat: {},
      isDirty: false,
      autoSave: true,
      pendingStyleCount: 0,
      capabilities: { formulas: true, cellStyles, undo: false, redo: false, views: cellStyles, multiSheet: false },
      ...extra,
    } as Record<string, unknown>,
    { get: (target, key) => (key in target ? target[key as string] : typeof key === "string" && key.startsWith("on") ? noop : undefined) },
  ) as unknown as SpreadsheetToolbarProps;
}

const q = (selector: string) => container.querySelector<HTMLButtonElement>(selector);

describe("Docs CSV toolbar formatting", () => {
  it("formatting off: no formatting tools, the Turn on formatting button in their place", () => {
    const onClick = vi.fn();
    act(() => root.render(<SpreadsheetToolbar {...props(false, { turnOnFormatting: { label: SHEET_STRINGS.formatting.turnOn, hint: SHEET_STRINGS.formatting.hint, onClick } })} />));
    expect(q(".spreadsheet-toolbar__btn--bold")).toBeNull();
    const button = q(".spreadsheet-toolbar__btn--turn-on-formatting")!;
    expect(button.textContent).toBe("Turn on formatting");
    expect(button.title).toBe("Adds a small file next to this sheet to remember styles.");
    act(() => button.click());
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("formatting on: the formatting tools are back and Bold reaches the handler", () => {
    const onToggleStyle = vi.fn();
    act(() => root.render(<SpreadsheetToolbar {...props(true, { onToggleStyle, turnOnFormatting: { label: "x", hint: "y", onClick: vi.fn() } })} />));
    expect(q(".spreadsheet-toolbar__btn--turn-on-formatting")).toBeNull();
    act(() => q(".spreadsheet-toolbar__btn--bold")!.click());
    expect(onToggleStyle).toHaveBeenCalledWith("bold");
  });
});
