// The folder's sync switch: a header button that opens a small panel with the switch, the status
// line and a collapsed Details section. Copy: lib/sync-status-strings.ts.

import { useEffect, useRef, useState, type CSSProperties } from "react";
import { Check, ChevronDown, ChevronRight, Cloud, CloudOff, PauseCircle } from "lucide-react";
import { Button, ConfirmDialog, DropdownMenu, DropdownMenuContent, DropdownMenuTrigger, Switch } from "@rightplace/ui";
import { FOLDER_TAKEN, HISTORY_UNREADABLE, SHARED_APPLET_UNREAD, SHARED_FILE_BUSY, statusView, type FileStatesView, type RepairOutcome, type StatusKind, type SyncStatus } from "../lib/docs-sync.js";
import type { DocsSync } from "../lib/use-docs-sync.js";
import { SYNC_STRINGS, fill } from "../lib/sync-status-strings.js";
import { useForeign, useReadOnly } from "../lib/read-only.js";

const S = SYNC_STRINGS;

/** `readOnly`: whether the Docs may only be read, for what being offline means there. */
export function statusText(kind: StatusKind, readOnly = false): string {
  switch (kind) {
    case "synced":
      return S.status.synced;
    case "syncing":
      return S.status.syncing;
    case "offline":
      return readOnly ? S.offline.read : S.offline.write;
    case "paused":
      return S.status.paused;
    case "turnedOffElsewhere":
      return S.turnedOffElsewhere.status;
    default:
      return S.status.off;
  }
}

/** Why sync is paused, where no screen of its own says it. */
export function pausedText({ code }: Pick<SyncStatus, "code">): string {
  switch (code) {
    case SHARED_FILE_BUSY:
      return S.status.fileBusy;
    // The one of this person's own Docs has a screen.
    case FOLDER_TAKEN:
      return S.status.folderUsed;
    case SHARED_APPLET_UNREAD:
      return S.status.appletUnread;
    default:
      return S.status.blockedCommon;
  }
}

/** The short state text shown beside the icon (copy: lib/sync-status-strings.ts). */
export function headerText(kind: StatusKind): string {
  return S.header[kind];
}

/**
 * The design-system sync indicator (Core docs/design/frontend/ui-guidelines.md, "Sync Status Indicator"):
 * quiet when synced, off or offline, a text-coloured dot fading dark-light-dark while syncing, an amber dot when the folder needs a look.
 */
export type SyncDot = "none" | "syncing" | "attention";

export function syncDot(kind: StatusKind): SyncDot {
  if (kind === "syncing") return "syncing";
  if (kind === "paused" || kind === "turnedOffElsewhere") return "attention";
  return "none";
}

/** The header shows a word only when the folder needs a look; every other state is the icon alone. */
export function headerShowsText(kind: StatusKind): boolean {
  return syncDot(kind) === "attention";
}

const BREATH: Keyframe[] = [{ opacity: 1 }, { opacity: 0.25 }, { opacity: 1 }];
const BREATH_MS = 1600;

/**
 * The design-system dot, drawn locally so the Applet keeps loading on an older Core UI. Size and round shape are
 * set on the element itself (a 6px circle whatever the stylesheet). Syncing: the text colour (`currentColor`),
 * fading dark-light-dark on the shared document timeline; attention: amber and still. `corner` places it on the
 * bottom-right of an icon whose parent is `relative`.
 */
export function DocsSyncDot({ dot, corner = false, className = "" }: { dot: SyncDot; corner?: boolean; className?: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const element = ref.current;
    if (dot !== "syncing" || !element || typeof element.animate !== "function") return;
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    const animation = element.animate(BREATH, { duration: BREATH_MS, iterations: Infinity, easing: "ease-in-out" });
    animation.startTime = 0;
    return () => animation.cancel();
  }, [dot]);
  if (dot === "none") return null;
  const style: CSSProperties = {
    width: 6,
    height: 6,
    borderRadius: "50%",
    background: dot === "syncing" ? "currentColor" : "#f59e0b",
    ...(corner ? { position: "absolute", right: -1, bottom: -1 } : { display: "inline-block", flexShrink: 0 }),
  };
  return <span ref={ref} className={`comp-docs-sync-dot comp-docs-sync-dot--${dot} ${className} pointer-events-none`} style={style} aria-hidden="true" />;
}

/** A byte count as the progress line shows it ("12 MB"). */
export function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(0, Math.round(bytes / 1024))} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${Math.round(bytes / (1024 * 1024))} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}

/** The first-sync line while `starting` (docs/0sync/87 A3), or null. */
export function firstSyncText(status: { state: string; firstSync?: { doneBytes: number; totalBytes: number } }): string | null {
  if (status.state !== "starting" || !status.firstSync) return null;
  const { doneBytes, totalBytes } = status.firstSync;
  if (totalBytes <= 0) return S.firstSync.starting;
  return fill(S.firstSync.progress, { done: formatBytes(doneBytes), total: formatBytes(totalBytes) });
}

/** The message after "Repair sync from this device"; none after a cancel. */
export function repairText(outcome: RepairOutcome): string | null {
  return outcome === "cancelled" ? null : S.repair[outcome];
}

function StatusIcon({ kind, size = 14 }: { kind: StatusKind; size?: number }) {
  if (kind === "synced") return <Check size={size} className="comp-docs-sync__icon comp-docs-sync__icon--synced" />;
  if (kind === "syncing") {
    // The design-system syncing mark: a slowly pulsing dot, never a spinner.
    return (
      <span className="comp-docs-sync__icon comp-docs-sync__icon--syncing flex shrink-0 items-center justify-center" style={{ width: size, height: size }}>
        <DocsSyncDot dot="syncing" />
      </span>
    );
  }
  if (kind === "paused") return <PauseCircle size={size} className="comp-docs-sync__icon comp-docs-sync__icon--paused" />;
  return <CloudOff size={size} className="comp-docs-sync__icon comp-docs-sync__icon--off" />;
}

export default function DocsSyncControl({ sync, files }: { sync: DocsSync; files: FileStatesView }) {
  const view = statusView(sync.status, files);
  // Turning sync on or off and repairing it are its owner's; everybody else sees how it stands.
  const foreign = useForeign();
  const label = statusText(view.kind, useReadOnly());
  const [open, setOpen] = useState(false);
  const [details, setDetails] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [justTurnedOff, setJustTurnedOff] = useState(false);
  const [repairResult, setRepairResult] = useState<string | null>(null);
  const firstSync = firstSyncText(sync.status);
  const canRepairHere = !foreign && sync.canRepair && sync.status.state === "syncing" && sync.status.code !== HISTORY_UNREADABLE;
  const onRepair = async () => {
    setRepairResult(null);
    setRepairResult(repairText(await sync.repair()));
  };
  const onSwitch = (next: boolean) => {
    if (sync.busy) return;
    if (!next) {
      setJustTurnedOff(true);
      void sync.disable();
      return;
    }
    setJustTurnedOff(false);
    if (view.firstEnable) setConfirming(true);
    else void sync.enable();
  };

  const last = sync.status.lastSyncedAtMs ? new Date(sync.status.lastSyncedAtMs).toLocaleString() : null;

  return (
    <div className="comp-docs-sync">
      {/* The panel is portaled with collision handling: the header lives in a narrow, scroll-clipping column. */}
      <DropdownMenu open={open} onOpenChange={setOpen} modal={false}>
      <DropdownMenuTrigger asChild>
      <button
        type="button"
        className={`comp-docs-nav__action comp-docs-nav__action--sync comp-docs-sync__trigger comp-docs-sync__trigger--${view.kind} text-foreground inline-flex h-6 items-center gap-1.5 rounded px-1.5 whitespace-nowrap bg-transparent opacity-70 hover:opacity-100 hover:bg-foreground/[0.06]`}
        title={label}
        aria-label={label}
        data-rp-type="docs.sync-trigger"
        data-rp-id="docs-sync-trigger"
        data-rp-label="Folder sync"
      >
        <span className="comp-docs-sync__trigger-icon relative inline-flex">
          {view.on && view.kind !== "offline" ? <Cloud size={14} /> : <CloudOff size={14} />}
          <DocsSyncDot dot={syncDot(view.kind)} corner />
        </span>
        {headerShowsText(view.kind) && <span className="comp-docs-sync__trigger-text">{headerText(view.kind)}</span>}
      </button>
      </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          collisionPadding={8}
          className="comp-docs-sync__panel w-64 p-3 shadow-lg flex flex-col gap-2"
        >
          {!foreign && (
            <div className="comp-docs-sync__row flex items-start gap-2">
              <div className="comp-docs-sync__labels min-w-0 flex-1">
                <div className="comp-docs-sync__label font-medium">{S.switch.label}</div>
                <div className="comp-docs-sync__description opacity-70">{S.switch.description}</div>
              </div>
              <Switch
                className="comp-docs-sync__switch"
                checked={view.on}
                disabled={sync.busy}
                onCheckedChange={onSwitch}
                aria-label={S.switch.label}
              />
            </div>
          )}
          <div className={`comp-docs-sync__status comp-docs-sync__status--${view.kind} flex items-center gap-1.5`}>
            <StatusIcon kind={view.kind} />
            <span className="comp-docs-sync__status-text">{headerText(view.kind)}</span>
          </div>
          {view.kind === "paused" && view.screen === null && (
            <div className="comp-docs-sync__paused-body opacity-70">{pausedText(sync.status)}</div>
          )}
          {view.screen === "updateRequired" && (
            <div className="comp-docs-sync__update-required opacity-70">{S.updateRequired}</div>
          )}
          {view.screen === "historyUnreadable" && (
            <div className="comp-docs-sync__history flex flex-col gap-1">
              <div className="comp-docs-sync__history-status font-medium">{S.historyUnreadable.status}</div>
              {/* The body asks for the repair, which only the owner has. */}
              {!foreign && <div className="comp-docs-sync__history-body opacity-70">{S.historyUnreadable.body}</div>}
            </div>
          )}
          {firstSync && <div className="comp-docs-sync__first-sync opacity-70">{firstSync}</div>}
          {view.kind === "turnedOffElsewhere" && !foreign && (
            <div className="comp-docs-sync__elsewhere flex flex-col gap-1.5">
              <div className="comp-docs-sync__elsewhere-body opacity-70">{S.turnedOffElsewhere.body}</div>
              <Button className="comp-docs-sync__turn-on-again self-start" size="sm" disabled={sync.busy} onClick={() => void sync.enable()}>
                {S.turnedOffElsewhere.turnOnAgain}
              </Button>
            </div>
          )}
          {view.on && !foreign && <div className="comp-docs-sync__turn-off-note opacity-70">{S.popover.turnOffNote}</div>}
          {justTurnedOff && !view.on && view.kind === "off" && (
            <div className="comp-docs-sync__off-hint opacity-70">{S.turnedOff.hint}</div>
          )}
          {canRepairHere && (
            <div className="comp-docs-sync__troubleshooting flex flex-col gap-1">
              <div className="comp-docs-sync__troubleshooting-label opacity-70">{S.repair.group}</div>
              <Button
                className="comp-docs-sync__repair self-start"
                size="sm"
                variant="outline"
                disabled={sync.busy}
                onClick={() => void onRepair()}
              >
                {S.repair.entry}
              </Button>
            </div>
          )}
          {repairResult && <div className="comp-docs-sync__repair-result opacity-70">{repairResult}</div>}
          {(last || sync.status.code) && (
            <div className="comp-docs-sync__details">
              <button
                className="comp-docs-sync__details-toggle flex items-center gap-1 opacity-70 hover:opacity-100"
                onClick={() => setDetails((v) => !v)}
                aria-expanded={details}
              >
                {details ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                {S.status.details}
              </button>
              {details && (
                <div className="comp-docs-sync__details-body opacity-70 pl-4 break-all">
                  {last && <div className="comp-docs-sync__details-last">{fill(S.popover.lastSynced, { time: last })}</div>}
                  {sync.status.code && <div className="comp-docs-sync__details-code">{sync.status.code}</div>}
                </div>
              )}
            </div>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      <ConfirmDialog
        open={confirming && !foreign}
        title={S.firstEnable.title}
        description={S.firstEnable.body}
        confirmLabel={S.firstEnable.confirm}
        cancelLabel={S.firstEnable.cancel}
        onConfirm={() => {
          setConfirming(false);
          void sync.enable();
        }}
        onCancel={() => setConfirming(false)}
      />
    </div>
  );
}
