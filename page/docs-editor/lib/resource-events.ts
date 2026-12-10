export interface ResourceUpdatedPayload {
  resourceId?: string;
  changeType?: "meta" | "content" | "created" | "deleted";
}

/**
 * Docs tree refreshes are useful for live resource changes, but a deletion is
 * terminal and the folder may already be disappearing by the time it arrives.
 */
export function shouldRefreshDocsTree(
  payload: ResourceUpdatedPayload | null | undefined,
  resourceId: string | undefined,
): boolean {
  const eventResourceId = payload?.resourceId;
  if (payload?.changeType === "deleted" && eventResourceId === resourceId) {
    return false;
  }
  return !eventResourceId || !resourceId || eventResourceId === resourceId;
}
