// User-facing copy for Docs folder sync, verbatim and only here.
// Sources:
// - plan 65 (docs/0sync/65-rightplace-storage-and-core-sync-implementation-plan.md), K5 mass-delete table:
//   massDelete.* and rootUnavailable.*;
// - plan 65 ~2542-2590 (a76e041a0) for the switch, status, first-enable confirm, tree marks and
//   turned off elsewhere, with 황이사's 2026-11-25 update for CSV (switch.description,
//   firstEnable.body) and the common blocked line (status.blockedCommon).
// Variables: {removed}, {total}, {n}.

const SYNC_FILE_TYPES = "Markdown, HTML, CSS, JavaScript, PDF, Word, spreadsheet, DBML, Canvas, and image files";

export const SYNC_STRINGS = {
  switch: {
    label: "Sync this folder",
    description: `Sync ${SYNC_FILE_TYPES} across your devices.`,
  },
  status: {
    synced: "Synced",
    syncing: "Syncing…",
    off: "Sync is off",
    paused: "Sync paused",
    details: "Details",
    /** Every blocked code other than mass delete and root unavailable (the code is under Details). */
    blockedCommon: "Sync is paused. Open Details to see why.",
    /** `resource_shared_file_busy`, the sentence of Core UI. */
    fileBusy: "Close the files of this folder in other programs. Then sync goes on.",
    /** `resource_sync_folder_taken` of somebody else's Docs, the sentence of Core UI. */
    folderUsed: "Another Applet or program is using this folder. Sync goes on once nothing else does.",
    /** `resource_shared_applet_unread`, the sentence of Core UI. */
    appletUnread: "RightPlace can't read another Applet in this project, which may use this folder. Sync goes on once it can.",
  },
  /** The short state text beside the cloud icon in the header (always visible). */
  header: {
    synced: "Synced",
    syncing: "Syncing…",
    off: "Sync off",
    paused: "Paused",
    turnedOffElsewhere: "Sync off",
    offline: "Offline",
  },
  /** Somebody else's Docs without a connection: the sentences Core UI says above the page, for a Viewer
   *  and for who may edit. Beside that line Docs shows only `header.offline`. */
  offline: {
    read: "Offline. You can still read it.",
    write: "Offline. You can still read it. Your changes are sent when you are online.",
  },
  popover: {
    /** Details line; {time} is the locale date and time. */
    lastSynced: "Last synced: {time}",
    /** Shown in the popover while sync is on. */
    turnOffNote: "If you turn it off, copies on other devices stay as they are.",
  },
  firstEnable: {
    title: "Turn on sync?",
    body: `${SYNC_FILE_TYPES} in this folder will appear on your other devices.`,
    confirm: "Turn on sync",
    cancel: "Cancel",
  },
  turnedOff: {
    hint: "Your files stay as they are.",
  },
  turnedOffElsewhere: {
    status: "Turned off on another device",
    body: "Sync was turned off from another device while you were turning it on.",
    turnOnAgain: "Turn on again",
  },
  tree: {
    deviceOnly: "This device only",
    deviceOnlyTooltip: "This file type isn't synced yet.",
    conflictCopy: "Conflict copy",
  },
  /** Docs/0sync/87 A3: a device's first sync of the folder; {done} and {total} are sizes such as "12 MB". */
  firstSync: {
    progress: "Downloading {done} of {total}",
    starting: "Downloading this folder for the first time",
  },
  /** Docs/0sync/105 7.3b, the sentence Core UI's Applets list uses (approved 2026-12-04). */
  updateRequired: "Update RightPlace to keep syncing.",
  /** Docs/0sync/92 section 11, approved by the owner 2026-12-04. */
  historyUnreadable: {
    status: "Sync is paused on this device",
    body:
      'Part of this folder\'s sync history can\'t be read. Your files on this device are safe. To continue, open RightPlace on another device where this folder is up to date, and choose "Repair sync from this device".',
  },
  repair: {
    group: "Troubleshooting",
    entry: "Repair sync from this device",
    repaired: "Sync repaired. Other devices continue the next time they connect.",
    not_up_to_date: "This device isn't up to date with this folder, so it can't repair sync. Use a device where the folder is fully synced.",
    read_only: "This device can only read this folder, so it can't repair sync.",
    unavailable: "Sync isn't running for this folder on this device.",
    pending: "The repair will run when this device is back online.",
  },
  massDelete: {
    title: "Files were removed from this folder",
    body: "{removed} of {total} files are missing here. Nothing has been removed on your other devices yet.",
    details: "Details",
    detailsMore: "and {n} more",
    restore: "Restore files",
    restoreHelp: "Bring them back from your other devices.",
    deleteEverywhere: "Delete everywhere",
    confirm: {
      title: "Delete on all devices?",
      body: "These {removed} files will be removed on every device.",
      delete: "Delete everywhere",
      cancel: "Cancel",
    },
  },
  /** The same hold on a Docs that several people have: the files are not only on the devices of one person. */
  massDeleteShared: {
    body: "{removed} of {total} files are missing here. Nothing has been removed for anybody else.",
    restoreHelp: "Bring them back into this folder.",
    deleteEverywhere: "Delete for everybody",
    confirm: {
      title: "Delete for everybody?",
      body: "These {removed} files will be removed for everybody who has this Docs.",
      delete: "Delete for everybody",
    },
  },
  /** Files that lie beside somebody else's Docs, in the words of Core UI's Syncing settings. */
  aside: {
    one: "1 file only on this computer",
    many: "{n} files only on this computer",
    open: "Open folder",
    failed: "Could not open the folder",
  },
  rootUnavailable: {
    title: "Folder not available",
    body: "Connect the drive that holds this folder. Restore is available once it's connected.",
  },
  /**
   * DRAFT for owner review (2026-11-25), folder placement for a Docs folder that joins from another device
   * (docs/debug/active/sync-v4-dev-latency/implementation-plan.md § P, "Docs UI contract"). Code names:
   * resource_sync_folder_taken (banner), resource_sync_folder_outside_project, resource_sync_folder_moved.
   * Variables: {name} the Resource name (never a path), {n} the count of files already in the folder.
   * Header text for all three states is `header.paused`.
   */
  folderTaken: {
    title: "Docs from your other device are waiting",
    /** {n} is 1 */
    bodyOne: 'A folder named "{name}" in this project already has 1 file. Merge to sync it with your other device.',
    /** {n} is 2 or more */
    bodyMany: 'A folder named "{name}" in this project already has {n} files. Merge to sync it with your other device.',
    details: "Details",
    detailsText: "If a file differs, both copies are kept. Nothing is deleted.",
    merge: "Merge into it",
    leave: "Leave unsynced for now",
    /** DRAFT, needs owner/황이사 approval: the third action, Core moves the Resource to a new folder. */
    separate: "Use a separate folder",
    separateHelp: "Sync into a new folder instead. The existing folder is not touched.",
    afterLeave: "Not syncing on this device. You can merge any time.",
  },
  /** The folder is outside the project (owner-fixed copy). */
  folderOutsideProject: {
    body: "Move this folder into the project to sync it.",
    detailsText: "Sync stopped on this device only. Your files and your other devices are not changed.",
  },
  /** The folder is inside the project but off its default place (approved by 황이사 2026-11-25). */
  folderMoved: {
    body: "Move this folder back to its original place to sync it.",
    detailsText: "Sync stopped on this device only. Your files and your other devices are not changed.",
  },
} as const;

/** Replaces `{name}` placeholders; unknown names stay as written. */
export function fill(text: string, values: Record<string, string | number>): string {
  return text.replace(/\{(\w+)\}/g, (match, key: string) => (key in values ? String(values[key]) : match));
}

/** The line of the file list about files that only this computer has. */
export function asideText(files: number): string {
  return files === 1 ? SYNC_STRINGS.aside.one : fill(SYNC_STRINGS.aside.many, { n: files });
}
