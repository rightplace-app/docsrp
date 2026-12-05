// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import { useSlashCommandItems } from "./useSlashCommandItems";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function items(prompt: ReturnType<typeof vi.fn> | undefined, suggestLinks: boolean) {
  let getItems!: (query: string) => Array<{ id: string; action: (editor: unknown) => unknown }>;
  function Probe() {
    getItems = useSlashCommandItems("/docs", prompt as never, suggestLinks) as typeof getItems;
    return null;
  }
  const container = document.createElement("div");
  const root = createRoot(container);
  act(() => root.render(createElement(Probe)));
  const found = getItems("").find((item) => item.id === "wiki-link");
  act(() => root.unmount());
  return found;
}

function fakeEditor() {
  const run = vi.fn();
  const insertContent = vi.fn(() => ({ run }));
  const chain = { focus: () => ({ insertContent }) };
  return { editor: { chain: () => chain }, insertContent, run };
}

describe("slash menu: Link to doc", () => {
  it("with [[ autocomplete in the host editor it types [[ and asks for no name", async () => {
    const prompt = vi.fn(async () => ({ target: "x" }));
    const item = items(prompt, true)!;
    const { editor, insertContent, run } = fakeEditor();
    await item.action(editor);
    expect(insertContent).toHaveBeenCalledWith("[[");
    expect(run).toHaveBeenCalled();
    expect(prompt).not.toHaveBeenCalled();
  });

  it("an older host editor keeps the prompt", async () => {
    const prompt = vi.fn(async () => ({ target: "Plan" }));
    const item = items(prompt, false)!;
    const { editor, insertContent } = fakeEditor();
    await item.action(editor);
    expect(prompt).toHaveBeenCalled();
    expect(insertContent).toHaveBeenCalledWith({ type: "wikiLink", attrs: { target: "Plan", resourceId: "" } });
  });

  it("without either there is no Link to doc item", () => {
    expect(items(undefined, false)).toBeUndefined();
  });
});
