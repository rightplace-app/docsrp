// @vitest-environment jsdom
// The whole Docs page in somebody else's Docs: what opening it lays down, what a change event
// protects, and what is said or refused.

import { act } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AppletCtx, SidebarAction, SidebarMenuItem, SidebarModel } from "@rightplace/applet-sdk/v2";

const shown = vi.hoisted(() => ({ editor: {} as Record<string, any> }));
vi.mock("@rightplace/code-editor", () => ({ CodeEditor: (props: Record<string, unknown>) => { shown.editor = props; return null; } }));
vi.mock("../../page/docs-editor/pdf/PdfDocPanel", () => ({ default: () => null }));
vi.mock("../../page/docs-editor/canvas/DocsCanvasHost", () => ({ default: () => null }));
vi.mock("../../page/docs-editor/agent/useDocsAgent", () => ({ useDocsAgent: () => {} }));

import { mount } from "../../page/index";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const FOLDER = "/p/rightplace/docs/notes";
const NOTE = `${FOLDER}/Plan.md`;
const PAGE = `${FOLDER}/a.html`;
const TEXT = "# Plan\n\n[bad](javascript:alert(1)) [good](https://example.com)\n";

let container: HTMLDivElement;
let mounted: { unmount(): void } | null = null;

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  for (const level of ["log", "debug", "warn", "error"] as const) vi.spyOn(console, level).mockImplementation(() => {});
});

afterEach(async () => {
  await act(async () => mounted?.unmount());
  mounted = null;
  container.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function docs(answers: Record<string, (params: any) => unknown> = {}) {
  const calls: { verb: string; params: any }[] = [];
  const entries = [
    { id: NOTE, name: "Plan.md", type: "file", size: TEXT.length, modifiedAt: 1 },
    { id: PAGE, name: "a.html", type: "file", size: 8, modifiedAt: 1 },
  ];
  const replies: Record<string, (params: any) => unknown> = {
    listEntries: ({ path }) => (path === FOLDER ? entries : []),
    readFile: ({ path }) => ({ content: path === PAGE ? "<p>x</p>" : TEXT }),
    listNotes: () => [], gitIgnoredPaths: () => [], initResource: () => "{}", recoverCsvOperation: () => null,
    ...answers,
  };
  const methods = new Proxy({}, {
    get: (_target, name) => typeof name !== "string" || !name.startsWith("@rightplace/docs.") ? undefined : async (params: any) => {
      const verb = name.slice("@rightplace/docs.".length);
      calls.push({ verb, params });
      return replies[verb]?.(params) ?? null;
    },
  });
  const host: { model?: SidebarModel; menu?: SidebarMenuItem[]; act?: (action: SidebarAction) => void; change?: (event: object) => void; opened: string[] } = { opened: [] };
  const ctx = {
    resourceId: "r1", projectId: "p1", resourceFolderPath: FOLDER, resource: { access: "write", shared: true }, methods,
    sdk: {
      appletState: { get: async () => null, set: async () => {} },
      viewState: { get: async () => null, set: async () => {} },
      events: { listen: async () => () => {}, emit: async () => {} },
      openExternal: async (url: string) => { host.opened.push(url); },
      resourceEvents: { on: (cb: (event: object) => void) => { host.change = cb; return () => {}; } },
      workspaces: {
        capabilities: { sidebarFeatures: ["itemActionMenu"] },
        setSidebar: async (model: SidebarModel | null) => { if (model) host.model = model; },
        onSidebarAction: (handler: (action: SidebarAction) => void) => { host.act = handler; return () => {}; },
        openSidebarMenu: async (_token: string, items: SidebarMenuItem[]) => { host.menu = items; },
      },
    },
  } as unknown as AppletCtx;
  return { ctx, calls, host };
}

const settle = (ms = 150) => act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });

async function open(page: ReturnType<typeof docs>) {
  await act(async () => { mounted = await mount(container, page.ctx); });
  await vi.waitFor(async () => {
    await settle(50);
    expect(container.querySelector(".cm-content")?.textContent).toContain("Plan");
  }, { timeout: 5000 });
  await settle();
}

it("opening it lays nothing down", async () => {
  const page = docs();
  await open(page);
  const inits = page.calls.filter((call) => call.verb === "initResource");
  expect(inits.length).toBeGreaterThan(0);
  expect(inits.every((call) => call.params.welcome === false)).toBe(true);
  expect(page.calls.filter((call) => call.verb === "writeFile")).toEqual([]);
}, 20_000);

it("a link that is no web or mail address opens nothing", async () => {
  const page = docs();
  const popup = vi.spyOn(window, "open").mockImplementation(() => null);
  await open(page);
  const press = (href: string) => act(async () => {
    container.querySelector(`[data-href="${href}"]`)!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, metaKey: true, ctrlKey: true }));
  });
  await press("javascript:alert(1)");
  await press("https://example.com");
  expect(page.host.opened).toEqual(["https://example.com"]);
  expect(popup).not.toHaveBeenCalled();
}, 20_000);

it("a paste that fails is said", async () => {
  const page = docs({ readFiles: () => { throw new Error("clipboard is gone"); } });
  await open(page);
  await act(async () => page.host.act!({ type: "contextMenu", blockId: "files", id: null, token: "m" } as SidebarAction));
  const paste = page.host.menu!.find((item) => item.label === "Paste")!;
  await act(async () => page.host.act!({ type: "menuItem", token: "m", itemId: paste.id } as SidebarAction));
  await settle();
  expect(container.querySelector(".comp-docs-operation-notice")?.textContent).toContain("Could not paste: clipboard is gone");
}, 20_000);

it("an HTML file with unsaved text is not protected when nobody touched it", async () => {
  const page = docs();
  await open(page);
  await act(async () => page.host.act!({ type: "select", blockId: "files", id: PAGE, ids: [PAGE] } as SidebarAction));
  await settle();
  const edit = [...container.querySelectorAll("button")].find((button) => button.textContent?.trim() === "Edit")!;
  await act(async () => edit.click());
  await act(async () => shown.editor.onChange("<p>typed</p>"));
  await act(async () => { page.host.change!({ changeType: "content", origin: "remote", paths: ["Other.md"] }); });
  await act(async () => { page.host.change!({ changeType: "content" }); });
  await settle(300);
  expect(container.querySelector(".comp-docs-save-problem")).toBeNull();
}, 20_000);
