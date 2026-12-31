// @vitest-environment jsdom
import type { AppletCtx } from "@rightplace/applet-sdk/v2";
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import HtmlEditorPanel from "./HtmlEditorPanel";
import { pathJoin, pathSeparator } from "./lib/path-utils";

vi.mock("@rightplace/ui", async (original) => ({ ...(await original<object>()), SegmentedToggle: () => null }));
vi.mock("@rightplace/code-editor", () => ({ CodeEditor: () => null }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it("follows sibling and nested links from the sandboxed HTML preview", async () => {
  const folder = pathSeparator === "/" ? "/docs" : "C:\\docs";
  const index = pathJoin(folder, "guide", "index.html");
  const sibling = pathJoin(folder, "guide", "a.html");
  const nested = pathJoin(folder, "guide", "bar", "foo.html");
  const pages: Record<string, string> = {
    [index]: '<a href="a.html"><span>Sibling</span></a>',
    [sibling]: '<a href="bar/foo.html">Nested</a>',
    [nested]: "<h1>Nested page</h1>",
  };
  const readFile = vi.fn(async (path: string) => pages[path]);
  const onOpen = vi.fn();
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const ctx = {} as AppletCtx;

  function Preview() {
    const [path, setPath] = useState(index);
    return (
      <HtmlEditorPanel
        key={path}
        ctx={ctx}
        filePath={path}
        folderPath={folder}
        readFile={readFile}
        writeFile={vi.fn()}
        onOpenFile={async (target) => {
          onOpen(target);
          setPath(target);
        }}
      />
    );
  }

  function getPreviewMarkup() {
    const iframe = container.querySelector("iframe")!;
    expect(iframe.getAttribute("src")).toBe("/_rp-html-preview.html");
    expect(iframe.hasAttribute("srcdoc")).toBe(false);
    const post = vi.spyOn(iframe.contentWindow!, "postMessage").mockImplementation(() => {});
    const ready = new MessageEvent("message", { data: { type: "rp-html-preview:ready" }, source: iframe.contentWindow });
    window.dispatchEvent(ready);
    const sent = post.mock.calls[0]?.[0] as { type: string; html: string };
    expect(sent.type).toBe("rp-html-preview:render");
    post.mockRestore();
    return sent.html;
  }

  async function clickPreview(selector: string) {
    const iframe = container.querySelector("iframe")!;
    expect(iframe.getAttribute("sandbox")).toBe("allow-scripts");
    const frame = iframe.contentWindow as Window & typeof globalThis;
    // DOMParser leaves scripts inert. Run the preview's controller exactly
    // once with a deterministic postMessage bridge for jsdom.
    const preview = new DOMParser().parseFromString(getPreviewMarkup(), "text/html");
    const script = preview.querySelector("script")!;
    const controller = script.textContent!;
    script.remove();
    frame.document.open();
    frame.document.write(preview.documentElement.outerHTML);
    frame.document.close();
    const send = (data: unknown, source: Window) => {
      const message = new MessageEvent("message", { data });
      Object.defineProperty(message, "source", { value: source });
      window.dispatchEvent(message);
    };
    const forged = vi.fn();
    const frameErrors: unknown[] = [];
    frame.addEventListener("error", (error) => frameErrors.push(error.error));
    new Function("document", "window", "parent", "Element", controller)(
      frame.document,
      frame,
      {
        postMessage: (data: unknown) => {
          send(data, window);
          forged(onOpen.mock.calls.length);
          send(data, frame);
        },
      },
      frame.Element,
    );
    const clicksBefore = onOpen.mock.calls.length;
    const click = new frame.MouseEvent("click", { bubbles: true, cancelable: true });
    await act(async () => frame.document.querySelector(selector)!.dispatchEvent(click));
    expect(click.defaultPrevented).toBe(true);
    expect(frameErrors).toEqual([]);
    expect(forged).toHaveBeenCalledWith(clicksBefore);
  }

  try {
    await act(async () => root.render(<Preview />));
    await clickPreview("span");
    expect(onOpen).toHaveBeenLastCalledWith(sibling);
    await clickPreview("a");
    expect(onOpen).toHaveBeenLastCalledWith(nested);
    expect(onOpen).toHaveBeenCalledTimes(2);
    expect(getPreviewMarkup()).toContain("<h1>Nested page</h1>");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it.each([
  ["resource_file_unavailable: /docs/gone.html", 1],
  ["permission denied", 0],
])("shows no empty document when the read fails with %s", async (message, unavailableCalls) => {
  const readFile = vi.fn(async () => { throw new Error(message); });
  const writeFile = vi.fn();
  const onUnavailable = vi.fn();
  const container = document.createElement("div");
  const root = createRoot(container);
  await act(async () => root.render(
    <HtmlEditorPanel ctx={{} as AppletCtx} filePath="/docs/gone.html" folderPath="/docs"
      readFile={readFile} writeFile={writeFile} onUnavailable={onUnavailable} />,
  ));
  expect(readFile).toHaveBeenCalledWith("/docs/gone.html", "/docs", { errorPresentation: "caller" });
  expect(onUnavailable).toHaveBeenCalledTimes(unavailableCalls);
  expect(container.querySelector('[role="alert"]')?.textContent).toBe("Could not read this file.");
  expect(container.querySelector("iframe")).toBeNull();
  await act(async () => root.unmount());
  expect(writeFile).not.toHaveBeenCalled();
});
