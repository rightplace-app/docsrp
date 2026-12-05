// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import DocsImagePreview from "./DocsImagePreview";

vi.mock("@tauri-apps/api/core", () => ({ convertFileSrc: (path: string) => "asset://localhost/" + encodeURIComponent(path) }));

it("zooms on the image surface, pans only while captured and resets for another file", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class {
    constructor(private resize: () => void) {}
    observe() { this.resize(); }
    disconnect() {}
  });
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(832);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(632);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const load = (path: string) => {
    act(() => root.render(<DocsImagePreview key={path} path={path} />));
    const image = host.querySelector("img")!;
    Object.defineProperties(image, { naturalWidth: { value: 1600 }, naturalHeight: { value: 1200 } });
    act(() => { image.dispatchEvent(new Event("load")); });
    return image;
  };
  try {
    const image = load("/docs/one.webp");
    const stage = host.querySelector<HTMLElement>('[role="region"]')!;
    stage.setPointerCapture = vi.fn();
    stage.getBoundingClientRect = () => new DOMRect(10, 20, 832, 632);
    const pointer = (type: string, x: number) => {
      const event = new MouseEvent(type, { bubbles: true, clientX: x, clientY: 300 });
      Object.defineProperty(event, "pointerId", { value: 3 });
      act(() => { stage.dispatchEvent(event); });
    };
    expect(image.style.transform).toContain("scale(0.5)");
    const wheel = new WheelEvent("wheel", { deltaY: -200, clientX: 526, clientY: 336, cancelable: true });
    act(() => { stage.dispatchEvent(wheel); });
    expect(wheel.defaultPrevented).toBe(true);
    expect(image.style.transform).toContain("translate(-");
    const beforeDrag = image.style.transform;
    pointer("pointerdown", 500);
    pointer("pointermove", 650);
    expect(stage.setPointerCapture).toHaveBeenCalledWith(3);
    const afterDrag = image.style.transform;
    expect(afterDrag).not.toBe(beforeDrag);
    pointer("pointercancel", 650);
    pointer("pointermove", 300);
    expect(image.style.transform).toBe(afterDrag);
    act(() => host.querySelector<HTMLButtonElement>('[title="Actual size (100%)"]')!.click());
    expect(image.style.transform).toContain("scale(1)");
    act(() => host.querySelector<HTMLButtonElement>('[title="Fit to window"]')!.click());
    expect(image.style.transform).toContain("scale(0.5)");
    act(() => host.querySelector<HTMLButtonElement>('[title="Zoom in"]')!.click());
    expect(image.style.transform).toContain("scale(0.625)");
    expect(load("/docs/two.png").style.transform).toContain("scale(0.5)");
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});
