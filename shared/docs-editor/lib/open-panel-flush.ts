// Registered by the HTML and DBML panels so leaving the open document can save their pending
// text and wait for it, or drop it after the user chose Discard (design
// portable-names-and-outside-renames.md 6.7).
export interface OpenPanelFlush {
  /** Saves the pending text now; false when the save was refused (the document stays). */
  flushNow(): Promise<boolean>;
  /** Drops the pending text: the panel must not write it on unmount. */
  discard(): void;
}
