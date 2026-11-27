// Docs applet shell. Renders the full DocsPage port.

import { useMemo } from "react";

import type { AppletCtx } from "@rightplace/applet-sdk/v2";

import DocsPage from "./pages/DocsPage.js";
import { useDocsAppletState } from "@shared/docs-editor/lib/use-docs-applet-state";
import { parseDocsTabPath, resolveTabFile } from "@shared/docs-editor/lib/docs-tab-path";

interface Props {
  ctx: AppletCtx;
}

export default function App({ ctx }: Props) {
  const resourceKey = ctx.resourceId ?? "_";
  // A tab opened for one file ("Open in New Tab") carries it in its path query (ctx.tabPath): that tab has
  // its own state and the file is its truth. The primary tab (no query) behaves exactly as before.
  const tabTarget = useMemo(() => parseDocsTabPath((ctx as { tabPath?: string }).tabPath), [ctx]);
  const tabFile = tabTarget && ctx.resourceFolderPath ? resolveTabFile(ctx.resourceFolderPath, tabTarget.file) : null;
  const state = useDocsAppletState(
    ctx,
    `docs:${resourceKey}`,
    ctx.resourceId ? { resourceId: ctx.resourceId, projectId: ctx.projectId } : undefined,
    tabTarget && tabFile ? { openFilePath: tabFile } : undefined,
  );
  return (
    <state.Provider>
      <DocsPage ctx={ctx} state={state} />
    </state.Provider>
  );
}
