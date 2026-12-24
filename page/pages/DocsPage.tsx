// Bundle entry page. Forwards `ctx.resourceFolderPath` to the editor.
// Host already resolved the absolute folder via project + configJson —
// bundle doesn't need to refetch resource/project to compute the path.

import { useState, useEffect, useCallback, useMemo, useRef } from "react";

import type { AppletCtx, AppletStateApi } from "@rightplace/applet-sdk/v2";
import { useRefreshAppletDataOnToolCompleted } from "@rightplace/applet-sdk/v2";
import { Button } from "@rightplace/ui";
import { Loader2 } from "lucide-react";

import { methodErrorText } from "../lib/method-error";
import { DocsErrorDetails } from "../components/DocsErrorDetails";
import DocsEditorPanel from "../docs-editor/DocsEditorPanel";
import { DOCS_APPLET_TEMPLATES, DOCS_PROMPT_SKILLS, DOCS_PROMPT_TOOLS } from "../prompt-templates";
import { createDocsDataSource } from "../docs-editor/adapter/index";
import { useResourceSync } from "../docs-editor/lib/use-resource-sync";
import { useSyncTabToFile } from "../lib/tab-file-sync";
import { displayName } from "../docs-editor/lib/docs-nav";
import { openUnlessHeld, heldReleaseDecision, isJoinPending, FOLDER_TAKEN } from "../docs-editor/lib/docs-sync";
import { useDocsSync } from "../docs-editor/lib/use-docs-sync";
import { DocsFolderTaken } from "../docs-editor/components/DocsSyncScreens";
import { pathBasename } from "../docs-editor/lib/path-utils";
import { isForeign, isReadOnly, isReadOnlyRefusal, useReadOnly } from "../docs-editor/lib/read-only";
import { useNonEditorCloseFlush } from "../docs-editor/lib/non-editor-close-flush";
import { createNewTabAdapter, openFileInNewTab } from "../docs-editor/lib/open-in-new-tab";

interface Props {
  ctx: AppletCtx;
  state: AppletStateApi;
}

type InitResourceMethod = (params: {
  resourceId: string;
  folderPath: string;
  welcome?: boolean;
}) => Promise<unknown>;

/** The merge dialog before the first open: shown instead of the editor while the join is held. */
function DocsHeldFolder({
  ctx,
  resourceId,
  folderPath,
  folderName,
  onReleased,
}: {
  ctx: AppletCtx;
  resourceId: string;
  folderPath: string;
  folderName: string;
  onReleased: () => void;
}) {
  const sync = useDocsSync(ctx.sdk, resourceId);
  const taken = sync?.status.code === FOLDER_TAKEN;
  const canAdopt = sync?.canAdopt ?? false;
  const heldFolderPath = useRef(folderPath);
  const declineStarted = useRef(false);
  // Core gives the relocated folder by updating `ctx.resourceFolderPath` in place, without a remount or a
  // re-render of the page, so it is read here and re-read while "Use a separate folder" waits for it.
  const currentFolderPath = ctx.resourceFolderPath ?? folderPath;
  const [, setPathTick] = useState(0);
  const decision = heldReleaseDecision({
    taken,
    canAdopt,
    declineStarted: declineStarted.current,
    heldFolderPath: heldFolderPath.current,
    currentFolderPath,
  });
  const waitingForPath = declineStarted.current && currentFolderPath === heldFolderPath.current;
  useEffect(() => {
    if (!waitingForPath) return;
    const timer = setInterval(() => setPathTick((t) => t + 1), 500);
    return () => clearInterval(timer);
  }, [waitingForPath]);
  // The hold ended (merged, or relocated and the new path is visible), or the host cannot ask: open as it
  // always opened. After "Use a separate folder" the old folder is never listed: wait for the new path.
  useEffect(() => {
    if (sync && decision === "release") onReleased();
  }, [sync, decision, onReleased]);
  const decline = sync?.canDecline
    ? async () => {
        declineStarted.current = true;
        try {
          const outcome = await sync.declineAdopt();
          if (outcome !== "relocated") declineStarted.current = false;
          return outcome;
        } catch (error) {
          declineStarted.current = false;
          throw error;
        }
      }
    : undefined;
  if (!sync || !taken || !canAdopt) {
    return (
      <div className="page-resource-docs page-resource-docs--initializing h-full bg-background flex items-center justify-center">
        <p className="page-resource-docs__initializing-label">Preparing Docs...</p>
      </div>
    );
  }
  return (
    <div className="page-resource-docs page-resource-docs--folder-taken relative h-full bg-background">
      <DocsFolderTaken
        resourceKey={resourceId}
        folderName={folderName}
        canAdopt={canAdopt}
        busy={sync.busy}
        loadOccupancy={sync.folderOccupancy}
        onMerge={sync.requestMerge}
        onDecline={decline}
      />
    </div>
  );
}

export default function DocsPage({ ctx, state }: Props) {
  const resourceId = ctx.resourceId ?? "";
  const folderPath = ctx.resourceFolderPath ?? null;
  const adapter = useMemo(() => createDocsDataSource(ctx), [ctx]);
  const sessionId = `docs-${resourceId}`;
  // The tab shows the open file: its name and type icon (host `workspaces.updateTab`; nothing on a host without it).
  const tabSync = useSyncTabToFile(ctx);

  const [error, setError] = useState<string | null>(null);
  const [bootstrapError, setBootstrapError] = useState<string | null>(null);
  const [initializedResourceId, setInitializedResourceId] = useState<string | null>(null);
  const [initializationFailed, setInitializationFailed] = useState(false);
  const [initializationAttempt, setInitializationAttempt] = useState(0);
  // A same-name folder with other files holds the join: nothing is written until the user decides.
  const [heldBeforeInit, setHeldBeforeInit] = useState(false);
  // The joined folder is not attached yet: show "Preparing" and retry after the next sync change.
  const [joinPending, setJoinPending] = useState(false);
  const [reloadTick, setReloadTick] = useState(0);
  const [resourceDeleted, setResourceDeleted] = useState(false);
  const [resourceConflict, setResourceConflict] = useState<string | null>(null);
  const dirtyRef = useRef(false);
  // A Viewer's page writes nothing when it opens, not even what a first open lays down.
  const readOnly = useReadOnly();
  const openedRef = useRef<string | null>(null);
  const browserMode = Boolean((window as unknown as { __rp?: { appletBrowserMode?: boolean } }).__rp?.appletBrowserMode);

  const initResource = useMemo(() => {
    const methods = (ctx as unknown as {
      methods?: Record<string, InitResourceMethod | undefined>;
    }).methods;
    const method = methods?.["@rightplace/docs.initResource"];
    return typeof method === "function" ? method : undefined;
  }, [ctx]);

  // The generic Add Applet form awaits initResource for new resources, but
  // opening an older resource must also self-heal if creation previously lost
  // the lifecycle-event race. Keep the editor unmounted until the idempotent
  // initializer has ensured the base directory exists.
  useEffect(() => {
    if (!resourceId || !folderPath || !initResource) return;
    // The role was lowered while the page is open: there is nothing left to prepare.
    if (readOnly && openedRef.current === resourceId) return;
    let cancelled = false;
    setInitializationFailed(false);
    let held = false;
    // Reading the folder tells what initResource does to a Viewer: whether it has arrived here yet.
    const look = () => adapter.listEntries({ path: folderPath, basePath: folderPath, depth: 1 }, { errorPresentation: "caller" });
    const prepare = async (): Promise<unknown> => {
      if (isReadOnly()) return look();
      try {
        // No welcome note in somebody else's Docs.
        return await initResource({ resourceId, folderPath, ...(isForeign() ? { welcome: false } : {}) });
      } catch (error) {
        // Core knew the lowered role before this page did.
        if (isReadOnlyRefusal(error)) return look();
        throw error;
      }
    };
    void Promise.resolve()
      .then(async () => {
        // The held check comes before any folder access; a held folder is not initialised or read.
        held = (await openUnlessHeld(ctx.sdk, prepare)) === "held";
        if (cancelled) return;
        setHeldBeforeInit(held);
      })
      .then(async () => {
        if (browserMode || cancelled || held || isReadOnly()) return;
        const recover = ctx.methods?.["@rightplace/docs.recoverCsvOperation"];
        if (recover) {
          try { await recover({}); }
          catch (error) { if (!cancelled && !isReadOnlyRefusal(error)) setResourceConflict(methodErrorText(error)); }
        }
      })
      .then(() => {
        if (cancelled || held) return;
        setJoinPending(false);
        setBootstrapError(null);
        openedRef.current = resourceId;
        setInitializedResourceId(resourceId);
      })
      .catch((error) => {
        if (cancelled) return;
        if (isJoinPending(error)) {
          setJoinPending(true);
          return;
        }
        setJoinPending(false);
        setBootstrapError(methodErrorText(error));
        setInitializationFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [folderPath, initResource, initializationAttempt, resourceId, browserMode, readOnly, adapter, ctx.methods, ctx.sdk]);

  // While the joined folder is attached, retry the first open after each sync change (and every 5 s as a fallback).
  useEffect(() => {
    if (!joinPending) return;
    let live = true;
    let dispose: (() => void) | null = null;
    const retry = () => {
      if (live) setInitializationAttempt((attempt) => attempt + 1);
    };
    const timer = setInterval(retry, 5000);
    const rs = (ctx.sdk as unknown as { resourceSync?: { onChanged?: (cb: () => void) => Promise<() => void> } }).resourceSync;
    void rs?.onChanged?.(retry).then((d) => {
      if (live) dispose = d;
      else d();
    });
    return () => {
      live = false;
      clearInterval(timer);
      dispose?.();
    };
  }, [joinPending, ctx.sdk]);

  useEffect(() => {
    console.debug("[docs/DocsPage] mount", {
      resourceId,
      folderPath,
      ctxKeys: Object.keys(ctx as unknown as object),
      hasMethods: !!(ctx as unknown as { methods?: unknown }).methods,
      hasHooks: !!(ctx as unknown as { hooks?: unknown }).hooks,
    });
    if (!resourceId) setError("Missing resourceId");
    else if (!folderPath) setError("No folder path configured for this docs resource");
    else setError(null);
  }, [resourceId, folderPath, ctx]);

  // Listen for bootstrap failures emitted from lifecycle.ts.
  useEffect(() => {
    const onError = (event: Event) => {
      const p = (event as CustomEvent<{ resourceId: string; message: string }>).detail;
      if (p?.resourceId === resourceId) setBootstrapError(p.message);
    };
    window.addEventListener("docs:bootstrap-error", onError);
    return () => window.removeEventListener("docs:bootstrap-error", onError);
  }, [resourceId]);

  // Metadata changes remount the editor. Deletion is terminal: unmount the
  // editor immediately while the host shell redirects to the owning project.
  const reload = useCallback(() => setReloadTick((t) => t + 1), []);
  useResourceSync(resourceId || undefined, {
    onMetaChange: () => {
      if (browserMode && dirtyRef.current) {
        setResourceConflict("This Applet changed elsewhere. Copy your edits before reopening it.");
        window.dispatchEvent(new Event("rp:docs-external-conflict"));
        return;
      }
      reload();
    },
    onDelete: () => {
      if (browserMode && dirtyRef.current) {
        setResourceConflict("This Applet was removed. Copy your edits before leaving this page.");
        window.dispatchEvent(new Event("rp:docs-external-conflict"));
        return;
      }
      setResourceDeleted(true);
    },
  });

  // Refresh the docs content cache when an EXTERNAL caller (rprp/MCP/automation)
  // mutates this resource's files. Own-UI edits are skipped by default.
  useRefreshAppletDataOnToolCompleted(ctx, "@rightplace/docs");

  const handleFileOpen = useCallback(
    (filename: string, ext: string) => {
      // The tab title is the name the tree shows (no .md, .csv or .rpcanvas); the icon follows the extension.
      tabSync.onFileOpen(filename, ext, displayName(filename, "file"));
    },
    [tabSync],
  );

  const handleDirtyChange = useCallback(
    (dirty: boolean) => {
      dirtyRef.current = dirty;
      tabSync.onDirtyChange(dirty);
    },
    [tabSync],
  );

  // "Open in New Tab": the one host call lives in lib/open-in-new-tab.ts. A host without a per-tab mechanism
  // gives no adapter, so the menu item is hidden instead of doing nothing.
  const newTabAdapter = useMemo(() => createNewTabAdapter(ctx, { resourceId, folderPath }), [ctx, resourceId, folderPath]);
  const handleOpenInNewTab = useMemo(
    () =>
      newTabAdapter
        ? (filePath: string, filename: string, sessionState: Record<string, unknown>) => {
            openFileInNewTab(newTabAdapter, { path: filePath, name: filename, sessionState }).catch((error) =>
              console.warn("[docs] open in new tab failed", error instanceof Error ? error.message : String(error)),
            );
          }
        : undefined,
    [newTabAdapter],
  );

  // The editor is the last branch below; every other screen needs its own close flush.
  const editorMounted = Boolean(
    !resourceDeleted && !error && folderPath && !heldBeforeInit &&
      !(initResource && resourceId && initializedResourceId !== resourceId),
  );
  useNonEditorCloseFlush(ctx, state, editorMounted);

  if (resourceDeleted) return null;

  if (error) {
    return (
      <div className="page-resource-docs h-full bg-background flex items-center justify-center">
        <p>{error}</p>
      </div>
    );
  }

  if (!folderPath) return null;

  if (heldBeforeInit) {
    return (
      <DocsHeldFolder
        ctx={ctx}
        resourceId={resourceId}
        folderPath={folderPath}
        folderName={pathBasename(folderPath) ?? ""}
        onReleased={() => {
          setHeldBeforeInit(false);
          setInitializationAttempt((attempt) => attempt + 1);
        }}
      />
    );
  }

  const requiresInitialization = Boolean(initResource && resourceId && folderPath);
  // The folder is still arriving from another device: a calm wait, not an error. The effect above
  // retries after each sync change and opens the editor by itself once the folder is attached.
  if (requiresInitialization && initializedResourceId !== resourceId && joinPending) {
    return (
      <div
        className="page-resource-docs page-resource-docs--syncing h-full bg-background flex items-center justify-center"
        role="status"
        aria-live="polite"
      >
        <div className="page-resource-docs__syncing flex flex-col items-center gap-3 px-6 text-center">
          <Loader2 className="page-resource-docs__syncing-icon animate-spin opacity-70" size={20} aria-hidden="true" />
          <p className="page-resource-docs__syncing-title font-medium">Syncing this Docs...</p>
          <p className="page-resource-docs__syncing-detail opacity-70">
            Its files are still arriving on this device. It opens by itself when they are ready.
          </p>
        </div>
      </div>
    );
  }
  if (requiresInitialization && initializedResourceId !== resourceId) {
    return (
      <div className="page-resource-docs page-resource-docs--initializing h-full bg-background flex items-center justify-center">
        {initializationFailed ? (
          <div className="page-resource-docs__initialization-error flex flex-col items-center gap-3 px-6 text-center">
            <p>Could not prepare this Docs applet.</p>
            <Button
              className="page-resource-docs__initialization-retry"
              onClick={() => setInitializationAttempt((attempt) => attempt + 1)}
            >
              Retry
            </Button>
            {bootstrapError && <DocsErrorDetails text={bootstrapError} />}
          </div>
        ) : (
          <p className="page-resource-docs__initializing-label">Preparing Docs...</p>
        )}
      </div>
    );
  }

  return (
    <div className="page-resource-docs flex flex-col" style={{ height: "100%" }}>
      {resourceConflict && (
        <div className="comp-docs-resource-conflict border-b border-border px-3 py-2" role="alert">
          {resourceConflict}
        </div>
      )}
      {bootstrapError && (
        <div className="comp-docs-bootstrap-error flex items-center gap-2 px-3 py-2 bg-destructive/10 border-b border-destructive/20 shrink-0">
          <div className="comp-docs-bootstrap-error__body flex-1 min-w-0">
            <span>Could not prepare this Docs applet.</span>
            <DocsErrorDetails text={bootstrapError} />
          </div>
          <button
            className="comp-docs-bootstrap-error__dismiss opacity-70 hover:opacity-100 shrink-0 px-1"
            onClick={() => setBootstrapError(null)}
          >
            ✕
          </button>
        </div>
      )}
      <div style={{ flex: 1, minHeight: 0 }}>
        <DocsEditorPanel
          key={reloadTick}
          ctx={ctx}
          state={state}
          adapter={adapter}
          folderPath={folderPath}
          sessionId={sessionId}
          resourceId={resourceId}
          onFileOpen={handleFileOpen}
          onDirtyChange={handleDirtyChange}
          onOpenInNewTab={handleOpenInNewTab}
          appletPromptTemplates={DOCS_APPLET_TEMPLATES}
          promptSkills={DOCS_PROMPT_SKILLS}
          promptTools={DOCS_PROMPT_TOOLS}
        />
      </div>
    </div>
  );
}
