// User-facing copy for Docs CSV sheets (황이사, 2026-11-25), verbatim and
// only here. Design: docs/superpowers/specs/2026-11-25-docs-large-csv-mode-design.md
// section 5 (recovery).

export const SHEET_STRINGS = {
  /** A journal from an earlier session (RightPlace closed before the save). */
  recovered: {
    title: "Recovered unsaved changes",
    body: "RightPlace closed before these edits were saved. Restore them?",
    restore: "Restore",
    discard: "Discard",
  },
  /** The file changed outside while edits were unsaved (save stopped). */
  conflict: {
    title: "This file changed outside RightPlace",
    body: "Your unsaved edits are kept. Reload the file to see the latest version, then restore your edits.",
    reloadAndRestore: "Reload and restore",
    structureBody: "RightPlace will keep the pending row or column change aside. Continue with the current file and repeat the change if it still applies.",
    keepEditing: "Keep editing",
  },
  /** Edits left unsaved when this account's role became Viewer: only this
   *  device shows them. */
  viewOnly: {
    body: "Your last edits here were not saved, and only you see them.",
    discard: "Discard my edits",
  },
  /** Formatting is off for this sheet (no layout file yet). */
  formatting: {
    turnOn: "Turn on formatting",
    hint: "Adds a small file next to this sheet to remember styles.",
  },
  /** A conflict copy of the layout (sync kept both versions). */
  layoutConflict: {
    body: "Another version of this sheet's formatting was kept.",
    useThat: "Use that version",
    keepCurrent: "Keep current",
    details: "Details",
  },
  /** A journal that could not be read (kept aside, never applied). */
  corrupt: {
    title: "Some unsaved edits couldn't be recovered",
    body: "We kept a copy of them aside so nothing is lost.",
    ok: "OK",
  },
} as const;
