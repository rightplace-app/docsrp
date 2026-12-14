// @vitest-environment jsdom
// The inline title above a note: the title IS the file name, so forbidden characters never enter
// it, pasted text is cleaned, Enter/blur rename, Esc and an empty title restores the old name.
// A long title wraps (a textarea), but a line break never enters it.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import DocsInlineTitle, { REMOVED_CHARACTERS_NOTICE, type TitleCommitResult } from "./DocsInlineTitle";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
});

const input = () => container.querySelector<HTMLTextAreaElement>(".comp-docs-inline-title__input")!;
const notice = () => container.querySelector(".comp-docs-inline-title__notice")!.textContent;

function mount(onCommit: (title: string) => Promise<TitleCommitResult>, title = "Plan") {
  act(() => root.render(<DocsInlineTitle title={title} onCommit={onCommit} />));
}

function setValue(value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
  act(() => {
    setter.call(input(), value);
    input().dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function key(name: string) {
  act(() => {
    input().dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true }));
  });
}

async function flush() {
  await act(async () => {
    await Promise.resolve();
  });
}

describe("DocsInlineTitle", () => {
  it("shows the title and refuses a forbidden character with the short notice", () => {
    mount(vi.fn(async () => ({ ok: true as const })));
    expect(input().value).toBe("Plan");
    const event = new InputEvent("beforeinput", { data: ":", inputType: "insertText", bubbles: true, cancelable: true });
    act(() => { input().dispatchEvent(event); });
    expect(event.defaultPrevented).toBe(true);
    expect(notice()).toBe('":" can\'t be used in a title.');
    const fine = new InputEvent("beforeinput", { data: "é", inputType: "insertText", bubbles: true, cancelable: true });
    act(() => { input().dispatchEvent(fine); });
    expect(fine.defaultPrevented).toBe(false);
    const link = new InputEvent("beforeinput", { data: "#", inputType: "insertText", bubbles: true, cancelable: true });
    act(() => { input().dispatchEvent(link); });
    expect(link.defaultPrevented).toBe(true);
  });

  it("clears the notice after about three seconds", () => {
    vi.useFakeTimers();
    mount(vi.fn(async () => ({ ok: true as const })));
    act(() => { input().dispatchEvent(new InputEvent("beforeinput", { data: "*", inputType: "insertText", bubbles: true, cancelable: true })); });
    expect(notice()).not.toBe("");
    act(() => { vi.advanceTimersByTime(3100); });
    expect(notice()).toBe("");
  });

  it("removes refused characters from pasted text and says so", () => {
    mount(vi.fn(async () => ({ ok: true as const })), "");
    const paste = new Event("paste", { bubbles: true, cancelable: true }) as Event & { clipboardData: unknown };
    paste.clipboardData = { getData: () => "Q1: plan/2026" };
    act(() => { input().dispatchEvent(paste); });
    expect(input().value).toBe("Q1 plan2026");
    expect(notice()).toBe(REMOVED_CHARACTERS_NOTICE);
  });

  it("is a textarea that wraps a long title, and a line break never enters it", () => {
    mount(vi.fn(async () => ({ ok: true as const })));
    expect(input().tagName).toBe("TEXTAREA");
    setValue("First line\nsecond\r\nthird");
    expect(input().value).toBe("First line second third");
    const lineBreak = new InputEvent("beforeinput", { inputType: "insertLineBreak", bubbles: true, cancelable: true });
    act(() => { input().dispatchEvent(lineBreak); });
    expect(lineBreak.defaultPrevented).toBe(true);
    const paragraph = new InputEvent("beforeinput", { inputType: "insertParagraph", bubbles: true, cancelable: true });
    act(() => { input().dispatchEvent(paragraph); });
    expect(paragraph.defaultPrevented).toBe(true);
  });

  it("Enter renames with the trimmed title", async () => {
    const onCommit = vi.fn(async () => ({ ok: true as const }));
    mount(onCommit);
    setValue("  Roadmap  ");
    key("Enter");
    await flush();
    expect(onCommit).toHaveBeenCalledWith("Roadmap");
  });

  it("Esc restores the old name without renaming; an empty title restores it and asks for one", async () => {
    const onCommit = vi.fn(async () => ({ ok: true as const }));
    mount(onCommit);
    setValue("Draft");
    key("Escape");
    expect(input().value).toBe("Plan");
    expect(onCommit).not.toHaveBeenCalled();
    setValue("   ");
    key("Enter");
    await flush();
    expect(input().value).toBe("Plan");
    expect(notice()).toBe("A title is required.");
    expect(onCommit).not.toHaveBeenCalled();
  });

  it("an unchanged title does nothing", async () => {
    const onCommit = vi.fn(async () => ({ ok: true as const }));
    mount(onCommit);
    key("Enter");
    await flush();
    expect(onCommit).not.toHaveBeenCalled();
  });

  it("a refused rename restores the old name and shows why", async () => {
    mount(vi.fn(async () => ({ ok: false as const, message: 'A note named "Roadmap" already exists.' })));
    setValue("Roadmap");
    key("Enter");
    await flush();
    expect(input().value).toBe("Plan");
    expect(notice()).toBe('A note named "Roadmap" already exists.');
  });

  it("follows a title changed from outside (a rename in the tree, another note)", () => {
    mount(vi.fn(async () => ({ ok: true as const })));
    mount(vi.fn(async () => ({ ok: true as const })), "Roadmap");
    expect(input().value).toBe("Roadmap");
  });

  it("Enter renames, then moves the caret into the note; ArrowDown moves without Enter", async () => {
    const onCommit = vi.fn(async () => ({ ok: true as const }));
    const onMoveToBody = vi.fn();
    act(() => root.render(<DocsInlineTitle title="Plan" onCommit={onCommit} onMoveToBody={onMoveToBody} />));
    setValue("Roadmap");
    key("Enter");
    await flush();
    expect(onCommit).toHaveBeenCalledWith("Roadmap");
    expect(onMoveToBody).toHaveBeenCalledTimes(1);
    key("ArrowDown");
    expect(onMoveToBody).toHaveBeenCalledTimes(2);
  });

  it("Enter that finishes IME composition stays in the title", async () => {
    const onCommit = vi.fn(async () => ({ ok: true as const }));
    const onMoveToBody = vi.fn();
    act(() => root.render(<DocsInlineTitle title="Plan" onCommit={onCommit} onMoveToBody={onMoveToBody} />));
    setValue("계획");
    act(() => {
      input().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true, cancelable: true }));
    });
    await flush();
    expect(onCommit).not.toHaveBeenCalled();
    expect(onMoveToBody).not.toHaveBeenCalled();
  });

  it("focus() from the note puts the caret at the end of the title", () => {
    const handle: { current: import("./DocsInlineTitle").DocsInlineTitleHandle | null } = { current: null };
    act(() => root.render(<DocsInlineTitle title="Plan" onCommit={vi.fn()} ref={handle} />));
    act(() => handle.current!.focus());
    expect(document.activeElement).toBe(input());
    expect(input().selectionStart).toBe(4);
  });
});
