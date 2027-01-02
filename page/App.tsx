// Docs applet shell. Renders the full DocsPage port.

import { useEffect, useMemo, useState } from "react";

import type { AppletCtx } from "@rightplace/applet-sdk/v2";

import DocsPage from "./pages/DocsPage.js";
import { useDocsAppletState } from "./docs-editor/lib/use-docs-applet-state";
import { keepToolFile } from "./tool/keep-file.js";
import { toolFileOf } from "./tool/tool-file.js";
import { isForeign, isReadOnly } from "./docs-editor/lib/read-only.js";
import { parseDocsSeedTabId, parseDocsTabPath, resolveTabFile } from "./docs-editor/lib/docs-tab-path";

interface Props {
  ctx: AppletCtx;
}

function DocsAppInner({ ctx, tabFile, keep }: { ctx: AppletCtx; tabFile: string | null; keep: boolean }) {
  const resourceKey = ctx.resourceId ?? "_";
  const state = useDocsAppletState(
    ctx,
    `docs:${resourceKey}`,
    ctx.resourceId ? { resourceId: ctx.resourceId, projectId: ctx.projectId } : undefined,
    tabFile ? { openFilePath: tabFile, keep } : undefined,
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
  // The Resource's own tab: the Docs tool's tab may just have become it ("Save as resource").
  // Asked once: a role that changes later is no new tab.
  const [own] = useState(() => !tabTarget && !seedTabId && !!ctx.resourceId && !!ctx.resourceFolderPath && !isReadOnly() && !isForeign());
  const [seedState, setSeedState] = useState<{ ready: boolean; file: string | null; kept?: string }>(() => ({
    ready: !seedTabId && !own,
    file: null,
  }));

  useEffect(() => {
    if (!seedTabId && !own) {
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
      .then(async (seed) => {
        const given = own ? toolFileOf(seed) : null;
        if (given) {
          // Read once: also when this page is drawn again meanwhile.
          const kept = await keepToolFile(given, ctx.resourceFolderPath!);
          if (live) setSeedState({ ready: true, file: null, kept });
          return;
        }
        if (!live) return;
        const rel = seed && typeof seed === "object" && typeof (seed as { file?: unknown }).file === "string"
          ? (seed as { file: string }).file
          : null;
        setSeedState({ ready: true, file: rel });
      })
      .catch((error) => {
        if (own) console.error("[docs] the tool's file was not kept:", error);
        if (live) setSeedState({ ready: true, file: null });
      });
    return () => { live = false; };
  }, [ctx, seedTabId, own]);

  if (!seedState.ready) return null;

  const relativeFile = tabTarget?.file ?? seedState.file;
  const tabFile = relativeFile && ctx.resourceFolderPath ? resolveTabFile(ctx.resourceFolderPath, relativeFile) : null;
  return <DocsAppInner ctx={ctx} tabFile={seedState.kept ?? tabFile} keep={seedState.kept !== undefined} />;
}
