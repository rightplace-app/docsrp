// @vitest-environment jsdom
// The app's find bar over what Docs searches itself: a table read a part at a time, a code editor, the lines of a PDF.
import { act, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const monaco = vi.hoisted(() => ({ instance: null as unknown }));
vi.mock("@rightplace/code-editor", async () => {
  const { useEffect } = await import("react");
  return { CodeEditor: ({ onMount }: { onMount?: (editor: unknown) => void }) => { useEffect(() => { onMount?.(monaco.instance); }, []); return <textarea className="editor" />; } };
});

import { pageText } from "../pdf/lib/page-text";
import { pageLines } from "../pdf/use-pdf-find";
import { FindBar } from "./find-state";
import { FindableCodeEditor } from "./FindableCodeEditor";
import { useGridFind, type FindRow } from "./use-grid-find";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let container: HTMLDivElement, root: Root;
beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); });

const pause = (ms: number) => act(async () => { await new Promise((done) => setTimeout(done, ms)); });
const press = (target: Element, key: string, more: KeyboardEventInit = {}) => act(async () => {
  target.dispatchEvent(new KeyboardEvent("keydown", { key, code: `Key${key.toUpperCase()}`, metaKey: true, bubbles: true, cancelable: true, ...more }));
});
const type = (label: string, value: string) => act(async () => {
  const field = container.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, value);
  field.dispatchEvent(new Event("input", { bubbles: true }));
});
const count = () => container.querySelector(".comp-find-bar__count")?.textContent;
const click = (selector: string) => act(async () => container.querySelector<HTMLButtonElement>(selector)!.click());

function Grid({ rows, content }: { rows: string[][]; content: unknown }) {
  const table = useRef<HTMLDivElement>(null);
  const { find, bar } = useGridFind({
    root: table, enabled: true, rowHeight: 28, content,
    read: async function* () {
      for (const [position, cells] of rows.entries()) {
        yield [{ key: String(position), position, cells: cells.map((text, i) => ({ column: `c${i}`, name: `${"AB"[i]}${position + 1}`, text })) } satisfies FindRow];
      }
    },
  });
  return (
    <div ref={table}>
      {find.open && FindBar && <FindBar {...bar} />}
      <div className="comp-smart-table__scroll"><table><tbody>
        {rows.map((cells, row) => <tr key={row}>{cells.map((text, i) => <td key={i} data-row-key={row} data-col-id={`c${i}`}>{text}</td>)}</tr>)}
      </tbody></table></div>
    </div>
  );
}

it("finds the cells of a table, goes round them, and keeps its place when the rows change", async () => {
  const marked = () => [...container.querySelectorAll<HTMLElement>("td[data-docs-find]")].map((cell) => `${cell.textContent}:${cell.dataset.docsFind}`);
  await act(async () => root.render(<Grid rows={[["Seoul", "x"], ["y", "Seoul city"], ["z", "none"]]} content={1} />));
  await press(document.body, "f");
  await type("Find", "seoul");
  await pause(200);
  expect(count()).toBe("1 of 2");
  expect(marked()).toEqual(["Seoul:now", "Seoul city:hit"]);
  expect([...container.querySelectorAll(".comp-find-bar__where")].map((place) => place.textContent)).toEqual(["A1", "B2"]);
  await click('button[aria-label="Next"]');
  expect(marked()).toEqual(["Seoul:hit", "Seoul city:now"]);
  await act(async () => root.render(<Grid rows={[["Seoul", "Seoul"], ["y", "Seoul city"], ["z", "none"]]} content={2} />));
  await pause(200);
  expect(count()).toBe("3 of 3");
  await press(container.querySelector("input")!, "Escape", { metaKey: false });
  expect(container.querySelector(".comp-find-bar")).toBeNull();
  expect(marked()).toEqual([]);
}, 20_000);

/** As much of the editor as the find asks for. */
function editorOf(text: string) {
  type Range = { startLineNumber: number; startColumn: number; endColumn: number };
  let lines = text.split("\n");
  let selection = { startLineNumber: 1, startColumn: 1, endColumn: 1 };
  const listeners = new Set<() => void>(), none = { dispose() {} };
  const model = {
    getLinesContent: () => [...lines], getLineContent: (n: number) => lines[n - 1], getLineCount: () => lines.length,
    getValueInRange: (r: Range) => lines[r.startLineNumber - 1].slice(r.startColumn - 1, r.endColumn - 1),
  };
  return {
    text: () => lines.join("\n"), selected: () => selection,
    getModel: () => model,
    getSelection: () => ({ ...selection, getStartPosition: () => ({ lineNumber: selection.startLineNumber, column: selection.startColumn }) }),
    setSelection: (r: Range) => { selection = r; },
    revealRangeInCenterIfOutsideViewport() {}, pushUndoStop() {}, onDidChangeModel: () => none,
    createDecorationsCollection: () => ({ clear() {} }),
    onDidChangeModelContent: (listener: () => void) => { listeners.add(listener); return { dispose: () => { listeners.delete(listener); } }; },
    executeEdits: (_source: string, edits: { range: Range; text: string }[]) => {
      lines = [...lines];
      for (const { range, text: put } of [...edits].reverse()) {
        const line = lines[range.startLineNumber - 1];
        lines[range.startLineNumber - 1] = line.slice(0, range.startColumn - 1) + put + line.slice(range.endColumn - 1);
      }
      for (const listener of listeners) listener();
    },
  };
}

it("takes Cmd+F before the code editor does, and replaces one after the other, then all", async () => {
  const editor = editorOf("cat cat\ndog cat");
  monaco.instance = editor;
  const heard = vi.fn();
  await act(async () => root.render(<FindableCodeEditor />));
  container.querySelector(".editor")!.addEventListener("keydown", heard);
  await press(container.querySelector(".editor")!, "f");
  expect(heard).not.toHaveBeenCalled();
  await type("Find", "cat");
  expect(count()).toBe("1 of 3");
  await click('button[aria-label="Replace"]');
  await type("Replace with", "cats");
  await click(".comp-find-bar__replace-one");
  expect(editor.text()).toBe("cats cat\ndog cat");
  expect(editor.selected()).toMatchObject({ startLineNumber: 1, startColumn: 6 });
  await type("Replace with", "hen");
  await click(".comp-find-bar__replace-all");
  expect(editor.text()).toBe("hens hen\ndog hen");
});

it("does not offer to replace in a file that is only read", async () => {
  monaco.instance = editorOf("cat");
  await act(async () => root.render(<FindableCodeEditor readOnly />));
  await press(container.querySelector(".editor")!, "f");
  expect(container.querySelector('button[aria-label="Replace"]')).toBeNull();
});

it("reads the lines of a PDF page with their places in its text", () => {
  expect(pageLines(2, [{ str: "Total" }, { str: " due", hasEOL: true }, { str: "", hasEOL: true }, { str: "42" }])).toEqual([
    { page: 2, start: 0, text: "Total due" }, { page: 2, start: 9, text: "42" },
  ]);
});

it("reads a PDF page's text where a stream cannot be iterated (WebKit)", async () => {
  const parts = [{ items: [{ str: "First " }], styles: { a: 1 }, lang: "en" }, { items: [{ str: "harbor" }], styles: { b: 2 }, lang: null }];
  const page = { streamTextContent: () => ({ getReader: () => ({ read: async () => (parts.length ? { value: parts.shift(), done: false } : { value: undefined, done: true }) }) }) };
  expect(await pageText(page as unknown as Parameters<typeof pageText>[0])).toEqual({ items: [{ str: "First " }, { str: "harbor" }], styles: { a: 1, b: 2 }, lang: "en" });
});
