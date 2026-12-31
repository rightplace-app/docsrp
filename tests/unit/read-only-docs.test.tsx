// @vitest-environment jsdom
// The whole Docs page for a Viewer (project sharing: `ctx.resource.access` is "read"): opening it
// calls no writing method, and nothing that writes is offered in the sidebar, the menus or a note.
// The same page for somebody who may edit is the counter-check. The sidebar's sync items are the owner's
// alone, whatever role the others have.

import { act } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AppletCtx, SidebarAction, SidebarMenuItem, SidebarModel } from "@rightplace/applet-sdk/v2";

// Panels of other file types, with engines jsdom cannot run.
vi.mock("@rightplace/code-editor", () => ({ CodeEditor: () => null }));
vi.mock("../../page/docs-editor/pdf/PdfDocPanel", () => ({ default: () => null }));
vi.mock("../../page/docs-editor/canvas/DocsCanvasHost", () => ({ default: () => null }));
// Its extension needs the build's one copy of CodeMirror; agent/docsAgent.test.ts covers a read-only document.
vi.mock("../../page/docs-editor/agent/useDocsAgent", () => ({ useDocsAgent: () => {} }));

import { mount } from "../../page/index";
import type { SyncStatus } from "../../page/docs-editor/lib/docs-sync";
import { READ_ONLY_NOTICE, WRITING_METHODS } from "../../page/docs-editor/lib/read-only";
import { SYNC_STRINGS } from "../../page/docs-editor/lib/sync-status-strings";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const FOLDER = "/p/rightplace/docs/notes";
const NOTE = `${FOLDER}/Plan.md`;
const TEXT = "# Plan\n\nSee [[Missing]].\n";
const PREFIX = "@rightplace/docs.";

let container: HTMLDivElement;
let mounted: { unmount(): void } | null = null;

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "debug").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(async () => {
  await act(async () => mounted?.unmount());
  mounted = null;
  container.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** A page over one folder with a note and a folder in it; every method call is recorded. */
function docs(access: "read" | "write", answers: Record<string, (params: Record<string, unknown>) => unknown> = {},
  { shared = true, resourceSync }: { shared?: boolean; resourceSync?: object } = {}) {
  const calls: string[] = [];
  const entries = [
    { id: `${FOLDER}/sub`, name: "sub", type: "folder" },
    { id: NOTE, name: "Plan.md", type: "file", size: TEXT.length, modifiedAt: 1 },
  ];
  const reads: Record<string, (params: Record<string, unknown>) => unknown> = {
    listEntries: ({ path }) => (path === FOLDER ? entries : []),
    readFile: () => ({ content: TEXT }),
    listNotes: () => [],
    gitIgnoredPaths: () => [],
    initResource: () => "{}",
    recoverCsvOperation: () => null,
    ...answers,
  };
  const methods = new Proxy({}, {
    get: (_target, name) => typeof name !== "string" || !name.startsWith(PREFIX) ? undefined : async (params: Record<string, unknown>) => {
      const verb = name.slice(PREFIX.length);
      calls.push(verb);
      return reads[verb]?.(params) ?? null;
    },
  });
  const shown: { model?: SidebarModel; menu?: SidebarMenuItem[]; act?: (action: SidebarAction) => void } = {};
  const resource = { access, shared };
  const ctx = {
    resourceId: "r1",
    projectId: "p1",
    resourceFolderPath: FOLDER,
    resource,
    methods,
    sdk: {
      resourceSync,
      appletState: { get: async () => null, set: async () => {} },
      viewState: { get: async () => null, set: async () => {} },
      events: { listen: async () => () => {}, emit: async () => {} },
      workspaces: {
        capabilities: { sidebarFeatures: ["itemActionMenu"] },
        setSidebar: async (model: SidebarModel | null) => { if (model) shown.model = model; },
        onSidebarAction: (handler: (action: SidebarAction) => void) => { shown.act = handler; return () => {}; },
        openSidebarMenu: async (_token: string, items: SidebarMenuItem[]) => { shown.menu = items; },
      },
    },
  } as unknown as AppletCtx;
  return { ctx, calls, resource, shown };
}

const settle = (ms = 150) => act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });

const start = (page: ReturnType<typeof docs>) => act(async () => { mounted = await mount(container, page.ctx); });

async function open(page: ReturnType<typeof docs>) {
  await start(page);
  await vi.waitFor(async () => {
    await settle(50);
    expect(container.querySelector(".cm-content")?.textContent).toContain("Plan");
  }, { timeout: 5000 });
  await settle();
}

const written = (calls: string[]) => calls.filter((verb) => WRITING_METHODS.has(verb));
const labels = (items: SidebarMenuItem[] | undefined) => (items ?? []).flatMap((item) => item.label ? [item.label] : []);
const toolbar = (model: SidebarModel | undefined) => model?.toolbar?.items?.map((item) => (item as { id: string }).id);
const tree = (model: SidebarModel | undefined) => model?.body?.find((block) => block.type === "tree") as
  { draggable?: boolean; items: { actions?: unknown[]; syncing?: boolean }[] } | undefined;

async function menuOf(page: ReturnType<typeof docs>, id: string | null) {
  await act(async () => page.shown.act!({ type: "contextMenu", blockId: "files", id, token: `m-${id}` } as SidebarAction));
  return labels(page.shown.menu);
}

it("a Viewer's page writes nothing on opening and offers nothing that writes", async () => {
  const page = docs("read");
  await open(page);

  expect(written(page.calls)).toEqual([]);
  expect(container.textContent).toContain(READ_ONLY_NOTICE);

  expect(toolbar(page.shown.model)).toEqual(["mediaLibrary"]);
  expect(tree(page.shown.model)?.draggable).toBe(false);
  expect(tree(page.shown.model)?.items[0].actions).toBeUndefined();
  expect(await menuOf(page, NOTE)).toEqual(["Copy context", "Add to Favorites", "Copy Path", "Copy Name", "Reveal in Finder", "Copy"]);
  expect(await menuOf(page, `${FOLDER}/sub`)).toEqual(["Copy context", "Refresh", "Copy Path", "Reveal in Finder", "Copy"]);
  expect(await menuOf(page, null)).toEqual(["Refresh", "Reveal in Finder"]);

  // An action the sidebar sent before it was drawn anew reaches no method that writes.
  await act(async () => page.shown.act!({ type: "drop", blockId: "files", targetId: `${FOLDER}/sub`, ids: [NOTE] } as SidebarAction));
  await settle();
  expect(written(page.calls)).toEqual([]);

  // The note: its text and title are shown, the formatting tools are not, finding stays.
  expect(container.querySelector(".cm-content")?.getAttribute("contenteditable")).toBe("false");
  expect(container.querySelector<HTMLTextAreaElement>(".comp-docs-inline-title__input")?.readOnly).toBe(true);
  expect(container.querySelector('[title^="Bold"], .comp-docs-stock-toggle, .comp-docs-media-toggle')).toBeNull();
  await act(async () => {
    container.querySelector(".cm-content")!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
  });
  await settle();
  expect(document.body.textContent).toContain("Copy all");
  expect(document.body.textContent).not.toContain("Paste");
  await act(async () => container.querySelector<HTMLButtonElement>(".comp-docs-search-toggle")!.click());
  expect(container.querySelector(".comp-find-bar__input")).not.toBeNull();
  expect(container.querySelector(".comp-find-bar__replace-toggle")).toBeNull();
}, 20_000);

it("somebody who may edit gets the page as before", async () => {
  const page = docs("write");
  await open(page);

  expect(page.calls).toContain("initResource");
  expect(page.calls).toContain("recoverCsvOperation");
  expect(container.textContent).not.toContain(READ_ONLY_NOTICE);
  expect(toolbar(page.shown.model)).toEqual(["newFile", "newFolder", "upload", "mediaLibrary"]);
  expect(tree(page.shown.model)?.draggable).toBe(true);
  expect(tree(page.shown.model)?.items[0].actions).toHaveLength(1);
  expect(await menuOf(page, NOTE)).toEqual(["Copy context", "Add to Favorites", "New file", "New folder", "Copy Path", "Copy Name",
    "Reveal in Finder", "Copy", "Rename", "Move to Trash"]);
  expect(await menuOf(page, null)).toEqual(["New file", "New folder", "Refresh", "Paste", "Reveal in Finder"]);
  expect(container.querySelector(".cm-content")?.getAttribute("contenteditable")).toBe("true");
  expect(container.querySelector('[title^="Bold"]')).not.toBeNull();
}, 20_000);

it.each([["its owner", "write", false], ["a Viewer", "read", true], ["an Editor or Admin", "write", true]] as const)(
  "%s: the sidebar's sync items are the owner's, its state is everybody's", async (_who, access, shared) => {
    let status: SyncStatus = { enabled: true, state: "syncing" };
    let changed = () => {};
    const resourceSync = {
      status: async () => status,
      enable: async () => status,
      disable: async () => status,
      repair: async () => ({ outcome: "cancelled" }),
      resolveMassDelete: async () => ({ outcome: "none", count: 0 }),
      fileStates: async () => ({ state: status.state, epoch: "e", revision: 1, files: [{ fileId: "f", path: "Plan.md", state: "pending" }] }),
      onChanged: async (callback: () => void) => { changed = callback; return () => {}; },
    };
    const page = docs(access, {}, { shared, resourceSync });
    await open(page);

    expect((await menuOf(page, null)).includes("Sync")).toBe(!shared);
    if (!shared) {
      expect(labels(page.shown.menu!.find((item) => item.label === "Sync")!.children)).toEqual([SYNC_STRINGS.switch.label, SYNC_STRINGS.repair.entry]);
    }
    expect(tree(page.shown.model)?.items[1].syncing).toBe(true);

    status = { enabled: true, state: "blocked", code: "x_code" };
    await act(async () => changed());
    await settle();
    expect(page.shown.model?.status).toMatchObject({ text: SYNC_STRINGS.status.paused, menu: !shared });
    await act(async () => page.shown.act!({ type: "status", token: "s" } as SidebarAction));
    expect(labels(page.shown.menu)).toEqual(shared ? [] : [SYNC_STRINGS.switch.label]);
  }, 20_000);

it("somebody else's Docs: a short time without a connection says nothing, a longer one says Offline", async () => {
  let status: SyncStatus = { enabled: true, state: "blocked", code: "resource_shared_offline" };
  let changed = () => {};
  const resourceSync = {
    status: async () => status,
    enable: async () => status,
    disable: async () => status,
    resolveMassDelete: async () => ({ outcome: "none", count: 0 }),
    fileStates: async () => ({ state: status.state, epoch: null, revision: 0, files: [] }),
    onChanged: async (callback: () => void) => { changed = callback; return () => {}; },
  };
  const page = docs("read", {}, { resourceSync });
  await open(page);
  const told = Date.now();
  expect(page.shown.model?.status).toBeUndefined();
  await vi.waitFor(async () => {
    await settle(50);
    expect(page.shown.model?.status).toEqual({ text: "Offline", tone: "muted" });
  }, { timeout: 7000 });
  expect(Date.now() - told).toBeGreaterThan(1000);
  expect(container.textContent).not.toContain("still read it"); // Core UI's line says it

  status = { enabled: true, state: "syncing" };
  await act(async () => changed());
  await settle();
  expect(page.shown.model?.status).toBeUndefined();
}, 20_000);

it("somebody else's Docs: the file list says what only this computer has and shows its folder", async () => {
  const path = "/p/rightplace/docs/notes (only on this computer)";
  let files = 2;
  const status = async (): Promise<SyncStatus> => ({ enabled: true, state: "syncing", ...(files ? { aside: { path, files } } : {}) });
  const resourceSync = {
    status,
    enable: status,
    disable: status,
    resolveMassDelete: async () => ({ outcome: "none", count: 0 }),
    fileStates: async () => ({ state: "syncing", epoch: "e", revision: 1, files: [] }),
    onChanged: async () => () => {},
  };
  const page = docs("read", {}, { resourceSync });
  const revealed: string[] = [];
  let refuse = false;
  Object.assign(page.ctx.sdk, { localFiles: { reveal: async (folder: string) => { if (refuse) throw "gone"; revealed.push(folder); } } });
  await open(page);
  const line = () => page.shown.model?.body?.find((block) => block.id === "aside");
  expect(line()).toMatchObject({ label: "2 files only on this computer" });
  const press = () => act(async () => page.shown.act!({ type: "sectionAction", sectionId: "aside", id: "open" }));
  await press();
  expect(revealed).toEqual([path]);
  refuse = true;
  await press();
  await settle();
  expect(page.shown.model?.notice?.text).toBe("Could not open the folder");

  // The person took the files out in Finder and comes back.
  files = 0;
  await act(async () => { window.dispatchEvent(new Event("focus")); });
  await settle();
  expect(line()).toBeUndefined();
}, 20_000);

it("a role lowered while a note has unsaved text keeps the text and writes nothing more", async () => {
  const page = docs("write");
  await open(page);
  const { EditorView } = await import("@codemirror/view");
  const view = EditorView.findFromDOM(container.querySelector<HTMLElement>(".cm-editor")!)!;
  await act(async () => view.dispatch({ changes: { from: view.state.doc.length, insert: "typed" } }));
  await settle(300);
  page.calls.length = 0;
  page.resource.access = "read";
  await settle(2500);

  expect(written(page.calls)).toEqual([]);
  expect(view.state.doc.toString()).toContain("typed");
  expect(view.state.readOnly).toBe(true);
  const banner = container.querySelector(".comp-docs-save-problem");
  expect(banner?.getAttribute("role")).toBe("status");
  expect(banner?.textContent).toBe(`${READ_ONLY_NOTICE}Copy my edits`);
  expect(container.querySelector(".comp-docs-read-only")).toBeNull(); // the sentence is said once

  // Raised again: the editor opens, the first open's work is done and the edit can be saved.
  page.resource.access = "write";
  await settle(1500);
  expect(view.state.readOnly).toBe(false);
  expect(container.querySelector(".comp-docs-save-problem")).toBeNull();
  expect(page.calls).toContain("initResource");
}, 20_000);

it("a folder that has not arrived yet waits instead of failing, and is asked for by reading", async () => {
  const page = docs("read", {
    listEntries: () => { throw { error: { code: "resource_sync_join_pending", message: "synced folder is waiting for this device" } }; },
  });
  await start(page);
  await settle();
  expect(container.textContent).toContain("Syncing this Docs...");
  expect(page.calls).toEqual(["listEntries"]);
});

it("a role Core knows before the page does opens the note to view, without an error", async () => {
  const refuse = () => { throw { error: { code: "resource_read_only", message: "resource_read_only" } }; };
  const page = docs("write", { initResource: refuse, recoverCsvOperation: refuse });
  await open(page);
  expect(container.textContent).not.toContain("Could not prepare");
  expect(container.querySelector("[role='alert']")).toBeNull();
  expect(written(page.calls).filter((verb) => verb !== "initResource" && verb !== "recoverCsvOperation")).toEqual([]);
}, 20_000);
