// @vitest-environment jsdom
// The panels of the other file types for a Viewer beside somebody who may edit, and the sync controls
// for each person a Docs is shared with beside its owner.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppletCtx } from "@rightplace/applet-sdk/v2";

const shown = vi.hoisted(() => ({ editor: {} as Record<string, unknown>, viewer: {} as Record<string, unknown> }));
vi.mock("@rightplace/code-editor", () => ({ CodeEditor: (props: Record<string, unknown>) => { shown.editor = props; return null; } }));
vi.mock("./pdf/PdfViewer.js", () => ({ default: (props: Record<string, unknown>) => { shown.viewer = props; return null; } }));
vi.mock("./docx/DocxViewer.js", () => ({ default: () => null }));
vi.mock("./dbml/DbmlDiagram.js", () => ({ default: () => null }));
vi.mock("@rightplace/applet-sdk/v2", () => ({ useBridgedAtomEffect: () => {} }));
// Menus drawn open and in place: the popper loads a React of its own here.
vi.mock("@rightplace/ui", async (original) => {
  const inPlace = ({ children }: { children?: React.ReactNode }) => <>{children}</>;
  return { ...(await original<object>()), DropdownMenu: inPlace, DropdownMenuTrigger: inPlace, DropdownMenuContent: inPlace, DropdownMenuItem: inPlace };
});

import { setDocsCtx } from "../host";
import DocsInlineTitle from "./components/DocsInlineTitle";
import DocsSyncControl from "./components/DocsSyncControl";
import { DocsMassDelete } from "./components/DocsSyncScreens";
import DbmlDocPanel from "./dbml/DbmlDocPanel";
import DocxDocPanel from "./docx/DocxDocPanel";
import HtmlEditorPanel from "./HtmlEditorPanel";
import {
  EMPTY_FILE_STATES, FOLDER_TAKEN, HISTORY_UNREADABLE, SHARED_APPLET_UNREAD, SHARED_FILE_BUSY, SHARED_OFFLINE, TURNED_OFF_ELSEWHERE,
  type SyncStatus,
} from "./lib/docs-sync";
import { SYNC_STRINGS } from "./lib/sync-status-strings";
import type { DocsSync } from "./lib/use-docs-sync";
import PdfDocPanel from "./pdf/PdfDocPanel";
import LinkPopover from "./sheet/components/LinkPopover";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
let resource: { access: "read" | "write"; shared: boolean };
let calls: string[];
let ctx: AppletCtx;

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  calls = [];
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

async function show(access: "read" | "write", panel: (ctx: AppletCtx) => React.ReactNode, shared = true) {
  resource = { access, shared };
  const methods = new Proxy({}, {
    get: (_target, name) => async () => { calls.push(String(name)); return "UEsDBA=="; }, // a zip's first bytes
  });
  ctx = { resourceId: "r1", resource, methods, sdk: {} } as unknown as AppletCtx;
  setDocsCtx(ctx);
  await act(async () => root.render(panel(ctx)));
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
}
const titles = () => [...container.querySelectorAll("button[title]")].map((button) => button.getAttribute("title"));
const changeRole = (access: "read" | "write") => act(async () => {
  resource.access = access;
  await new Promise((resolve) => setTimeout(resolve, 1200));
});

describe("file panels", () => {
  const html = () => <HtmlEditorPanel ctx={ctx} filePath="/d/a.html" folderPath="/d" readFile={async () => "<p>x</p>"} writeFile={vi.fn()} />;
  it.each([["read", "Source", true], ["write", "Edit", false]] as const)("HTML: %s shows the %s tab", async (access, label, readOnly) => {
    await show(access, html);
    const tab = [...container.querySelectorAll("button")].find((button) => button.textContent?.trim() === label)!;
    await act(async () => tab.click());
    expect(shown.editor.readOnly).toBe(readOnly);
  });

  const dbml = () => <DbmlDocPanel ctx={ctx} filePath="/d/a.dbml" folderPath="/d" readFile={async () => "Table a { id int }"} writeFile={vi.fn()} />;
  it("DBML: a Viewer reads the source and has no Save", async () => {
    await show("read", dbml);
    expect(shown.editor.readOnly).toBe(true);
    expect(container.querySelector(".comp-docs-dbml__btn--save")).toBeNull();
    await changeRole("write");
    expect(shown.editor.readOnly).toBe(false);
    expect(container.querySelector(".comp-docs-dbml__btn--save")).not.toBeNull();
  });

  const docx = () => <DocxDocPanel ctx={ctx} path="/d/a.docx" basePath="/d" />;
  it("Word: a Viewer has the zoom and the find alone", async () => {
    await show("read", docx);
    expect(titles()).toEqual(["Zoom out", "Reset zoom", "Zoom in", "Find (⌘F)"]);
    await changeRole("write");
    expect(titles()).toEqual(["Zoom out", "Reset zoom", "Zoom in", "Find and replace (⌘F)", "Undo last change", "More actions"]);
  });

  const pdf = () => <PdfDocPanel ctx={ctx} path="/d/a.pdf" basePath="/d" />;
  it("PDF: rotating, the utilities and undo are not handed to a Viewer's viewer", async () => {
    await show("read", pdf);
    expect([shown.viewer.onRotate, shown.viewer.onUtility, shown.viewer.onUndo]).toEqual([undefined, undefined, undefined]);
    expect(new Set(calls)).toEqual(new Set(["@rightplace/docs.readFileBase64"]));
    await changeRole("write");
    expect([shown.viewer.onRotate, shown.viewer.onUtility, shown.viewer.onUndo].every((handler) => typeof handler === "function")).toBe(true);
  });
});

it("a Viewer's title is text: leaving it renames nothing", async () => {
  const onCommit = vi.fn(async () => ({ ok: true as const }));
  await show("read", () => <DocsInlineTitle title="Plan" onCommit={onCommit} />);
  const input = container.querySelector("textarea")!;
  expect(input.readOnly).toBe(true);
  await act(async () => { input.focus(); input.blur(); });
  expect(onCommit).not.toHaveBeenCalled();
});

it("a link in a sheet can be opened and copied, not edited or removed", async () => {
  const noop = () => {};
  const popover = (edit?: () => void) => (
    <LinkPopover linkHover={{ colIndex: 0, rowIndex: 0, linkUrl: "https://example.com", rect: new DOMRect() }} linkEditUrl="" linkEditing={false}
      onPopoverMouseEnter={noop} onPopoverMouseLeave={noop} onEditUrlChange={noop} onEditSubmit={noop} onEditCancel={noop}
      onOpen={noop} onCopy={noop} onEditStart={edit} onRemove={edit} />
  );
  const actions = () => [...document.querySelectorAll(".spreadsheet-link-popup button")].map((button) => button.getAttribute("title"));
  await act(async () => root.render(popover()));
  expect(actions()).toEqual(["Copy link"]);
  await act(async () => root.render(popover(noop)));
  expect(actions()).toEqual(["Copy link", "Edit link", "Remove link"]);
});

describe("sync", () => {
  const people = [["its owner", "write", false], ["a Viewer", "read", true], ["an Editor or Admin", "write", true]] as const;
  const control = (status: SyncStatus) => {
    const sync = { status, files: EMPTY_FILE_STATES, busy: false, canRepair: true, enable: vi.fn(async () => {}) } as unknown as DocsSync;
    return { sync, panel: () => <DocsSyncControl sync={sync} files={sync.files} /> };
  };
  const has = (part: string) => container.querySelector(`.comp-docs-sync__${part}`) !== null;

  it.each(people)("%s: only the owner is offered the switch and the repair", async (_who, access, shared) => {
    await show(access, control({ enabled: true, state: "syncing", code: "x_code" }).panel, shared);
    expect([has("switch"), has("repair"), has("turn-off-note")]).toEqual([!shared, !shared, !shared]);
    // How it stands is for everybody, with its details.
    expect(container.querySelector(".comp-docs-sync__status-text")!.textContent).toBe(SYNC_STRINGS.header.syncing);
    await act(async () => container.querySelector<HTMLButtonElement>(".comp-docs-sync__details-toggle")!.click());
    expect(container.querySelector(".comp-docs-sync__details-code")!.textContent).toBe("x_code");
  });

  it.each(people)("%s: only the owner is asked to turn it on again or to repair it elsewhere", async (_who, access, shared) => {
    await show(access, control({ enabled: false, state: "off", code: TURNED_OFF_ELSEWHERE }).panel, shared);
    expect([has("status"), has("turn-on-again")]).toEqual([true, !shared]);
    await act(async () => root.render(control({ enabled: true, state: "syncing", code: HISTORY_UNREADABLE }).panel()));
    expect(container.textContent).toContain(SYNC_STRINGS.historyUnreadable.status);
    expect(container.textContent!.includes(SYNC_STRINGS.repair.entry)).toBe(!shared);
  });

  it("the switch and its open question go once Core tells that the Docs is somebody else's", async () => {
    const { sync, panel } = control({ enabled: false, state: "local" });
    await show("write", panel, false);
    await act(async () => container.querySelector<HTMLButtonElement>(".comp-docs-sync__switch")!.click());
    expect(document.body.textContent).toContain(SYNC_STRINGS.firstEnable.title);
    resource.shared = true;
    await changeRole("write");
    expect(has("switch")).toBe(false);
    expect(document.body.textContent).not.toContain(SYNC_STRINGS.firstEnable.title);
    expect(sync.enable).not.toHaveBeenCalled();
  });

  it.each([
    ["read", "Offline. You can still read it."],
    ["write", "Offline. You can still read it. Your changes are sent when you are online."],
  ] as const)("without a connection somebody who may %s is told so quietly", async (access, sentence) => {
    await show(access, control({ enabled: true, state: "blocked", code: SHARED_OFFLINE }).panel);
    expect(container.querySelector(".comp-docs-sync__trigger")!.getAttribute("aria-label")).toBe(sentence);
    expect(container.querySelector(".comp-docs-sync-dot")).toBeNull();
    expect(has("trigger-text")).toBe(false);
    // Core UI has the sentence above the page: here only the word is drawn.
    expect(container.querySelector(".comp-docs-sync__status-text")!.textContent).toBe("Offline");
    expect(container.textContent).not.toContain("still read it");
    expect(has("paused-body")).toBe(false);
  });

  it.each([
    [SHARED_FILE_BUSY, "Close the files of this folder in other programs. Then sync goes on."],
    [FOLDER_TAKEN, "Another Applet or program is using this folder. Sync goes on once nothing else does."],
    [SHARED_APPLET_UNREAD, "RightPlace can't read another Applet in this project, which may use this folder. Sync goes on once it can."],
  ])("%s says what sync waits for", async (code, sentence) => {
    await show("write", control({ enabled: true, state: "blocked", shared: true, code }).panel);
    expect(container.querySelector(".comp-docs-sync__paused-body")!.textContent).toBe(sentence);
  });

  it.each(people)("%s: missing files can be brought back; who may edit can delete them for everybody", async (_who, access, shared) => {
    const onResolve = vi.fn(async () => {});
    const hold = { removed: 3, total: 4, reviewToken: "t", samplePaths: [] };
    await show(access, () => <DocsMassDelete hold={hold} busy={false} onResolve={onResolve} />, shared);
    const deletes = container.querySelector<HTMLButtonElement>(".comp-docs-mass-delete__delete-button");
    expect(deletes?.textContent ?? null).toBe(access === "read" ? null : shared ? "Delete for everybody" : "Delete everywhere");
    expect(container.textContent!.includes("other devices")).toBe(!shared);
    expect(container.textContent!.includes("Nothing has been removed for anybody else.")).toBe(shared);
    if (deletes) {
      await act(async () => deletes.click());
      expect(document.body.textContent).toContain(
        `These 3 files will be removed ${shared ? "for everybody who has this Docs" : "on every device"}.`,
      );
      expect(onResolve).not.toHaveBeenCalled();
    }
    await act(async () => container.querySelector<HTMLButtonElement>(".comp-docs-mass-delete__restore-button")!.click());
    expect(onResolve.mock.calls).toEqual([["restore"]]);
  });

  it("the owner of a Docs that others have is asked about everybody, not about their own devices", async () => {
    const onResolve = vi.fn(async () => {});
    const hold = { removed: 3, total: 4, reviewToken: "t", samplePaths: [] };
    await show("write", () => <DocsMassDelete hold={hold} sharedWithOthers busy={false} onResolve={onResolve} />, false);
    expect(container.textContent).toContain("Nothing has been removed for anybody else.");
    await act(async () => container.querySelector<HTMLButtonElement>(".comp-docs-mass-delete__delete-button")!.click());
    expect(document.body.textContent).toContain("These 3 files will be removed for everybody who has this Docs.");
    expect(document.body.textContent).not.toContain("every device");
  });
});
