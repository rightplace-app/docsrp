// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import DocsSyncControl, { DocsSyncDot, headerShowsText, headerText, statusText, syncDot } from "./DocsSyncControl";
import { EMPTY_FILE_STATES, statusView, type FileStatesView, type SyncStatus } from "../lib/docs-sync";
import { SYNC_STRINGS } from "../lib/sync-status-strings";
import type { DocsSync } from "../lib/use-docs-sync";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** The panel is portaled to the document; jsdom opens the Radix trigger from the keyboard. */
function openPanel(container: HTMLElement) {
  act(() => {
    container
      .querySelector<HTMLButtonElement>(".comp-docs-sync__trigger")!
      .dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  });
}

const settledFiles: FileStatesView = {
  ...EMPTY_FILE_STATES,
  complete: true,
  files: new Map([["A.md", { fileId: "a", path: "A.md", state: "synced" as const }]]),
};
const pendingFiles: FileStatesView = {
  ...EMPTY_FILE_STATES,
  complete: true,
  files: new Map([["A.md", { fileId: "a", path: "A.md", state: "pending" as const }]]),
};

function mount(status: SyncStatus, files: FileStatesView) {
  const sync: DocsSync = {
    status,
    files,
    busy: false,
    enable: vi.fn(async () => {}),
    disable: vi.fn(async () => {}),
    resolveMassDelete: vi.fn(async () => {}),
    canAdopt: false,
    folderOccupancy: vi.fn(async () => null),
    requestMerge: vi.fn(async () => "none" as const),
    canDecline: false,
    declineAdopt: vi.fn(async () => "none" as const),
    refresh: vi.fn(async () => {}),
  };
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => root.render(<DocsSyncControl sync={sync} files={files} />));
  return { container, unmount: () => { act(() => root.unmount()); document.body.innerHTML = ""; } };
}

const CASES: Array<[string, SyncStatus, FileStatesView, string, string]> = [
  ["local", { enabled: false, state: "local" }, EMPTY_FILE_STATES, "Sync off", "Sync is off"],
  ["off", { enabled: false, state: "off" }, EMPTY_FILE_STATES, "Sync off", "Sync is off"],
  ["off, turned off elsewhere", { enabled: false, state: "off", code: "resource_sync_turned_off_elsewhere" }, EMPTY_FILE_STATES, "Sync off", "Turned off on another device"],
  ["starting", { enabled: true, state: "starting" }, EMPTY_FILE_STATES, "Syncing…", "Syncing…"],
  ["syncing, listing complete and settled", { enabled: true, state: "syncing" }, settledFiles, "Synced", "Synced"],
  ["syncing, a file pending", { enabled: true, state: "syncing" }, pendingFiles, "Syncing…", "Syncing…"],
  ["syncing, listing incomplete", { enabled: true, state: "syncing" }, EMPTY_FILE_STATES, "Syncing…", "Syncing…"],
  ["blocked", { enabled: true, state: "blocked", code: "resource_sync_follower_failed" }, EMPTY_FILE_STATES, "Paused", "Sync paused"],
];

describe("DocsSyncControl header", () => {
  it.each(CASES)("%s: header text, aria-label, data-rp-type", (_name, status, files, text, label) => {
    const { container, unmount } = mount(status, files);
    const trigger = container.querySelector<HTMLButtonElement>(".comp-docs-sync__trigger")!;
    // Design-system rule: the header shows a word only when the folder needs a look.
    const shown = trigger.querySelector(".comp-docs-sync__trigger-text");
    if (text === "Paused") expect(shown!.textContent).toBe(text);
    else expect(shown).toBeNull();
    expect(trigger.getAttribute("aria-label")).toBe(label);
    expect(trigger.getAttribute("data-rp-type")).toBe("docs.sync-trigger");
    expect(trigger.getAttribute("data-rp-id")).toBe("docs-sync-trigger");
    expect(trigger.style.height).toBe("var(--toolbar-height)");
    unmount();
  });

  it("never relies on colour alone: every kind has text, off is the gray one, no transition or text-size class", () => {
    for (const kind of ["synced", "syncing", "off", "paused", "turnedOffElsewhere"] as const) {
      expect(headerText(kind).length).toBeGreaterThan(0);
      expect(statusText(kind).length).toBeGreaterThan(0);
    }
    expect(syncDot("synced")).toBe("none");
    expect(syncDot("off")).toBe("none");
    expect(syncDot("syncing")).toBe("syncing");
    expect(renderToStaticMarkup(createElement(DocsSyncDot, { dot: "syncing" }))).toContain("animate-pulse");
    expect(renderToStaticMarkup(createElement(DocsSyncDot, { dot: "syncing" }))).toContain("motion-reduce:animate-none");
    expect(renderToStaticMarkup(createElement(DocsSyncDot, { dot: "attention" }))).not.toContain("animate-");
    expect(syncDot("paused")).toBe("attention");
    expect(syncDot("turnedOffElsewhere")).toBe("attention");
    expect(headerShowsText("synced")).toBe(false);
    const { container, unmount } = mount({ enabled: true, state: "syncing" }, settledFiles);
    const cls = container.querySelector(".comp-docs-sync__trigger")!.className;
    expect(cls).not.toMatch(/transition|text-xs|text-sm|text-\[/);
    unmount();
  });

  it("the popover shows the turn-off note while on, last synced, and the pause line", () => {
    const { container, unmount } = mount({ enabled: true, state: "blocked", code: "x_code", lastSyncedAtMs: Date.UTC(2026, 10, 25, 10, 0, 0) }, EMPTY_FILE_STATES);
    openPanel(container);
    expect(document.body.textContent).toContain(SYNC_STRINGS.switch.label);
    expect(document.body.textContent).toContain(SYNC_STRINGS.popover.turnOffNote);
    expect(document.body.textContent).toContain(SYNC_STRINGS.status.blockedCommon);
    act(() => document.querySelector<HTMLButtonElement>(".comp-docs-sync__details-toggle")!.click());
    expect(document.querySelector(".comp-docs-sync__details-last")!.textContent).toMatch(/^Last synced: .+/);
    unmount();
  });

  it("the open panel is portaled outside the clipping navigator header (D6)", () => {
    const { container, unmount } = mount({ enabled: false, state: "local" }, EMPTY_FILE_STATES);
    openPanel(container);
    const panel = document.querySelector(".comp-docs-sync__panel")!;
    expect(panel).not.toBeNull();
    expect(container.contains(panel)).toBe(false);
    expect(panel.className).not.toMatch(/(^| )absolute( |$)|right-0/);
    unmount();
  });

  it("no turn-off note while sync is off", () => {
    const { container, unmount } = mount({ enabled: false, state: "local" }, EMPTY_FILE_STATES);
    openPanel(container);
    expect(document.body.textContent).not.toContain(SYNC_STRINGS.popover.turnOffNote);
    unmount();
  });

  it("statusView maps the Core states as designed", () => {
    expect(statusView({ enabled: false, state: "local" }, EMPTY_FILE_STATES).kind).toBe("off");
    expect(statusView({ enabled: true, state: "blocked" }, EMPTY_FILE_STATES).kind).toBe("paused");
    expect(statusView({ enabled: true, state: "starting" }, EMPTY_FILE_STATES).kind).toBe("syncing");
  });
});
