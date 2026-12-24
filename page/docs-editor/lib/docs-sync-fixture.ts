// Dev-only answers of ctx.sdk.resourceSync for building the Docs sync screens before K5 lands.
// Copied from the sync team's sample (side-session notes, drafts/k46/docs-sync-fixture.json),
// with the later corrections: no file cap, `resource_sync_turned_off_elsewhere` on `off`, and
// conflict copies marked by file id. Loaded only by `docsSyncClient` in a vite dev build with
// VITE_DOCS_SYNC_FIXTURE=1. Pick the starting state with VITE_DOCS_SYNC_FIXTURE_SCENARIO.

import type { DocsSyncClient, FileStatesAnswer, SyncStatus } from "./docs-sync.js";

const DB = "rdb-88ad646181f0cd0f90e768fad2cc3417";

export const FIXTURE_STATUS: Record<string, SyncStatus> = {
  local: { enabled: false, state: "local", databaseId: null, lastSyncedAtMs: null, code: null },
  starting: { enabled: true, state: "starting", databaseId: DB, lastSyncedAtMs: null, code: null },
  syncing: { enabled: true, state: "syncing", databaseId: DB, lastSyncedAtMs: 1795600000000, code: null },
  off: { enabled: false, state: "off", databaseId: DB, lastSyncedAtMs: 1795600000000, code: null },
  turned_off_elsewhere: { enabled: false, state: "off", databaseId: DB, lastSyncedAtMs: 1795600000000, code: "resource_sync_turned_off_elsewhere" },
  blocked_root_unavailable: { enabled: true, state: "blocked", databaseId: DB, lastSyncedAtMs: null, code: "resource_sync_root_unavailable" },
  blocked_shared_offline: {
    enabled: true, state: "blocked", databaseId: DB, lastSyncedAtMs: 1795600000000, code: "resource_shared_offline",
    aside: { path: "/project/Notes (only on this computer)", files: 3 },
  },
  blocked_permission_needed: { enabled: true, state: "blocked", databaseId: DB, lastSyncedAtMs: null, code: "resource_sync_permission_needed" },
  blocked_mass_delete_held: {
    enabled: true,
    state: "blocked",
    databaseId: DB,
    lastSyncedAtMs: 1795600000000,
    code: "resource_sync_mass_delete_held",
    massDelete: { removed: 23, total: 30, reviewToken: "rt-0123456789abcdef", samplePaths: ["Notes/Meeting.md", "Notes/Agenda.md", "Plan.md"] },
  },
};

const FULL_FIRST_PAGE: FileStatesAnswer = {
  state: "syncing",
  epoch: "ep-7f3a",
  revision: 12,
  files: [
    { fileId: "mirror.file.a1", path: "Agenda.md", state: "synced", changeRevision: 3 },
    { fileId: "conflict.9b2c", path: "Meeting (conflict).md", state: "synced", code: "conflict_copy", changeRevision: 11 },
    { fileId: "mirror.file.c3", path: "Meeting.md", state: "pending", changeRevision: 12 },
    { fileId: null, path: "New.md", state: "pending", code: "not_in_store", changeRevision: 12 },
    { fileId: "mirror.file.d4", path: "Notes/Link.md", state: "conflict", code: "symlink", changeRevision: 9 },
  ],
  next: "Notes/Link.md",
};

const FULL_LAST_PAGE: FileStatesAnswer = { state: "syncing", epoch: "ep-7f3a", revision: 12, files: [] };

export function createFixtureSyncClient(scenario?: string): DocsSyncClient {
  let status: SyncStatus = { ...(FIXTURE_STATUS[scenario ?? ""] ?? FIXTURE_STATUS.local) };
  const listeners = new Set<(change: { revision?: number }) => void>();
  const changed = () => {
    for (const listener of listeners) listener({ revision: 12 });
  };
  return {
    async status() {
      return status;
    },
    async enable() {
      status = { ...FIXTURE_STATUS.syncing };
      changed();
      return status;
    },
    async disable() {
      status = { ...FIXTURE_STATUS.off };
      changed();
      return status;
    },
    async fileStates(params) {
      if (!status.enabled) return { state: "off", epoch: "ep-7f3a", revision: 12, files: [] };
      if (params?.sinceRevision !== undefined) return { state: status.state, epoch: "ep-7f3a", revision: 12, files: [] };
      return params?.cursor ? FULL_LAST_PAGE : FULL_FIRST_PAGE;
    },
    async resolveMassDelete(reviewToken, decision) {
      if (status.code === "resource_sync_root_unavailable") throw new Error("resource_sync_root_unavailable");
      const held = status.massDelete;
      if (!held) return { outcome: "none", count: 0 };
      if (held.reviewToken !== reviewToken) throw new Error("invalid_argument");
      status = { ...FIXTURE_STATUS.syncing };
      changed();
      return { outcome: decision === "restore" ? "restored" : "deleted", count: held.removed };
    },
    async onChanged(callback) {
      listeners.add(callback);
      return () => {
        listeners.delete(callback);
      };
    },
  };
}
