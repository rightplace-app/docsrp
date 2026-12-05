// Bundle-local stub for `usePaneActions`. Host's full hook handles tab
// open/close/title-update across the multi-pane layout. Bundle-side:
// `updateTabMeta` is a no-op (host already owns the tab title); `newTab`
// fires a host event the host's pane controller listens for.
//
// For v1, both are no-ops with console warnings — the docs editor's calls
// to these are non-critical (UX polish: title syncing, new-tab spawn).

import type { AppletCtx } from "@rightplace/applet-sdk/v2";

interface TabMetaPatch {
  title?: string;
  subtitle?: string;
  dirty?: boolean;
}

interface PaneActions {
  updateTabMeta: (path: string, patch: TabMetaPatch) => void;
  newTab: (path: string, meta?: TabMetaPatch) => void;
  splitPane: (...args: unknown[]) => void;
  closeTab: (...args: unknown[]) => void;
  closePane: (...args: unknown[]) => void;
}

const noopAction = (..._args: unknown[]) => {
  /* host-pane action — bundle has no equivalent */
};

export function usePaneActions(ctx?: AppletCtx): PaneActions {
  return {
    updateTabMeta: (path, patch) => {
      if (!ctx) return;
      void ctx.events.emit("docs.tab.meta", { path, patch }).catch(() => {});
    },
    newTab: (path, meta) => {
      if (!ctx) return;
      void ctx.events.emit("docs.tab.open", { path, meta }).catch(() => {});
    },
    splitPane: noopAction,
    closeTab: noopAction,
    closePane: noopAction,
  };
}
