import { describe, expect, it, vi } from "vitest";
import {
  EMPTY_FILE_STATES,
  applyFileStates,
  fileBadge,
  massDeleteDetails,
  readAllFileStates,
  readFileStateChanges,
  isFolderTakenHeld,
  openUnlessHeld,
  heldReleaseDecision,
  isJoinPending,
  sdkSyncClient,
  statusView,
  type DocsSyncClient,
  type FileStatesAnswer,
  type FileStatesParams,
} from "./docs-sync";
import { FIXTURE_STATUS, createFixtureSyncClient } from "./docs-sync-fixture";
import { SYNC_STRINGS, asideText, fill } from "./sync-status-strings";

function pagedClient(pages: Record<string, FileStatesAnswer>, calls: FileStatesParams[]): DocsSyncClient {
  const base = createFixtureSyncClient("syncing");
  return {
    ...base,
    async fileStates(params = {}) {
      calls.push(params);
      const key = params.sinceRevision !== undefined ? `since:${params.cursor ?? ""}` : `full:${params.cursor ?? ""}`;
      return pages[key];
    },
  };
}

describe("file states", () => {
  it("reads every page of a full listing with the cursor and marks it complete", async () => {
    const calls: FileStatesParams[] = [];
    const client = pagedClient(
      {
        "full:": { state: "syncing", epoch: "e1", revision: 5, files: [{ fileId: "a", path: "A.md", state: "synced" }], next: "c1" },
        "full:c1": { state: "syncing", epoch: "e1", revision: 5, files: [{ fileId: "b", path: "B.md", state: "pending" }] },
      },
      calls,
    );
    const view = await readAllFileStates(client);
    expect(calls).toEqual([{ limit: 500 }, { limit: 500, cursor: "c1" }]);
    expect([...view.files.keys()]).toEqual(["A.md", "B.md"]);
    expect(view.complete).toBe(true);
    expect(view.epoch).toBe("e1");
  });

  it("applies changes since the revision and drops removed paths", async () => {
    const calls: FileStatesParams[] = [];
    const start = applyFileStates(
      EMPTY_FILE_STATES,
      { state: "syncing", epoch: "e1", revision: 5, files: [{ fileId: "a", path: "Old.md", state: "synced" }, { fileId: "b", path: "Keep.md", state: "synced" }] },
      true,
      true,
    );
    const client = pagedClient(
      { "since:": { state: "syncing", epoch: "e1", revision: 6, files: [{ fileId: null, path: "Old.md", state: "removed" }, { fileId: "c", path: "New.md", state: "pending" }] } },
      calls,
    );
    const view = await readFileStateChanges(client, start);
    expect(calls[0]).toMatchObject({ sinceRevision: 5, epoch: "e1" });
    expect([...view.files.keys()].sort()).toEqual(["Keep.md", "New.md"]);
    expect(view.revision).toBe(6);
  });

  it("reads in full again on reset or a new epoch", async () => {
    for (const changes of [
      { state: "syncing", epoch: "e1", revision: 9, reset: true, files: [] },
      { state: "syncing", epoch: "e2", revision: 1, files: [] },
    ] as FileStatesAnswer[]) {
      const calls: FileStatesParams[] = [];
      const start = applyFileStates(EMPTY_FILE_STATES, { state: "syncing", epoch: "e1", revision: 5, files: [{ fileId: "a", path: "Gone.md", state: "synced" }] }, true, true);
      const client = pagedClient({ "since:": changes, "full:": { state: "syncing", epoch: "e2", revision: 1, files: [{ fileId: "x", path: "Fresh.md", state: "synced" }] } }, calls);
      const view = await readFileStateChanges(client, start);
      expect([...view.files.keys()]).toEqual(["Fresh.md"]);
      expect(calls.at(-1)).toEqual({ limit: 500 });
    }
  });
});

describe("status view", () => {
  const full = applyFileStates(EMPTY_FILE_STATES, { state: "syncing", epoch: "e", revision: 1, files: [{ fileId: "a", path: "A.md", state: "synced" }] }, true, true);
  it("maps the states and codes to the screens", () => {
    expect(statusView(FIXTURE_STATUS.local, EMPTY_FILE_STATES)).toMatchObject({ kind: "off", on: false, firstEnable: true });
    expect(statusView(FIXTURE_STATUS.off, EMPTY_FILE_STATES)).toMatchObject({ kind: "off", on: false, firstEnable: false });
    expect(statusView(FIXTURE_STATUS.turned_off_elsewhere, EMPTY_FILE_STATES).kind).toBe("turnedOffElsewhere");
    expect(statusView(FIXTURE_STATUS.starting, EMPTY_FILE_STATES).kind).toBe("syncing");
    expect(statusView(FIXTURE_STATUS.syncing, full).kind).toBe("synced");
    expect(statusView(FIXTURE_STATUS.syncing, EMPTY_FILE_STATES).kind).toBe("syncing");
    expect(statusView(FIXTURE_STATUS.blocked_mass_delete_held, full)).toMatchObject({ kind: "paused", screen: "massDelete" });
    expect(statusView(FIXTURE_STATUS.blocked_root_unavailable, full)).toMatchObject({ kind: "paused", screen: "rootUnavailable" });
    expect(statusView(FIXTURE_STATUS.blocked_permission_needed, full)).toMatchObject({ kind: "paused", screen: null });
  });

  it("somebody else's Docs without a connection is offline, not paused", () => {
    expect(statusView(FIXTURE_STATUS.blocked_shared_offline, full)).toEqual({ kind: "offline", on: true, screen: null, firstEnable: false });
  });

  it("gives each tree row its mark", () => {
    const view = applyFileStates(
      EMPTY_FILE_STATES,
      {
        state: "syncing",
        epoch: "e",
        revision: 1,
        files: [
          { fileId: "conflict.9b2c", path: "Meeting (conflict).md", state: "synced", code: "conflict_copy" },
          { fileId: "m", path: "Meeting.md", state: "pending" },
          { fileId: "l", path: "Link.md", state: "conflict", code: "symlink" },
          { fileId: "o", path: "scratch.txt", state: "local_only" },
          { fileId: "h", path: "Guide/Index.HTML", state: "synced" },
          { fileId: "p", path: "Notes/Report.pdf", state: "synced" },
          { fileId: "a", path: "Guide/images/photo.png", state: "synced" },
          { fileId: "s", path: "Sheet.csv", state: "synced" },
          { fileId: "w", path: "Notes/Report.DOCX", state: "pending" },
          { fileId: "b", path: "Workbooks/Budget.xlsx", state: "synced" },
          { fileId: "c", path: "Board.rpcanvas/canvas.json", state: "synced" },
          { fileId: "i", path: "Board.rpcanvas/assets/image.png", state: "pending" },
          { fileId: "conflict.cc", path: "Copy.rpcanvas/canvas (conflict).json", state: "synced", code: "conflict_copy" },
        ],
      },
      true,
      true,
    );
    expect(fileBadge("Meeting (conflict).md", false, true, view)).toBe("conflictCopy");
    expect(fileBadge("Meeting.md", false, true, view)).toBe("pending");
    expect(fileBadge("Link.md", false, true, view)).toBe("conflict");
    expect(fileBadge("Sheet.csv", false, true, view)).toBe("synced");
    expect(fileBadge("Notes/Report.DOCX", false, true, view)).toBe("pending");
    expect(fileBadge("Workbooks/Budget.xlsx", false, true, view)).toBe("synced");
    expect(fileBadge("Workbooks/Unlisted.xlsm", false, true, view)).toBeNull();
    expect(fileBadge("scratch.txt", false, true, view)).toBe("deviceOnly");
    expect(fileBadge("Guide/Index.HTML", false, true, view)).toBe("synced");
    expect(fileBadge("Notes/Report.pdf", false, true, view)).toBe("synced");
    expect(fileBadge("Guide/images/photo.png", false, true, view)).toBe("synced");
    expect(fileBadge("Board.rpcanvas", false, true, view)).toBe("pending");
    expect(fileBadge("Copy.rpcanvas", false, true, view)).toBe("conflictCopy");
    expect(fileBadge("Unlisted.rpcanvas", false, true, view)).toBeNull();
    expect(fileBadge("unlisted.txt", false, true, { ...view, complete: false })).toBeNull();
    // Document types admitted by the policy do not show "This device only".
    for (const extension of [
      "md", "markdown", "html", "HTM", "css", "JS", "pdf", "dbml", "csv", "docx", "xlsx", "xlsm", "xlsb", "xls", "ods",
      "png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "ico", "avif",
    ]) {
      expect(fileBadge(`Nested/Unlisted.${extension}`, false, true, view)).toBeNull();
    }
    expect(fileBadge("Budget.csv.layout.sqlite", false, true, view)).toBe("deviceOnly");
    expect(fileBadge("Budget.csv", false, true, view)).toBeNull();
    expect(fileBadge("Budget.csv.layout.json", false, true, view)).toBeNull();
    expect(fileBadge("Meeting.md", false, false, view)).toBeNull();
    expect(fileBadge("Folder", true, true, view)).toBeNull();
  });
});

describe("mass delete", () => {
  it("shows at most 20 paths and counts the rest", () => {
    const paths = Array.from({ length: 25 }, (_, i) => `n${i}.md`);
    expect(massDeleteDetails({ removed: 40, total: 50, reviewToken: "t", samplePaths: paths })).toEqual({ shown: paths.slice(0, 20), more: 20 });
    expect(massDeleteDetails({ removed: 3, total: 30, reviewToken: "t", samplePaths: ["a", "b", "c"] }).more).toBe(0);
  });

  it("fixture: restore with the token clears the hold; a stale token is refused", async () => {
    const client = createFixtureSyncClient("blocked_mass_delete_held");
    await expect(client.resolveMassDelete("rt-stale", "restore")).rejects.toThrow("invalid_argument");
    await expect(client.resolveMassDelete("rt-0123456789abcdef", "restore")).resolves.toEqual({ outcome: "restored", count: 23 });
    expect((await client.status()).state).toBe("syncing");
    await expect(client.resolveMassDelete("rt-0123456789abcdef", "delete")).resolves.toEqual({ outcome: "none", count: 0 });
  });

  it("fills the copy variables", () => {
    expect(fill(SYNC_STRINGS.massDelete.body, { removed: 23, total: 30 })).toBe(
      "23 of 30 files are missing here. Nothing has been removed on your other devices yet.",
    );
    expect(fill(SYNC_STRINGS.massDelete.detailsMore, { n: 4 })).toBe("and 4 more");
  });
});

it("counts the files that only this computer has", () => {
  expect([1, 3].map(asideText)).toEqual(["1 file only on this computer", "3 files only on this computer"]);
});

describe("sdk client", () => {
  it("is null until the host has the whole surface", () => {
    expect(sdkSyncClient({})).toBeNull();
    expect(sdkSyncClient({ resourceSync: { status: async () => FIXTURE_STATUS.local } })).toBeNull();
    const fn = async () => FIXTURE_STATUS.local;
    expect(
      sdkSyncClient({ resourceSync: { status: fn, enable: fn, disable: fn, fileStates: fn, resolveMassDelete: fn, onChanged: fn } }),
    ).not.toBeNull();
  });
});

describe("update required (docs/0sync/105 7.3b)", () => {
  it("shows a blocked folder that needs a newer app as its own paused screen", () => {
    const blocked = { enabled: true, state: "blocked" as const };
    expect(statusView({ ...blocked, code: "sync_v4_update_required" }, EMPTY_FILE_STATES)).toMatchObject({
      kind: "paused",
      on: true,
      screen: "updateRequired",
    });
    expect(statusView({ ...blocked, code: "resource_sync_follower_failed" }, EMPTY_FILE_STATES).screen).toBeNull();
    expect(SYNC_STRINGS.updateRequired).toBe("Update RightPlace to keep syncing.");
  });
});

describe("first sync and repair (docs/0sync/87 A3, 92 section 11)", () => {
  it("shows unreadable history as paused on this device, and a first sync as syncing", () => {
    const syncing = { enabled: true, state: "syncing" as const };
    expect(statusView({ ...syncing, code: "resource_sync_history_unreadable" }, EMPTY_FILE_STATES)).toMatchObject({
      kind: "paused",
      on: true,
      screen: "historyUnreadable",
    });
    expect(statusView({ ...syncing, code: "resource_sync_follower_failed" }, EMPTY_FILE_STATES).screen).toBeNull();
    const starting = { enabled: true, state: "starting" as const, firstSync: { doneBytes: 1, totalBytes: 2 } };
    expect(statusView(starting, EMPTY_FILE_STATES)).toMatchObject({ kind: "syncing", screen: null });
  });

  it("passes the host's repair through, and omits it on a host without it", async () => {
    const fn = async () => FIXTURE_STATUS.local;
    const surface = { status: fn, enable: fn, disable: fn, fileStates: fn, resolveMassDelete: fn, onChanged: fn };
    expect(sdkSyncClient({ resourceSync: surface })?.repair).toBeUndefined();
    const repair = vi.fn(async () => ({ outcome: "repaired" as const }));
    const client = sdkSyncClient({ resourceSync: { ...surface, repair } });
    await expect(client?.repair?.()).resolves.toEqual({ outcome: "repaired" });
    expect(repair).toHaveBeenCalledTimes(1);
  });

  it("has an approved message for every outcome but cancel", () => {
    for (const outcome of ["repaired", "not_up_to_date", "read_only", "unavailable", "pending"] as const) {
      expect(SYNC_STRINGS.repair[outcome].length).toBeGreaterThan(0);
    }
    expect(SYNC_STRINGS.repair.pending).toBe("The repair will run when this device is back online.");
    expect(SYNC_STRINGS.historyUnreadable.status).toBe("Sync is paused on this device");
    expect(fill(SYNC_STRINGS.firstSync.progress, { done: "12 MB", total: "200 MB" })).toBe("Downloading 12 MB of 200 MB");
  });
});

describe("folder placement", () => {
  const files = EMPTY_FILE_STATES;
  it("maps the three held codes to a paused kind with the right screen", () => {
    expect(statusView({ enabled: true, state: "blocked", code: "resource_sync_folder_taken" }, files)).toMatchObject({ kind: "paused", screen: "folderTaken" });
    expect(statusView({ enabled: true, state: "blocked", code: "resource_sync_folder_outside_project" }, files)).toMatchObject({ kind: "paused", screen: "folderStopped", stopped: "outside" });
    expect(statusView({ enabled: true, state: "blocked", code: "resource_sync_folder_moved" }, files)).toMatchObject({ kind: "paused", screen: "folderStopped", stopped: "moved" });
    expect(statusView({ enabled: true, state: "blocked", code: "something_else" }, files).screen).toBeNull();
    // Somebody else's Docs: there is nothing to merge.
    expect(statusView({ enabled: true, state: "blocked", code: "resource_sync_folder_taken", shared: true }, files))
      .toEqual({ kind: "paused", on: true, screen: null, firstEnable: false });
  });

  it("passes folderOccupancy and requestMerge through only when the host has both", () => {
    const fn = async () => ({}) as never;
    const base = { status: fn, enable: fn, disable: fn, fileStates: fn, resolveMassDelete: fn, onChanged: fn };
    expect(sdkSyncClient({ resourceSync: base })!.folderOccupancy).toBeUndefined();
    expect(sdkSyncClient({ resourceSync: { ...base, folderOccupancy: fn } })!.requestMerge).toBeUndefined();
    const both = sdkSyncClient({ resourceSync: { ...base, folderOccupancy: fn, requestMerge: fn } })!;
    expect(typeof both.folderOccupancy).toBe("function");
    expect(typeof both.requestMerge).toBe("function");
  });
});

describe("isFolderTakenHeld (read before the first open writes anything)", () => {
  const held = async () => ({ enabled: true, state: "blocked", code: "resource_sync_folder_taken" });
  const surface = (status: () => Promise<unknown>, withAdopt = true) => ({
    resourceSync: { status, ...(withAdopt ? { folderOccupancy: async () => ({}), requestMerge: async () => ({}) } : {}) },
  });
  it("is true only for blocked + resource_sync_folder_taken on a host that can confirm", async () => {
    expect(await isFolderTakenHeld(surface(held))).toBe(true);
    expect(await isFolderTakenHeld(surface(async () => ({ enabled: true, state: "syncing" })))).toBe(false);
    expect(await isFolderTakenHeld(surface(async () => ({ enabled: true, state: "blocked", code: "resource_sync_root_unavailable" })))).toBe(false);
  });
  it("is false for somebody else's Docs, whose files are here and which nobody can merge", async () => {
    const shared = surface(async () => ({ ...(await held()), shared: true }));
    expect(await isFolderTakenHeld(shared)).toBe(false);
    const init = vi.fn(async () => {});
    expect(await openUnlessHeld(shared, init)).toBe("opened");
    expect(init).toHaveBeenCalledTimes(1);
  });
  it("is false (the Resource opens as today) without the surface, without the calls, or when status() fails", async () => {
    expect(await isFolderTakenHeld({})).toBe(false);
    expect(await isFolderTakenHeld(undefined)).toBe(false);
    expect(await isFolderTakenHeld(surface(held, false))).toBe(false);
    expect(await isFolderTakenHeld(surface(async () => { throw new Error("nope"); }))).toBe(false);
  });
});

describe("openUnlessHeld (no folder access while held)", () => {
  const sdkWith = (status: () => Promise<unknown>) => ({
    resourceSync: { status, folderOccupancy: async () => ({}), requestMerge: async () => ({}) },
  });
  it("held: init is never called", async () => {
    const init = vi.fn(async () => {});
    const result = await openUnlessHeld(sdkWith(async () => ({ enabled: true, state: "blocked", code: "resource_sync_folder_taken" })), init);
    expect(result).toBe("held");
    expect(init).not.toHaveBeenCalled();
  });
  it("not held, no surface or a failing status: init runs as today", async () => {
    for (const sdk of [sdkWith(async () => ({ enabled: true, state: "syncing" })), {}, sdkWith(async () => { throw new Error("x"); })]) {
      const init = vi.fn(async () => {});
      expect(await openUnlessHeld(sdk, init)).toBe("opened");
      expect(init).toHaveBeenCalledTimes(1);
    }
  });
});

describe("heldReleaseDecision (the old folder is never listed)", () => {
  const base = { canAdopt: true, heldFolderPath: "/p/rightplace/docs/notes", currentFolderPath: "/p/rightplace/docs/notes" };
  it("waits while held", () => {
    expect(heldReleaseDecision({ ...base, taken: true, declineStarted: false })).toBe("wait");
  });
  it("releases after a merge (same folder) or when the host cannot ask", () => {
    expect(heldReleaseDecision({ ...base, taken: false, declineStarted: false })).toBe("release");
    expect(heldReleaseDecision({ ...base, taken: true, canAdopt: false, declineStarted: false })).toBe("release");
  });
  it("after Use a separate folder it waits until the page sees the NEW folder path", () => {
    expect(heldReleaseDecision({ ...base, taken: false, declineStarted: true })).toBe("wait");
    expect(heldReleaseDecision({ ...base, taken: false, declineStarted: true, currentFolderPath: "/p/rightplace/docs/res-1" })).toBe("release");
  });
});

describe("isJoinPending", () => {
  it("recognises the refusal by code, message or text", () => {
    expect(isJoinPending({ code: "resource_sync_join_pending" })).toBe(true);
    expect(isJoinPending(new Error("root op refused: resource_sync_join_pending"))).toBe(true);
    expect(isJoinPending("resource_sync_join_pending")).toBe(true);
    expect(isJoinPending({ error: { code: "resource_sync_join_pending", message: "waiting" } })).toBe(true);
    expect(isJoinPending(new Error("docs_resource_identity_changed"))).toBe(false);
    expect(isJoinPending(null)).toBe(false);
  });
});
