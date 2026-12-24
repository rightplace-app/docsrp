// @vitest-environment jsdom
// A CSV sheet opened by a Viewer: the grid, the views and the export, and no command that changes
// the file, from opening it to leaving it. Edits left from before the role was lowered can be let go.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ConfirmProvider, ToastProvider } from "@rightplace/ui";
import type { AppletCtx } from "@rightplace/applet-sdk/v2";

import { setDocsCtx } from "../../host";
import { createDocsDataSource } from "../adapter/index";
import DocsSheetHost from "./DocsSheetHost";
import { SHEET_STRINGS } from "./sheet-strings";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const FOLDER = "/d";
let files = 0;
let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  for (const level of ["log", "debug", "warn", "error"] as const) vi.spyOn(console, level).mockImplementation(() => {});
});
afterEach(() => {
  container.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const settle = (ms = 100) => act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });
const button = (name: string) => container.querySelector<HTMLButtonElement>(`.spreadsheet-toolbar__btn--${name}`);

/** Opens one sheet with formatting on; every command it sends is recorded. */
async function open(access: "read" | "write", status: object = {}) {
  const commands: string[] = [];
  const grid = { rowCount: 1, colCount: 1, rows: [{ rowIndex: 0, cells: { A: { raw: "Name", display: "Name" } } }], colWidths: {}, cellStyles: {} };
  const answers: Record<string, unknown> = {
    cmd_sheet_init: { sheets: [{ id: "s1", name: "Budget" }], firstSheetId: "s1", grid, views: [], columns: [], formatting: true },
    cmd_sheet_get_grid: grid, cmd_sheet_get_views: [], cmd_sheet_get_columns: [], cmd_sheet_watch_start: { mode: "poll" },
    docs_csv_status: status,
  };
  const resource = { access, shared: true };
  const ctx = {
    resourceId: "r1", resourceFolderPath: FOLDER, resource,
    methods: {
      "@rightplace/docs.runSheetCommand": async ({ command, args }: { command: string; args?: { decision?: string } }) => {
        commands.push(args?.decision ? `${command}:${args.decision}` : command);
        return { result: answers[command] ?? null, csvChanged: false };
      },
    },
    sdk: {
      events: { listen: async () => () => {} },
      appletState: { get: async () => null, set: async () => {} },
      viewState: { get: async () => null, set: async () => {} },
    },
  } as unknown as AppletCtx;
  setDocsCtx(ctx);
  const filePath = `${FOLDER}/Budget ${++files}.csv`; // a sheet is kept by its path
  await act(async () => root.render(
    <ConfirmProvider><ToastProvider>
      <DocsSheetHost ctx={ctx} adapter={createDocsDataSource(ctx)} filePath={filePath} folderPath={FOLDER} onSaved={() => {}} />
    </ToastProvider></ConfirmProvider>,
  ));
  await vi.waitFor(async () => {
    await settle(20);
    expect(button("export")).not.toBeNull();
  }, { timeout: 5000 });
  return { commands, resource };
}

const READS = /^(cmd_sheet_(init|get_\w+|watch_start|open|list_sheets)|docs_csv_status)$/;

it("a Viewer reads and exports, and no command changes the file", async () => {
  const { commands } = await open("read");
  for (const name of ["add-row", "add-col", "bold", "border", "import", "turn-on-formatting"]) expect(button(name), name).toBeNull();
  await act(async () => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "z", metaKey: true, bubbles: true })); });
  await settle();
  await act(async () => root.unmount());
  await settle();
  expect(commands.length).toBeGreaterThan(0);
  expect(commands.filter((command) => !READS.test(command))).toEqual([]);
}, 20_000);

it("somebody who may edit keeps the tools, and leaving saves", async () => {
  const { commands } = await open("write");
  for (const name of ["add-row", "add-col", "bold", "border"]) expect(button(name), name).not.toBeNull();
  await act(async () => root.unmount());
  await settle();
  expect(commands).toContain("cmd_sheet_flush");
}, 20_000);

it("edits left unsaved by a lowered role are named and can be let go", async () => {
  const { commands, resource } = await open("write", { unsaved: { cells: 2, since: 1 } });
  resource.access = "read";
  await settle(1300);
  const line = container.querySelector(".comp-docs-view-only-edits")!;
  expect(line.textContent).toBe(SHEET_STRINGS.viewOnly.body + SHEET_STRINGS.viewOnly.discard);
  await act(async () => line.querySelector("button")!.click());
  await settle();
  expect(commands).toContain("docs_csv_recover:discard");
  expect(button("add-row")).toBeNull();
  await act(async () => root.unmount());
}, 20_000);
