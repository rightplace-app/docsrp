/** Recognize missing Docs entries without classifying permission or transport failures as deletion. */
export function isDocsFileUnavailable(error: unknown): boolean {
  const envelope = error as { code?: unknown; message?: unknown; error?: unknown } | null;
  if (envelope?.error && envelope.error !== error) return isDocsFileUnavailable(envelope.error);
  if (envelope?.code === "resource_file_unavailable") return true;
  const message = typeof envelope?.message === "string" ? envelope.message : String(error);
  return /(?:^|\s)resource_file_unavailable\b|resource root entry is unavailable|no such file or directory/i.test(message);
}

/** The largest text Docs reads or writes in one call (`maxResultBytes` / `maxParamsBytes`). */
export const DOCS_TEXT_LIMIT_BYTES = 16 * 1024 * 1024;

/** A read or write refused because the text is larger than the method's size limit. */
export function isDocsSizeLimit(error: unknown): boolean {
  const envelope = error as { code?: unknown; message?: unknown; error?: unknown } | null;
  if (envelope?.error && envelope.error !== error) return isDocsSizeLimit(envelope.error);
  const message = typeof envelope?.message === "string" ? envelope.message : String(error);
  // "result exceeds the size limit" (method result) or "operation reply exceeds the runner frame
  // size limit" (the read inside the method).
  return /exceeds the (?:[a-z ]+ )?size limit|size limit exceeded|payload too large/i.test(message);
}
