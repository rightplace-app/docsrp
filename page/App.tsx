// Docs applet shell. Renders the full DocsPage port.

import { useEffect, useMemo, useState } from "react";

import type { AppletCtx } from "@rightplace/applet-sdk/v2";

import DocsPage from "./pages/DocsPage.js";
import { useDocsAppletState } from "./docs-editor/lib/use-docs-applet-state";
import { parseDocsSeedTabId, parseDocsTabPath, resolveTabFile } from "./docs-editor/lib/docs-tab-path";

interface Props {
  ctx: AppletCtx;
}

function DocsAppInner({ ctx, tabFile }: { ctx: AppletCtx; tabFile: string | null }) {
  const resourceKey = ctx.resourceId ?? "_";
  const state = useDocsAppletState(
    ctx,
    `docs:${resourceKey}`,
    ctx.resourceId ? { resourceId: ctx.resourceId, projectId: ctx.projectId } : undefined,
    tabFile ? { openFilePath: tabFile } : undefined,
  );
  return (
    <state.Provider>
      <DocsPage ctx={ctx} state={state} />
    </state.Provider>
  );
}

export default function App({ ctx }: Props) {
  const rawTabPath = (ctx as { tabPath?: string }).tabPath;
  // A tab opened for one file ("Open in New Tab") carries it in its path query (ctx.tabPath): that tab has
  // its own state and the file is its truth. The primary tab (no query) behaves exactly as before.
  const tabTarget = useMemo(() => parseDocsTabPath(rawTabPath), [rawTabPath]);
  const seedTabId = useMemo(() => parseDocsSeedTabId(rawTabPath), [rawTabPath]);
  const [seedState, setSeedState] = useState<{ ready: boolean; file: string | null }>(() => ({
    ready: !seedTabId,
    file: null,
  }));

  useEffect(() => {
    if (!seedTabId) {
      setSeedState({ ready: true, file: null });
      return;
    }
    let live = true;
    const takeSeed = (ctx.sdk as { workspaces?: { takeSeed?: () => Promise<unknown> } }).workspaces?.takeSeed;
    if (typeof takeSeed !== "function") {
      setSeedState({ ready: true, file: null });
      return;
    }
    takeSeed()
      .then((seed) => {
        if (!live) return;
        const rel = seed && typeof seed === "object" && typeof (seed as { file?: unknown }).file === "string"
          ? (seed as { file: string }).file
          : null;
        setSeedState({ ready: true, file: rel });
      })
      .catch(() => {
        if (live) setSeedState({ ready: true, file: null });
      });
    return () => { live = false; };
  }, [ctx, seedTabId]);

  if (!seedState.ready) return null;

  const relativeFile = tabTarget?.file ?? seedState.file;
  const tabFile = relativeFile && ctx.resourceFolderPath ? resolveTabFile(ctx.resourceFolderPath, relativeFile) : null;
  return <DocsAppInner ctx={ctx} tabFile={tabFile} />;
}
