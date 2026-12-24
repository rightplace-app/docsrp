// What an external change to the open note (another tab, the sync Mirror, an agent) may do to the
// editor. Browser mode protects unsaved edits unconditionally (its own save pipeline); desktop does
// the same, but first checks the file against the text this panel last read or wrote, so the
// echo of the panel's own save is not reported as an outside change.

export interface ExternalChangeState {
  browserMode: boolean;
  /** The note has unsaved edits, a pending autosave, or a file operation is running. */
  busy: boolean;
}

/** "reload": nothing unsaved, load the file. "protect": keep the edits and say so. "check": desktop, compare the disk text first. */
export function externalChangeAction(state: ExternalChangeState): "reload" | "protect" | "check" {
  if (!state.busy) return "reload";
  return state.browserMode ? "protect" : "check";
}

/** `saved` is the text this panel last read from or wrote to the file (the save guard's `saved`). */
export function isOutsideChange(diskText: string, saved: string): boolean {
  return diskText !== saved;
}

/**
 * After a write method of this Applet completed on this Resource (`ctx.sdk.dataChanges`: an
 * agent through `rprp`, another window, or this panel's own save), what the open note does once
 * its disk text is read. The signal names no file and does not tell this panel's own save apart,
 * so the disk text decides: unchanged is the echo of our own save, "none".
 */
export function dataChangeAction(state: { diskText: string; saved: string; busy: boolean }): "none" | "reload" | "protect" {
  if (!isOutsideChange(state.diskText, state.saved)) return "none";
  return state.busy ? "protect" : "reload";
}

/** Whether a change event is about `filePath`. An event that names no paths may be about any file. */
export function concernsFile(paths: readonly string[] | null | undefined, filePath: string, folderPath: string): boolean {
  if (!paths?.length) return true;
  const plain = (path: string) => path.replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+$/, "").normalize("NFC");
  const file = plain(filePath);
  const root = `${plain(folderPath)}/`;
  const relative = file.startsWith(root) ? file.slice(root.length) : file;
  return paths.map(plain).some((path) => path === file || path === relative || relative.startsWith(`${path}/`) || file.endsWith(`/${path}`));
}
