/// <reference types="vite/client" />
// Docs folder sync: the client Docs reads (`ctx.sdk.resourceSync`, plan 65 K5 / W3b) and the pure
// rules the sync screens are drawn from. The UI never calls the SDK directly; it goes through
// `docsSyncClient`, which answers from the dev fixture only in a vite dev build with
// VITE_DOCS_SYNC_FIXTURE=1 (the branch is removed from production builds).

import { sync } from "../../../applet.json";

export type SyncState = "local" | "starting" | "syncing" | "off" | "blocked";

export interface MassDeleteHold {
  removed: number;
  total: number;
  reviewToken: string;
  samplePaths: string[];
}

export interface SyncStatus {
  enabled: boolean;
  state: SyncState;
  databaseId?: string | null;
  lastSyncedAtMs?: number | null;
  code?: string | null;
  massDelete?: MassDeleteHold;
  /** With `massDelete`, for its owner: other people have this Docs and would lose the files too. */
  sharedWithOthers?: true;
  /** Somebody else's Docs: its sync is the owner's, so nothing here can be merged, separated or repaired. */
  shared?: true;
  /** While `starting` on a first sync: the bytes of the current download step. */
  firstSync?: { doneBytes: number; totalBytes: number };
  /** Somebody else's Docs: the folder beside it with what changed only on this computer, while files lie there. */
  aside?: { path: string; files: number };
}

export type FileSyncState = "synced" | "pending" | "conflict" | "local_only" | "removed";

export interface FileStateEntry {
  fileId: string | null;
  path: string;
  state: FileSyncState;
  code?: string;
  changeRevision?: number;
}

export interface FileStatesAnswer {
  state: SyncState;
  epoch: string;
  revision: number;
  reset?: boolean;
  files: FileStateEntry[];
  next?: string;
}

export interface FileStatesParams {
  sinceRevision?: number;
  epoch?: string;
  /** The opaque `next` of the previous page; valid for the same epoch and mode. */
  cursor?: string;
  limit?: number;
}

export type MassDeleteDecision = "restore" | "delete";

/** What `folderOccupancy()` answers while a same-name folder with other files holds the join. */
export interface FolderOccupancy {
  domainFiles: number;
  otherFiles: number;
  /** The counts are lower bounds (the host stopped counting). */
  truncated?: boolean;
}

/** `requestMerge()`: the host opens its own confirm; `changed` = the folder changed meanwhile, re-read and retry. */
export type MergeOutcome = "adopted" | "cancelled" | "changed" | "none";
export type DeclineOutcome = "relocated" | "none";
/** `repair()`: the host asks in its own dialog, then uploads this device's copy as a new starting point. */
export type RepairOutcome = "repaired" | "cancelled" | "not_up_to_date" | "read_only" | "unavailable" | "pending";

export interface DocsSyncClient {
  status(): Promise<SyncStatus>;
  enable(): Promise<SyncStatus>;
  disable(): Promise<SyncStatus>;
  fileStates(params?: FileStatesParams): Promise<FileStatesAnswer>;
  resolveMassDelete(reviewToken: string, decision: MassDeleteDecision): Promise<{ outcome: string; count: number }>;
  onChanged(callback: (change: { revision?: number }) => void): Promise<() => void>;
  /** Folder placement (§ P): absent on a host without it, then Docs shows no merge dialog. */
  folderOccupancy?(): Promise<FolderOccupancy>;
  /** "Merge into it": Core draws the confirm (folder name and file count) and performs the adopt on OK. */
  requestMerge?(): Promise<{ outcome: MergeOutcome }>;
  /** "Use a separate folder": Core relocates the Resource to rightplace/docs/{resourceId}; never into the occupied folder. */
  declineAdopt?(): Promise<{ outcome: DeclineOutcome }>;
  /** "Repair sync from this device": Core draws the confirm; absent on a host without it. */
  repair?(): Promise<{ outcome: RepairOutcome }>;
}

/** Part of the folder's sync history can't be read on this device; it waits for a repair elsewhere. */
export const HISTORY_UNREADABLE = "resource_sync_history_unreadable";
export const MASS_DELETE_HELD = "resource_sync_mass_delete_held";
export const ROOT_UNAVAILABLE = "resource_sync_root_unavailable";
export const TURNED_OFF_ELSEWHERE = "resource_sync_turned_off_elsewhere";
export const FOLDER_TAKEN = "resource_sync_folder_taken";
/** This app is older than the synced data (docs/0sync/105 7.3b); nothing is lost, updating resumes sync. */
export const UPDATE_REQUIRED = "sync_v4_update_required";
/** A joined folder is not attached yet: every resourceRoot op is refused with this until the first import ends. */
export const JOIN_PENDING = "resource_sync_join_pending";
/** Somebody else's Docs without a connection, also shortly at every start: nothing is wrong with the folder. */
export const SHARED_OFFLINE = "resource_shared_offline";
/** Somebody else's Docs: the folder has to go beside its place, and a program has a file of it open. It is tried again by itself. */
export const SHARED_FILE_BUSY = "resource_shared_file_busy";
/** The same, while another Applet of the project cannot be read: its folder may lie in this one. */
export const SHARED_APPLET_UNREAD = "resource_shared_applet_unread";
export const FOLDER_OUTSIDE_PROJECT = "resource_sync_folder_outside_project";
export const FOLDER_MOVED = "resource_sync_folder_moved";
/** The widest page the host answers (W3b: 200 by default, 500 at most). */
export const FILE_STATES_PAGE = 500;

interface SdkResourceSync {
  status?: () => Promise<SyncStatus>;
  enable?: () => Promise<SyncStatus>;
  disable?: () => Promise<SyncStatus>;
  fileStates?: (params?: FileStatesParams) => Promise<FileStatesAnswer>;
  resolveMassDelete?: (reviewToken: string, decision: MassDeleteDecision) => Promise<{ outcome: string; count: number }>;
  onChanged?: (callback: (change?: { revision?: number }) => void) => Promise<() => void>;
  folderOccupancy?: () => Promise<FolderOccupancy>;
  requestMerge?: () => Promise<{ outcome: MergeOutcome }>;
  declineAdopt?: () => Promise<{ outcome: DeclineOutcome }>;
  repair?: () => Promise<{ outcome: RepairOutcome }>;
}

/** The real client, or null while the host has no complete resourceSync surface (before K5). */
export function sdkSyncClient(sdk: unknown): DocsSyncClient | null {
  const rs = (sdk as { resourceSync?: SdkResourceSync } | null | undefined)?.resourceSync;
  if (!rs?.status || !rs.enable || !rs.disable || !rs.fileStates || !rs.resolveMassDelete || !rs.onChanged) return null;
  const { status, enable, disable, fileStates, resolveMassDelete, onChanged, folderOccupancy, requestMerge, declineAdopt, repair } = rs;
  return {
    ...(folderOccupancy && requestMerge
      ? { folderOccupancy: () => folderOccupancy(), requestMerge: () => requestMerge() }
      : {}),
    ...(declineAdopt ? { declineAdopt: () => declineAdopt() } : {}),
    ...(repair ? { repair: () => repair() } : {}),
    status: () => status(),
    enable: () => enable(),
    disable: () => disable(),
    fileStates: (params) => fileStates(params),
    resolveMassDelete: (token, decision) => resolveMassDelete(token, decision),
    onChanged: (callback) => onChanged((change) => callback(change ?? {})),
  };
}

/**
 * Whether this Resource's join is held by a same-name folder with other files. Read BEFORE the first open
 * initialises the folder: a held folder must not be written until the user confirms. Any failure or a host
 * without the surface answers false, so existing Resources open exactly as before. So does somebody else's
 * Docs: there is nothing to confirm, and its files are here.
 */
export async function isFolderTakenHeld(sdk: unknown): Promise<boolean> {
  try {
    const rs = (sdk as { resourceSync?: SdkResourceSync } | null | undefined)?.resourceSync;
    if (!rs?.status || !rs.folderOccupancy || !rs.requestMerge) return false;
    const status = await rs.status();
    return status?.state === "blocked" && status.code === FOLDER_TAKEN && !status.shared;
  } catch {
    return false;
  }
}

/** Dev-only: a vite dev build started with VITE_DOCS_SYNC_FIXTURE=1. Always false in a production build. */
export function syncFixtureEnabled(): boolean {
  return import.meta.env.DEV && import.meta.env.VITE_DOCS_SYNC_FIXTURE === "1";
}

export async function docsSyncClient(sdk: unknown): Promise<DocsSyncClient | null> {
  if (import.meta.env.DEV && syncFixtureEnabled()) {
    const { createFixtureSyncClient } = await import("./docs-sync-fixture.js");
    return createFixtureSyncClient(import.meta.env.VITE_DOCS_SYNC_FIXTURE_SCENARIO);
  }
  return sdkSyncClient(sdk);
}

// ── Per-file states ────────────────────────────────────────────

export interface FileStatesView {
  epoch: string | null;
  revision: number;
  /** Path (Docs-root-relative, with extension) to its entry. */
  files: Map<string, FileStateEntry>;
  canvasBadges: Map<string, FileBadge>;
  /** Every page of a full listing was read. */
  complete: boolean;
}

export const EMPTY_FILE_STATES: FileStatesView = {
  epoch: null, revision: 0, files: new Map(), canvasBadges: new Map(), complete: false,
};

/** True when the answer replaces the view instead of adding to it. */
export function needsFullRead(view: FileStatesView, answer: FileStatesAnswer): boolean {
  return Boolean(answer.reset) || (view.epoch !== null && answer.epoch !== view.epoch);
}

/** Applies one page. `full` is true for a page of a full listing (no `sinceRevision`). */
export function applyFileStates(view: FileStatesView, answer: FileStatesAnswer, full: boolean, firstPage: boolean): FileStatesView {
  const files = full && firstPage ? new Map<string, FileStateEntry>() : new Map(view.files);
  for (const entry of answer.files) {
    if (entry.state === "removed") files.delete(entry.path);
    else files.set(entry.path, entry);
  }
  return {
    epoch: answer.epoch,
    revision: answer.revision,
    files,
    canvasBadges: collectCanvasBadges(files),
    complete: full ? !answer.next : view.complete,
  };
}

/** Reads every page of a full listing. */
export async function readAllFileStates(client: DocsSyncClient): Promise<FileStatesView> {
  let view = EMPTY_FILE_STATES;
  let cursor: string | undefined;
  let first = true;
  for (;;) {
    const answer = await client.fileStates({ limit: FILE_STATES_PAGE, ...(cursor ? { cursor } : {}) });
    view = applyFileStates(view, answer, true, first);
    first = false;
    if (answer.state === "off" || !answer.next) return { ...view, complete: true };
    cursor = answer.next;
  }
}

/** Reads the changes after an event; falls back to a full read on reset or a new epoch. */
export async function readFileStateChanges(client: DocsSyncClient, view: FileStatesView): Promise<FileStatesView> {
  if (view.epoch === null) return readAllFileStates(client);
  const since = { sinceRevision: view.revision, epoch: view.epoch };
  let next = view;
  let cursor: string | undefined;
  for (;;) {
    const answer = await client.fileStates({ ...since, limit: FILE_STATES_PAGE, ...(cursor ? { cursor } : {}) });
    if (needsFullRead(view, answer)) return readAllFileStates(client);
    next = applyFileStates(next, answer, false, false);
    if (!answer.next) return next;
    cursor = answer.next;
  }
}

// ── What the screens show ──────────────────────────────────────

export type StatusKind = "synced" | "syncing" | "off" | "offline" | "paused" | "turnedOffElsewhere";
export type SyncScreen = "massDelete" | "rootUnavailable" | "folderTaken" | "folderStopped" | "historyUnreadable" | "updateRequired" | null;

export interface StatusView {
  kind: StatusKind;
  /** The switch position. */
  on: boolean;
  screen: SyncScreen;
  /** A first enable asks for confirmation; turning on again does not. */
  firstEnable: boolean;
  /** For `folderStopped`: which A-side stop it is. */
  stopped?: "outside" | "moved";
}

export function statusView(status: SyncStatus, files: FileStatesView): StatusView {
  const firstEnable = status.state === "local";
  if (status.state === "off" && status.code === TURNED_OFF_ELSEWHERE) {
    return { kind: "turnedOffElsewhere", on: false, screen: null, firstEnable: false };
  }
  if (status.state === "local" || status.state === "off" || !status.enabled) {
    return { kind: "off", on: false, screen: null, firstEnable };
  }
  if (status.state === "blocked") {
    if (status.code === SHARED_OFFLINE) return { kind: "offline", on: true, screen: null, firstEnable: false };
    if (status.code === FOLDER_TAKEN && !status.shared) return { kind: "paused", on: true, screen: "folderTaken", firstEnable: false };
    if (status.code === UPDATE_REQUIRED) return { kind: "paused", on: true, screen: "updateRequired", firstEnable: false };
    if (status.code === FOLDER_OUTSIDE_PROJECT || status.code === FOLDER_MOVED) {
      return {
        kind: "paused",
        on: true,
        screen: "folderStopped",
        firstEnable: false,
        stopped: status.code === FOLDER_MOVED ? "moved" : "outside",
      };
    }
    const screen: SyncScreen =
      status.code === MASS_DELETE_HELD && status.massDelete ? "massDelete" : status.code === ROOT_UNAVAILABLE ? "rootUnavailable" : null;
    return { kind: "paused", on: true, screen, firstEnable: false };
  }
  if (status.state === "starting") return { kind: "syncing", on: true, screen: null, firstEnable: false };
  if (status.code === HISTORY_UNREADABLE) return { kind: "paused", on: true, screen: "historyUnreadable", firstEnable: false };
  const settled = files.complete && [...files.files.values()].every((entry) => entry.state === "synced" || entry.state === "local_only");
  return { kind: settled ? "synced" : "syncing", on: true, screen: null, firstEnable: false };
}

export type FileBadge = "synced" | "pending" | "conflict" | "conflictCopy" | "deviceOnly" | null;

function collectCanvasBadges(files: Map<string, FileStateEntry>): Map<string, FileBadge> {
  const rank = { synced: 1, pending: 2, conflictCopy: 3, conflict: 4 } as const;
  type Badge = keyof typeof rank;
  const badges = new Map<string, Badge>();
  for (const { path, state, code } of files.values()) {
    const root = /\.rpcanvas\//i.exec(path);
    if (!root || state === "local_only" || state === "removed") continue;
    const packagePath = path.slice(0, root.index + root[0].length - 1);
    const sceneCopy = path.startsWith(`${packagePath}/canvas (conflict`);
    const badge = state === "conflict" ? "conflict" : state === "synced" && (code === "conflict_copy" || sceneCopy) ? "conflictCopy" : state;
    const previous = badges.get(packagePath);
    if (!previous || rank[badge] > rank[previous]) badges.set(packagePath, badge);
  }
  for (const [path, badge] of badges) {
    if (badge === "synced" && !files.has(`${path}/canvas.json`)) badges.delete(path);
  }
  return badges;
}

// Unscoped suffix globs cover individual files. Canvas directories use the
// separately aggregated status of their admitted package members.
const SYNCED_SUFFIXES = sync.files.workingFolder.includeGlobs
  .filter((glob) => glob.startsWith("**/?*.") && !glob.slice(3).includes("/"))
  .map((glob) => glob.slice("**/?*".length));

function isSyncedKind(path: string): boolean {
  const name = path.slice(path.lastIndexOf("/") + 1).toLowerCase();
  return SYNCED_SUFFIXES.some((suffix) => name.length > suffix.length && name.endsWith(suffix));
}

/**
 * The mark next to a tree row. Only while sync is on, and only for files: a listed file shows its
 * state, and a listed conflict copy its badge. "This device only" is shown for types outside
 * the policy once the listing is known. Unlisted types admitted by the policy have no badge.
 */
export function fileBadge(path: string, isFolder: boolean, on: boolean, files: FileStatesView): FileBadge {
  if (!on || isFolder) return null;
  if (/\.rpcanvas$/i.test(path)) return files.canvasBadges.get(path) ?? null;
  const entry = files.files.get(path);
  if (!isSyncedKind(path)) return files.complete || entry ? "deviceOnly" : null;
  if (!entry) return null;
  if (entry.code === "conflict_copy") return "conflictCopy";
  if (entry.state === "local_only" || entry.state === "removed") return null;
  return entry.state;
}

/** Up to 20 sample paths, then the "and {n} more" count. */
export function massDeleteDetails(hold: MassDeleteHold): { shown: string[]; more: number } {
  const shown = hold.samplePaths.slice(0, 20);
  return { shown, more: Math.max(0, hold.removed - shown.length) };
}

/**
 * The first open of a Resource: the held check comes BEFORE any folder access. A held folder is never
 * listed, initialised or read here; only the confirm screen is shown until the user decides.
 */
export async function openUnlessHeld(sdk: unknown, init: () => Promise<unknown>): Promise<"held" | "opened"> {
  if (await isFolderTakenHeld(sdk)) return "held";
  await init();
  return "opened";
}

/**
 * When a held Resource may open. While held (and the host can ask) wait. After "Use a separate folder" the
 * page must also see the NEW folder path before anything is listed: the old folder is never listed.
 */
export function heldReleaseDecision(input: {
  taken: boolean;
  canAdopt: boolean;
  declineStarted: boolean;
  heldFolderPath: string;
  currentFolderPath: string;
}): "wait" | "release" {
  if (input.taken && input.canAdopt) return "wait";
  if (input.declineStarted && input.currentFolderPath === input.heldFolderPath) return "wait";
  return "release";
}

/** Whether an error (from initResource or another root op) is the "joined folder not attached yet" refusal. */
export function isJoinPending(error: unknown): boolean {
  if (typeof error === "string") return error.includes(JOIN_PENDING);
  // A rejected `ctx.methods[...]` call carries the host's `{ error: { code, message } }` envelope.
  const outer = error as { code?: unknown; message?: unknown; error?: unknown } | null | undefined;
  const e = outer?.error && typeof outer.error === "object" ? (outer.error as { code?: unknown; message?: unknown }) : outer;
  return e?.code === JOIN_PENDING || (typeof e?.message === "string" && e.message.includes(JOIN_PENDING));
}
