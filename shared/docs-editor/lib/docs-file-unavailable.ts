/** Recognize missing Docs entries without classifying permission or transport failures as deletion. */
export function isDocsFileUnavailable(error: unknown): boolean {
  const envelope = error as { code?: unknown; message?: unknown; error?: unknown } | null;
  if (envelope?.error && envelope.error !== error) return isDocsFileUnavailable(envelope.error);
  if (envelope?.code === "resource_file_unavailable") return true;
  const message = typeof envelope?.message === "string" ? envelope.message : String(error);
  return /(?:^|\s)resource_file_unavailable\b|resource root entry is unavailable|no such file or directory/i.test(message);
}
