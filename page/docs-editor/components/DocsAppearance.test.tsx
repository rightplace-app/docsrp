// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import DocsAppearance, { APPEARANCE_STRINGS } from "./DocsAppearance";
import { APPEARANCE_STATE_KEY } from "../lib/content-width";
import { MARKDOWN_TEXT_SIZE_KEY } from "../lib/markdown-text-size";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
const rows = new Map<string, string>();
const ctx = {
  sdk: {
    appletState: {
      get: vi.fn(async (a: { scopeKey: string }) => rows.get(a.scopeKey) ?? null),
      set: vi.fn(async (a: { scopeKey: string; valueJson: string }) => { rows.set(a.scopeKey, a.valueJson); }),
    },
  },
} as never;

beforeEach(() => {
  rows.clear();
  vi.clearAllMocks();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const slider = () => container.querySelector<HTMLInputElement>(".comp-docs-appearance__slider")!;
const reset = () => container.querySelector<HTMLButtonElement>(".comp-docs-appearance__reset")!;

async function render() {
  await act(async () => {
    root.render(<DocsAppearance ctx={ctx} />);
  });
}

function drag(value: number) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(slider(), String(value));
    slider().dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("Docs Appearance: Content width", () => {
  it("shows the default 46em with Reset disabled", async () => {
    await render();
    expect(container.textContent).toContain(APPEARANCE_STRINGS.width);
    expect(slider().value).toBe("46");
    expect(container.querySelector(".comp-docs-appearance__value")!.textContent).toBe("46em");
    expect(reset().disabled).toBe(true);
  });

  it("starts from the stored width", async () => {
    rows.set(APPEARANCE_STATE_KEY, JSON.stringify({ contentWidth: 70 }));
    await render();
    expect(slider().value).toBe("70");
    expect(reset().disabled).toBe(false);
  });

  it("moving the slider stores the width; Reset returns to the default", async () => {
    await render();
    drag(64);
    expect(container.querySelector(".comp-docs-appearance__value")!.textContent).toBe("64em");
    expect(JSON.parse(rows.get(APPEARANCE_STATE_KEY)!)).toEqual({ contentWidth: 64 });
    await act(async () => {
      reset().click();
    });
    expect(slider().value).toBe("46");
    expect(JSON.parse(rows.get(APPEARANCE_STATE_KEY)!)).toEqual({ contentWidth: 46 });
  });

  it("has stable BEM classes and no hardcoded text size", async () => {
    await render();
    expect(container.querySelector(".comp-docs-appearance")).not.toBeNull();
    expect(container.innerHTML).not.toMatch(/text-(xs|sm|\[)/);
  });
});

describe("Docs Appearance: Markdown text size", () => {
  it("shows 120% with Reset disabled when no size has been saved", async () => {
    await render();
    const size = container.querySelector<HTMLInputElement>("#docs-markdown-text-size")!;
    const reset = container.querySelector<HTMLButtonElement>('[aria-label="Reset text size"]')!;
    expect(size.value).toBe("120");
    expect(reset.disabled).toBe(true);
    expect(rows.has(MARKDOWN_TEXT_SIZE_KEY)).toBe(false);
  });

  it("preserves an explicitly saved 125% and resets text size independently of width", async () => {
    rows.set(APPEARANCE_STATE_KEY, JSON.stringify({ contentWidth: 70 }));
    rows.set(MARKDOWN_TEXT_SIZE_KEY, "125");
    await render();

    const size = container.querySelector<HTMLInputElement>("#docs-markdown-text-size")!;
    const resetSize = container.querySelector<HTMLButtonElement>('[aria-label="Reset text size"]')!;
    expect(container.textContent).toContain(APPEARANCE_STRINGS.markdown);
    expect(size.value).toBe("125");
    expect(resetSize.disabled).toBe(false);

    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    await act(async () => {
      setter.call(size, "140");
      size.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(rows.get(MARKDOWN_TEXT_SIZE_KEY)).toBe("140");

    await act(async () => resetSize.click());
    expect(size.value).toBe("120");
    expect(resetSize.disabled).toBe(true);
    expect(rows.get(MARKDOWN_TEXT_SIZE_KEY)).toBe("120");
    expect(slider().value).toBe("70");
    expect(rows.get(APPEARANCE_STATE_KEY)).toBe(JSON.stringify({ contentWidth: 70 }));
  });
});

describe("Docs Appearance: Editor background", () => {
  const card = (value: string) => container.querySelector<HTMLButtonElement>(`.comp-docs-appearance__background-card[data-value='${value}']`)!;

  it("follows light/dark mode by default and saves the theme option when chosen", async () => {
    await render();
    expect(card("mode").getAttribute("aria-checked")).toBe("true");
    expect(card("theme").getAttribute("aria-checked")).toBe("false");
    await act(async () => { card("theme").click(); });
    expect(card("theme").getAttribute("aria-checked")).toBe("true");
    expect([...rows.values()].some((v) => v.includes("theme"))).toBe(true);
  });
});
