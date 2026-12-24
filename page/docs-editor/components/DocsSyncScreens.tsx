// The per-file sync mark in the tree and the two blocking screens (plan 65 K5 copy and layout):
// "Files were removed from this folder" (mass-delete hold) and "Folder not available".

import { useEffect, useState } from "react";
import { ChevronDown, ChevronRight, FolderOpen, FolderX } from "lucide-react";
import { sidebarNavigation } from "@rightplace/file-navigator";
import { Button, ConfirmDialog } from "@rightplace/ui";
import { massDeleteDetails, type FileBadge, type FolderOccupancy, type MassDeleteDecision, type MergeOutcome, type MassDeleteHold } from "../lib/docs-sync.js";
import { SYNC_STRINGS, asideText, fill } from "../lib/sync-status-strings.js";
import { docsSidebarRowStyle } from "../lib/docs-nav.js";
import { useForeign, useReadOnly } from "../lib/read-only.js";
import { DocsSyncDot } from "./DocsSyncControl.js";

const S = SYNC_STRINGS;

export function DocsSyncBadge({ badge }: { badge: FileBadge }) {
  if (!badge) return null;
  if (badge === "deviceOnly") {
    return (
      <span className="comp-docs-sync-badge comp-docs-sync-badge--device-only shrink-0 opacity-70" title={S.tree.deviceOnlyTooltip}>
        {S.tree.deviceOnly}
      </span>
    );
  }
  if (badge === "conflictCopy") {
    return (
      <span className="comp-docs-sync-badge comp-docs-sync-badge--conflict-copy shrink-0 rounded px-1 bg-foreground/[0.06] opacity-90">
        {S.tree.conflictCopy}
      </span>
    );
  }
  // Design-system sync indicator: a synced file shows nothing; pending is a blue dot, a conflict an amber one.
  if (badge === "synced") return null;
  const label = badge === "conflict" ? "Sync conflict" : S.header.syncing;
  return (
    <span className={`comp-docs-sync-badge comp-docs-sync-badge--${badge} shrink-0 flex h-4 w-3 items-center justify-center`} role="img" aria-label={label} title={label}>
      <DocsSyncDot dot={badge === "conflict" ? "attention" : "syncing"} />
    </span>
  );
}

/**
 * One quiet line in the file list: how many files of this Docs only this computer has, and the way to them. The
 * sidebar draws the same line from the model (nav/use-host-sidebar.ts).
 */
export function DocsAsideLine({ files, onOpen }: { files: number; onOpen: () => void }) {
  return (
    <div className={"comp-docs-aside nav-section-title " + sidebarNavigation.row} style={docsSidebarRowStyle}>
      <span className="comp-docs-aside__text mr-auto min-w-0 truncate">{asideText(files)}</span>
      <button type="button" className={"comp-docs-aside__open " + sidebarNavigation.action} title={S.aside.open} aria-label={S.aside.open} onClick={onOpen}>
        <FolderOpen size={14} />
      </button>
    </div>
  );
}

export function DocsMassDelete({
  hold,
  sharedWithOthers = false,
  busy,
  onResolve,
}: {
  hold: MassDeleteHold;
  /** This account's own Docs, and other people have it (`status().sharedWithOthers`). */
  sharedWithOthers?: boolean;
  busy: boolean;
  onResolve: (decision: MassDeleteDecision) => Promise<void>;
}) {
  const [details, setDetails] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const readOnly = useReadOnly();
  const foreign = useForeign();
  // Everybody has the files of a shared Docs, not only the other devices of one person.
  const copy = foreign || sharedWithOthers ? S.massDeleteShared : S.massDelete;
  const { shown, more } = massDeleteDetails(hold);
  const resolve = (decision: MassDeleteDecision) => {
    onResolve(decision).catch((error) => {
      // A stale token or an unavailable folder: the status re-read shows the current screen.
      console.warn("[docs-sync] resolveMassDelete failed", error instanceof Error ? error.message : String(error));
    });
  };
  return (
    <div className="comp-docs-mass-delete absolute inset-0 z-30 flex items-center justify-center bg-background/95 px-6">
      <div className="comp-docs-mass-delete__card flex max-w-md flex-col gap-3">
        <div className="comp-docs-mass-delete__title font-semibold">{S.massDelete.title}</div>
        <div className="comp-docs-mass-delete__body opacity-90">
          {fill(copy.body, { removed: hold.removed, total: hold.total })}
        </div>
        <div className="comp-docs-mass-delete__details">
          <button
            className="comp-docs-mass-delete__details-toggle flex items-center gap-1 opacity-70 hover:opacity-100"
            onClick={() => setDetails((v) => !v)}
            aria-expanded={details}
          >
            {details ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
            {S.massDelete.details}
          </button>
          {details && (
            <ul className="comp-docs-mass-delete__paths pl-4 opacity-70 break-all">
              {shown.map((path) => (
                <li key={path} className="comp-docs-mass-delete__path">{path}</li>
              ))}
              {more > 0 && <li className="comp-docs-mass-delete__more">{fill(S.massDelete.detailsMore, { n: more })}</li>}
            </ul>
          )}
        </div>
        <div className="comp-docs-mass-delete__restore flex flex-col gap-1">
          <Button className="comp-docs-mass-delete__restore-button self-start" size="lg" disabled={busy} onClick={() => resolve("restore")}>
            {S.massDelete.restore}
          </Button>
          <div className="comp-docs-mass-delete__restore-help opacity-70">{copy.restoreHelp}</div>
        </div>
        {!readOnly && (
          <Button
            className="comp-docs-mass-delete__delete-button self-start"
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={() => setConfirming(true)}
          >
            {copy.deleteEverywhere}
          </Button>
        )}
      </div>
      <ConfirmDialog
        open={confirming && !readOnly}
        title={copy.confirm.title}
        description={fill(copy.confirm.body, { removed: hold.removed })}
        confirmLabel={copy.confirm.delete}
        cancelLabel={S.massDelete.confirm.cancel}
        variant="warning"
        onConfirm={() => {
          setConfirming(false);
          resolve("delete");
        }}
        onCancel={() => setConfirming(false)}
      />
    </div>
  );
}

export function DocsRootUnavailable() {
  return (
    <div className="comp-docs-root-unavailable absolute inset-0 z-30 flex items-center justify-center bg-background/95 px-6">
      <div className="comp-docs-root-unavailable__card flex max-w-md flex-col items-center gap-2 text-center">
        <FolderX size={24} className="comp-docs-root-unavailable__icon opacity-70" />
        <div className="comp-docs-root-unavailable__title font-semibold">{S.rootUnavailable.title}</div>
        <div className="comp-docs-root-unavailable__body opacity-70">{S.rootUnavailable.body}</div>
      </div>
    </div>
  );
}

/**
 * A same-name folder with other files holds the join: nothing is written and nothing is merged until the
 * user confirms. Shown only when the host can answer the occupancy and confirm calls.
 */
/** Resources whose user chose "Leave unsynced for now" in this session: the banner stays a one-line notice. */
const leftUnsynced = new Set<string>();

/**
 * The banner on a HELD Docs page (a same-name folder with other files holds the join): nothing is read or
 * written until the user decides. Docs draws this banner; the confirm for "Merge into it" is Core's
 * (`requestMerge`). Shown only when the host answers the occupancy and merge calls.
 */
export function DocsFolderTaken({
  resourceKey,
  onDecline,
  folderName,
  canAdopt,
  busy,
  loadOccupancy,
  onMerge,
}: {
  resourceKey: string;
  /** Absent when the host cannot relocate: no "separate folder" button. */
  onDecline?: () => Promise<unknown>;
  folderName: string;
  canAdopt: boolean;
  busy: boolean;
  loadOccupancy: () => Promise<FolderOccupancy | null>;
  /** Opens the host confirm; `changed` means the folder changed meanwhile. */
  onMerge: () => Promise<MergeOutcome>;
}) {
  const [occupancy, setOccupancy] = useState<FolderOccupancy | null>(null);
  const [details, setDetails] = useState(false);
  const [leftNow, setLeft] = useState(false);
  const left = leftNow || leftUnsynced.has(resourceKey);
  const reload = () =>
    loadOccupancy()
      .then((o) => setOccupancy(o))
      .catch((error) => console.warn("[docs-sync] folderOccupancy failed", error instanceof Error ? error.message : String(error)));
  useEffect(() => {
    if (!canAdopt) return;
    let live = true;
    loadOccupancy()
      .then((o) => {
        if (live) setOccupancy(o);
      })
      .catch((error) => console.warn("[docs-sync] folderOccupancy failed", error instanceof Error ? error.message : String(error)));
    return () => {
      live = false;
    };
  }, [canAdopt, loadOccupancy]);
  if (!canAdopt || !occupancy) return null;
  const n = occupancy.domainFiles + occupancy.otherFiles;
  // Lower bounds (the host stopped counting): show the count with a plus.
  const shownCount = occupancy.truncated ? `${n}+` : n;
  const merge = () => {
    onMerge()
      .then((outcome) => {
        // The folder changed while the host confirm was open: show the new count and let the user retry.
        if (outcome === "changed") return reload();
      })
      .catch((error) => console.warn("[docs-sync] requestMerge failed", error instanceof Error ? error.message : String(error)));
  };
  const separate = () => {
    onDecline?.().catch((error) => console.warn("[docs-sync] declineAdopt failed", error instanceof Error ? error.message : String(error)));
  };
  if (left) {
    return (
      <div className="comp-docs-folder-taken comp-docs-folder-taken--left flex items-center gap-2 border-b border-border px-3 py-2 shrink-0" role="status">
        <span className="comp-docs-folder-taken__after-leave opacity-90 flex-1 min-w-0">{S.folderTaken.afterLeave}</span>
        <Button className="comp-docs-folder-taken__merge-button shrink-0" size="sm" disabled={busy} onClick={merge}>
          {S.folderTaken.merge}
        </Button>
      </div>
    );
  }
  return (
    <div className="comp-docs-folder-taken absolute inset-0 z-30 flex items-center justify-center bg-background/95 px-6">
      <div className="comp-docs-folder-taken__card flex max-w-md flex-col gap-3">
        <div className="comp-docs-folder-taken__title font-semibold">{S.folderTaken.title}</div>
        <div className="comp-docs-folder-taken__body opacity-90">
          {fill(n === 1 && !occupancy.truncated ? S.folderTaken.bodyOne : S.folderTaken.bodyMany, { name: folderName, n: shownCount })}
        </div>
        <div className="comp-docs-folder-taken__details">
          <button
            className="comp-docs-folder-taken__details-toggle flex items-center gap-1 opacity-70 hover:opacity-100"
            onClick={() => setDetails((v) => !v)}
            aria-expanded={details}
          >
            {details ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
            {S.folderTaken.details}
          </button>
          {details && <div className="comp-docs-folder-taken__details-text pl-4 opacity-70">{S.folderTaken.detailsText}</div>}
        </div>
        <div className="comp-docs-folder-taken__actions flex items-center gap-2">
          <Button className="comp-docs-folder-taken__merge-button" size="lg" disabled={busy} onClick={merge}>
            {S.folderTaken.merge}
          </Button>
          {onDecline && (
            <Button className="comp-docs-folder-taken__separate-button" variant="ghost" size="lg" disabled={busy} onClick={separate}>
              {S.folderTaken.separate}
            </Button>
          )}
          <Button
            className="comp-docs-folder-taken__leave-button"
            variant="ghost"
            size="lg"
            disabled={busy}
            onClick={() => {
              leftUnsynced.add(resourceKey);
              setLeft(true);
            }}
          >
            {S.folderTaken.leave}
          </Button>
        </div>
        {onDecline && <div className="comp-docs-folder-taken__separate-help opacity-70">{S.folderTaken.separateHelp}</div>}
      </div>
    </div>
  );
}

/** This device stopped syncing because the folder moved: one line, details behind an expander. */
export function DocsFolderStopped({ stopped }: { stopped: "outside" | "moved" }) {
  const [details, setDetails] = useState(false);
  const copy = stopped === "moved" ? S.folderMoved : S.folderOutsideProject;
  return (
    <div className="comp-docs-folder-stopped border-b border-border px-3 py-2 shrink-0" role="status">
      <div className="comp-docs-folder-stopped__body opacity-90">{copy.body}</div>
      <button
        className="comp-docs-folder-stopped__details-toggle flex items-center gap-1 opacity-70 hover:opacity-100"
        onClick={() => setDetails((v) => !v)}
        aria-expanded={details}
      >
        {details ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
        {S.status.details}
      </button>
      {details && <div className="comp-docs-folder-stopped__details-text pl-4 opacity-70">{copy.detailsText}</div>}
    </div>
  );
}
