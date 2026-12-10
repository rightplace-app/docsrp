// @vitest-environment jsdom
import React, { act, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import ProtectedNoteNotice from "./ProtectedNoteNotice";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const view = {
  getValue: vi.fn(), setValue: vi.fn(), setPosition: vi.fn(), revealLineInCenter: vi.fn(), focus: vi.fn(),
  createDecorationsCollection: vi.fn(() => ({ clear: vi.fn() })),
  onDidChangeModelContent: vi.fn((_listener: (ev: unknown) => void) => ({ dispose: vi.fn() })),
};
vi.mock("@rightplace/code-editor", () => ({
  CodeEditor({ defaultValue, onMount }: { defaultValue: string; onMount: (instance: unknown) => void }) {
    useEffect(() => {
      view.getValue.mockReturnValue(defaultValue);
      onMount(view);
    }, []);
    return <div data-testid="editor" />;
  },
}));

it("marks the first changed line and keeps the same source editor after a repair", () => {
  const host = document.createElement("div");
  const root = createRoot(host);
  const onChange = vi.fn();
  const raw = "\uFEFF# Test\r\n\r\n<!-- note -->\nEnd\r\n";
  act(() => root.render(<ProtectedNoteNotice text={raw} line={3} onChange={onChange} />));
  const editor = host.querySelector('[data-testid="editor"]');
  expect(onChange).not.toHaveBeenCalled();
  expect(view.createDecorationsCollection.mock.calls[0]).toMatchObject([[{ range: { startLineNumber: 3 } }]]);
  act(() => host.querySelector("button")!.click());
  expect(view.setPosition).toHaveBeenCalledWith({ lineNumber: 3, column: 1 });
  expect(view.focus).toHaveBeenCalled();
  const repaired = raw.replace("<!-- note -->", "Note");
  view.getValue.mockReturnValue("# Test\n\nNote\nEnd\n");
  view.onDidChangeModelContent.mock.calls[0][0]({ changes: [{
    range: { startLineNumber: 3, startColumn: 1, endLineNumber: 3, endColumn: 14 }, text: "Note",
  }] });
  expect(onChange).toHaveBeenCalledWith(repaired);
  act(() => root.render(<ProtectedNoteNotice text={repaired} line={null} onChange={onChange} />));
  expect(host.querySelector('[role="status"]')).toBeNull();
  expect(host.querySelector('[data-testid="editor"]')).toBe(editor);
  expect(view.createDecorationsCollection.mock.results[0].value.clear).toHaveBeenCalled();
  act(() => root.unmount());
});
