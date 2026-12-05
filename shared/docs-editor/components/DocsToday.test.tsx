// @vitest-environment jsdom
// Today's Core (no folder placement calls): every status shape it answers leaves the Docs flow exactly as it
// was: no held check, no banner, no join-pending retry, the same "Sync this folder" switch and labels.
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import DocsSyncControl from "./DocsSyncControl";
import { EMPTY_FILE_STATES, isFolderTakenHeld, isJoinPending, openUnlessHeld, sdkSyncClient, statusView, type SyncStatus } from "../lib/docs-sync";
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

const TODAY: SyncStatus[] = [
  { enabled: false, state: "local", code: null },
  { enabled: false, state: "off", code: null },
  { enabled: false, state: "off", code: "resource_sync_turned_off_elsewhere" },
  { enabled: true, state: "starting", code: null },
  { enabled: true, state: "syncing", code: null },
  { enabled: true, state: "blocked", code: "resource_sync_root_unavailable" },
  { enabled: true, state: "blocked", code: "resource_sync_follower_failed" },
];

/** A host of today: the old calls only. */
function todaySdk(status: SyncStatus) {
  const fn = async () => status;
  return { resourceSync: { status: fn, enable: fn, disable: fn, fileStates: fn, resolveMassDelete: fn, onChanged: async () => () => {} } };
}

describe("today's Core status shapes leave the Docs flow unchanged", () => {
  it.each(TODAY.map((s) => [`${s.state}/${s.code ?? "null"}`, s] as const))("%s", async (_name, status) => {
    const sdk = todaySdk(status);
    // The client has none of the new calls.
    const client = sdkSyncClient(sdk)!;
    expect(client.folderOccupancy).toBeUndefined();
    expect(client.requestMerge).toBeUndefined();
    expect(client.declineAdopt).toBeUndefined();
    // No held check: the first open runs initResource as always.
    expect(await isFolderTakenHeld(sdk)).toBe(false);
    const init = vi.fn(async () => {});
    expect(await openUnlessHeld(sdk, init)).toBe("opened");
    expect(init).toHaveBeenCalledTimes(1);
    // No banner or stopped notice screen.
    const view = statusView(status, EMPTY_FILE_STATES);
    expect(view.screen === "folderTaken" || view.screen === "folderStopped").toBe(false);
  });

  it("no join-pending retry for any ordinary init error", () => {
    for (const error of [new Error("docs_resource_identity_changed"), new Error("resource_db_not_owner"), "boom", null, undefined]) {
      expect(isJoinPending(error)).toBe(false);
    }
  });

  it.each(TODAY.filter((s) => s.state !== "blocked" || s.code === "resource_sync_follower_failed").map((s) => [`${s.state}/${s.code ?? "null"}`, s] as const))(
    "the control keeps its switch and labels: %s",
    (_name, status) => {
      const sync: DocsSync = {
        status,
        files: EMPTY_FILE_STATES,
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
      act(() => root.render(<DocsSyncControl sync={sync} files={EMPTY_FILE_STATES} />));
      openPanel(container);
      expect(document.body.textContent).toContain(SYNC_STRINGS.switch.label);
      expect(document.body.textContent).toContain(SYNC_STRINGS.switch.description);
      expect(document.body.textContent).not.toContain(SYNC_STRINGS.folderTaken.merge);
      expect(document.body.textContent).not.toContain(SYNC_STRINGS.folderTaken.title);
      expect(document.querySelector(".comp-docs-folder-taken")).toBeNull();
      act(() => root.unmount());
      document.body.innerHTML = "";
    },
  );
});
