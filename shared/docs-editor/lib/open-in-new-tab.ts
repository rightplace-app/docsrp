// "Open in New Tab" for a Docs file: ONE adapter holds the host call (workspaces.openTab with the file in
// the tab's query, lib/docs-tab-path.ts). It is enabled only when the host advertises `ctx.sdk.workspaces.capabilities.tabQuery`, so the
// item stays hidden (never a silent no-op) on a host that cannot hand the file to the new tab.

import type { AppletCtx } from "@rightplace/applet-sdk/v2";
import { buildDocsTabPath, hostSupportsTabQuery, toRelativePath } from "./docs-tab-path.js";

export interface OpenInNewTabFile {
  /** The file's path as the navigator knows it (absolute, inside the Docs folder). */
  path: string;
  /** The file name (the new tab's title comes from the page). */
  name: string;
  /** The navigator state of the source tab (not carried: the new tab has its own). */
  sessionState: Record<string, unknown>;
}

export interface NewTabAdapter {
  open(file: OpenInNewTabFile): Promise<void>;
}

interface WorkspacesLike {
  getFocusedPaneId?: () => Promise<string | null>;
  openTab?: (args: { type: string; path?: string; resourceId?: string; paneId?: string }) => Promise<unknown>;
}

/** The adapter for this host, or null while the host does not advertise `capabilities.tabQuery` or lacks `openTab`. */
export function createNewTabAdapter(
  ctx: Pick<AppletCtx, "sdk"> | undefined,
  target: { resourceId: string; folderPath: string | null },
  newId: () => string = () => crypto.randomUUID(),
): NewTabAdapter | null {
  if (!ctx || !hostSupportsTabQuery(ctx) || !target.resourceId || !target.folderPath) return null;
  const workspaces = (ctx.sdk as unknown as { workspaces?: WorkspacesLike }).workspaces;
  if (typeof workspaces?.openTab !== "function") return null;
  const { resourceId, folderPath } = target;
  return {
    async open(file) {
      const relative = toRelativePath(folderPath, file.path);
      if (!relative) throw new Error("docs_new_tab_file_outside_folder");
      const paneId = (await workspaces.getFocusedPaneId?.().catch(() => null)) ?? undefined;
      await workspaces.openTab!({
        type: "resource",
        resourceId,
        path: buildDocsTabPath(resourceId, relative, newId()),
        ...(paneId ? { paneId } : {}),
      });
    },
  };
}

/** Opens the file in a new tab; false when the host cannot (the caller keeps the item hidden). */
export async function openFileInNewTab(adapter: NewTabAdapter | null, file: OpenInNewTabFile): Promise<boolean> {
  if (!adapter) return false;
  await adapter.open(file);
  return true;
}
