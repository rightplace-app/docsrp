// @vitest-environment jsdom
// The panels in a Docs that several people write: an undo never takes back another's save, a page
// of another account runs no script until asked, and a Word document's links leave the frame alone.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AppletCtx } from "@rightplace/applet-sdk/v2";

const shown = vi.hoisted(() => ({
  viewer: {} as Record<string, any>, options: {} as Record<string, unknown>,
}));
vi.mock("@rightplace/code-editor", () => ({ CodeEditor: () => null }));
vi.mock("./pdf/PdfViewer.js", () => ({ default: (props: Record<string, unknown>) => { shown.viewer = props; return null; } }));
vi.mock("docx-preview", () => ({
  renderAsync: async (_data: unknown, body: HTMLElement, _style: unknown, options: Record<string, unknown>) => {
    shown.options = options;
    body.innerHTML = '<a href="https://example.com/a"><span>web</span></a><a href="#mark">here</a><p id="mark">there</p>';
  },
}));
vi.mock("@rightplace/applet-sdk/v2", () => ({ useBridgedAtomEffect: () => {} }));

import { setDocsCtx } from "../host";
import DocxDocPanel from "./docx/DocxDocPanel";
import DocxViewer from "./docx/DocxViewer";
import HtmlEditorPanel from "./HtmlEditorPanel";
import { CHANGED_BY_OTHER_NOTICE } from "./lib/changed-by-other";
import { sha256BytesHex } from "./lib/guarded-write";
import { withScriptMark } from "./lib/script-mark";
import PdfDocPanel from "./pdf/PdfDocPanel";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
});

const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 30)); });
const b64 = (text: string) => btoa(`PK\x03\x04${text}`);
const sha = (value: string) => sha256BytesHex(Uint8Array.from(atob(value), (c) => c.charCodeAt(0)));

/** One file on disk, written by this page and by somebody else. */
function disk() {
  const file = { content: b64("first") };
  const writes: Record<string, any>[] = [];
  const write = async (next: string, params: Record<string, any>) => {
    writes.push(params);
    if (params.expectedSha256 && params.expectedSha256 !== await sha(file.content)) throw new Error("File changed on disk");
    file.content = next;
  };
  const methods: Record<string, (params: any) => unknown> = {
    readFileBase64: () => file.content,
    rotatePages: () => { file.content = b64("rotated"); },
    docxReplaceText: () => { file.content = b64("replaced"); return { replacements: 1, skippedCrossRun: 0, skippedLocked: 0 }; },
    writeBinary: (p) => write(btoa(String.fromCharCode(...p.data)), p),
    writeBase64: (p) => write(p.base64, p),
  };
  const ctx = {
    resourceId: "r1", resource: { access: "write", shared: true }, sdk: {},
    methods: new Proxy({}, { get: (_t, name) => async (params: unknown) => methods[String(name).replace("@rightplace/docs.", "")]?.(params) ?? null }),
  } as unknown as AppletCtx;
  setDocsCtx(ctx);
  return { file, writes, ctx };
}

const render = async (node: React.ReactNode) => { await act(async () => root.render(node)); await settle(); };

it("PDF: undo writes over its own last bytes only, and gives up when somebody else saved", async () => {
  const { file, writes, ctx } = disk();
  await render(<PdfDocPanel ctx={ctx} path="/d/a.pdf" basePath="/d" />);
  await act(async () => { await shown.viewer.onRotate(90); });
  await act(async () => { await shown.viewer.onUndo(); });
  await settle();
  expect(writes[0].expectedSha256).toBe(await sha(b64("rotated")));
  expect(file.content).toBe(b64("first"));

  await act(async () => { await shown.viewer.onRedo(); });
  await settle();
  file.content = b64("theirs");
  await act(async () => { await shown.viewer.onUndo(); });
  await settle();
  expect(file.content).toBe(b64("theirs"));
  expect(container.textContent).toContain(CHANGED_BY_OTHER_NOTICE);
  expect(shown.viewer.canUndo).toBe(false);
});

it("PDF: a clean view is read again when somebody else saved", async () => {
  const { file, ctx } = disk();
  const panel = (revision: number) => <PdfDocPanel ctx={ctx} path="/d/a.pdf" basePath="/d" diskRevision={revision} />;
  await render(panel(0));
  const before = shown.viewer.reloadToken;
  file.content = b64("theirs");
  await render(panel(1));
  expect(shown.viewer.reloadToken).toBeGreaterThan(before);
});

it("Word: undo gives up when somebody else saved after the change", async () => {
  const { file, ctx } = disk();
  await render(<DocxDocPanel ctx={ctx} path="/d/a.docx" basePath="/d" />);
  const press = (title: string) => act(async () => container.querySelector<HTMLButtonElement>(`button[title="${title}"]`)!.click());
  await press("Find and replace (⌘F)");
  const type = (label: string, value: string) => act(async () => {
    const field = container.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await type("Find in document", "there");
  await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="Replace"]')!.click());
  await type("Replace with", "here");
  await act(async () => container.querySelector<HTMLButtonElement>(".comp-find-bar__replace-all")!.click());
  await settle();
  expect(container.textContent).toContain("1 replaced.");
  file.content = b64("theirs");
  await press("Undo last change");
  await settle();
  expect(file.content).toBe(b64("theirs"));
  expect(container.textContent).toContain(CHANGED_BY_OTHER_NOTICE);
  expect(container.querySelector<HTMLButtonElement>('button[title="Undo last change"]')!.disabled).toBe(true);
});

it("Word: embedded HTML is not drawn, and a link opens outside the frame", async () => {
  const onOpenLink = vi.fn();
  await render(<DocxViewer bytes={new Uint8Array([1])} zoom={1} onRenderError={() => {}} onOpenLink={onOpenLink} />);
  expect(shown.options.renderAltChunks).toBe(false);
  const scrolled = vi.fn();
  container.querySelector<HTMLElement>("#mark")!.scrollIntoView = scrolled;
  const click = (selector: string) => {
    const event = new MouseEvent("click", { bubbles: true, cancelable: true });
    container.querySelector(selector)!.dispatchEvent(event);
    return event.defaultPrevented;
  };
  expect(click("a span")).toBe(true);
  expect(onOpenLink).toHaveBeenCalledWith("https://example.com/a");
  expect(click('a[href="#mark"]')).toBe(true);
  expect(scrolled).toHaveBeenCalled();
  expect(onOpenLink).toHaveBeenCalledTimes(1);
});

it("HTML: somebody else's page runs no script of its own until asked", async () => {
  const { ctx } = disk();
  const page = '<!DOCTYPE html><html><body onload="theirs()"><p>x</p><script>theirs()</script></body></html>';
  await render(<HtmlEditorPanel ctx={ctx} filePath="/d/a.html" folderPath="/d" readFile={async () => page} writeFile={vi.fn()} />);
  const drawn = () => {
    const frame = container.querySelector("iframe")!;
    expect(frame.getAttribute("sandbox")).toBe("allow-scripts");
    const post = vi.spyOn(frame.contentWindow!, "postMessage").mockImplementation(() => {});
    window.dispatchEvent(new MessageEvent("message", { data: { type: "rp-html-preview:ready" }, source: frame.contentWindow }));
    const html = (post.mock.calls[0]![0] as unknown as { html: string }).html;
    post.mockRestore();
    return html;
  };
  const off = drawn();
  expect(off).not.toContain("theirs()");
  expect(off).toMatch(/^<!DOCTYPE html><meta http-equiv="Content-Security-Policy" content="script-src 'nonce-[0-9a-f]{32}'"><script nonce=/);
  expect(container.textContent).toContain("Scripts in this page are off, because somebody else can change it.");

  await act(async () => [...container.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Run scripts")!.click());
  await settle();
  expect(drawn()).toContain("theirs()");
  expect(container.textContent).not.toContain("Scripts in this page are off");
});

it("HTML: a page saved from the Docs tool asks before its scripts run, in the person's own Docs too", async () => {
  const { ctx } = disk();
  const own = { ...ctx, resource: { access: "write", shared: false } } as unknown as AppletCtx;
  const page = '<!DOCTYPE html><html><body><script>theirs()</script></body></html>';
  const frame = () => {
    const view = container.querySelector("iframe")!;
    const post = vi.spyOn(view.contentWindow!, "postMessage").mockImplementation(() => {});
    window.dispatchEvent(new MessageEvent("message", { data: { type: "rp-html-preview:ready" }, source: view.contentWindow }));
    const html = (post.mock.calls[0]![0] as unknown as { html: string }).html;
    post.mockRestore();
    return html;
  };
  setDocsCtx(own);
  await act(async () => root.render(<HtmlEditorPanel ctx={own} filePath="/d/kept.html" folderPath="/d" readFile={async () => withScriptMark(page)} writeFile={vi.fn()} />));
  await settle();
  expect(frame()).not.toContain("theirs()");
  expect(container.textContent).toContain("Scripts in this page are off until you run them.");
  await act(async () => root.render(<HtmlEditorPanel key="own" ctx={own} filePath="/d/own.html" folderPath="/d" readFile={async () => page} writeFile={vi.fn()} />));
  await settle();
  expect(frame()).toContain("theirs()");
});
