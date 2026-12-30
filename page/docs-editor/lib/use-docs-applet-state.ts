// shared/docs-editor/lib/use-docs-applet-state.ts
//
// Sets up the docs-editor's `defineAppletState` slot once per mount, with
// the canonical atom map from `state-atoms.ts`. Used by:
//
//   * `applets/docs/src/App.tsx` — primary docs applet, key `docs:<resourceId>`.
//   * `applets/agent-team/.../AgentDetailPanel.tsx` — embeds the editor
//     for agent instructions, key `docs:agent:<agentName>` so each agent
//     has its own slot and doesn't collide with the docs applet's row.
//
// The hook builds the state api once (stateRef guard), hydrates on mount,
// disposes on unmount. Caller renders `<state.Provider>` around their
// tree and forwards `state` into `<DocsEditorPanel>`.

import { useEffect, useRef } from "react";
import {
  createAppletStore,
  createCtxStorage,
  createMemoryStorage,
  defineAppletState,
  type AppletCtx,
  type AppletStateApi,
  type CtxStorageScope,
} from "@rightplace/applet-sdk/v2";

import {
  expandedFoldersAtom,
  selectedFileAtom,
  navigatorWidthAtom,
  navigatorCollapsedAtom,
  openFilePathAtom,
  openFileIdAtom,
  showSourceAtom,
  showGraphAtom,
  graphModeAtom,
  graphWidthAtom,
  sourcePanelWidthAtom,
  graphCameraAtom,
} from "./state-atoms.js";

export function useDocsAppletState(
  ctx: AppletCtx,
  /** Slot identifier — becomes the `applet_state.scope_key` value
   *  (with the SDK's `ui:` prefix when bridged via stateId-bearing
   *  components, but defineAppletState writes its own raw key). Keep it
   *  stable for the life of the mount; per-resource keys are typical. */
  key: string,
  /** Optional ownership metadata; omitted for resource-independent slots. */
  scope?: CtxStorageScope,
  /** A tab opened for one file ("Open in New Tab"): the file is the truth for that tab, before and after hydrate. */
  seed?: { openFilePath: string; /** Opened first in the Resource's own tab, whose state is kept. */ keep?: boolean },
): AppletStateApi {
  const stateRef = useRef<AppletStateApi | null>(null);
  if (stateRef.current == null) {
    const store = ctx.appletStore ?? createAppletStore();
    if (seed) {
      store.set(openFilePathAtom, seed.openFilePath);
      store.set(selectedFileAtom, [seed.openFilePath]);
    }
    stateRef.current = defineAppletState({
      store,
      // A tab opened for one file keeps its UI state in memory only: nothing is persisted per tab.
      storage: seed && !seed.keep ? createMemoryStorage() : createCtxStorage(ctx, scope ?? {}),
      key,
      atoms: {
        expandedFolders: expandedFoldersAtom,
        selectedFile: selectedFileAtom,
        navigatorWidth: navigatorWidthAtom,
        navigatorCollapsed: navigatorCollapsedAtom,
        openFilePath: openFilePathAtom,
        openFileId: openFileIdAtom,
        showSource: showSourceAtom,
        graphMode: graphModeAtom,
        graphWidth: graphWidthAtom,
        showGraph: showGraphAtom,
        sourcePanelWidth: sourcePanelWidthAtom,
        graphCamera: graphCameraAtom,
      },
      debounceMs: 5000,
    });
  }
  const state = stateRef.current;

  useEffect(() => {
    void state.hydrate().then(() => {
      if (!seed) return;
      const store = ctx.appletStore;
      if (!store) return;
      store.set(openFilePathAtom, seed.openFilePath);
      store.set(selectedFileAtom, [seed.openFilePath]);
    });
    return () => { void state.flush().catch(() => {}); };
  }, [state]);

  return state;
}
