export interface DocsDeleteSync {
  markLocalSave: () => void;
}

export interface DocsDeleteNotifier {
  notifyResourceContentChanged: (args: { resourceId: string }) => Promise<void>;
}

export interface DeleteDocsEntryArgs {
  deleteEntry: (path: string, basePath: string) => Promise<void>;
  path: string;
  basePath: string;
  resourceId?: string;
  onDeleted?: () => void;
  sync: DocsDeleteSync;
  adapter: DocsDeleteNotifier;
}

/** Delete a file/folder and announce the committed content mutation. */
export async function deleteDocsEntryAndNotify({
  deleteEntry,
  path,
  basePath,
  resourceId,
  onDeleted,
  sync,
  adapter,
}: DeleteDocsEntryArgs): Promise<void> {
  await deleteEntry(path, basePath);
  onDeleted?.();
  if (!resourceId) return;

  sync.markLocalSave();
  // The filesystem delete has already succeeded. A notification failure must
  // not turn a successful delete into a UI failure or trigger a retry.
  await adapter.notifyResourceContentChanged({ resourceId }).catch(() => {});
}
