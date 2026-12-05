// Stubs for host pane-context hooks. Cross-root React contexts don't
// reach the bundle's `createRoot`, so these return defaults. Behavior:
//
//   - useIsTabActive() = true. The bundle is only rendered visibly when
//     the host already deemed the tab active (AppletHost passes `claim`
//     only for active tabs, hidden ones go to a `display:none` container).
//   - usePaneId() / useTabId() = null. Used by the docs editor to scope
//     hook-target registrations; null = global registration which still
//     works for single-pane usage (the agent picks any registered target
//     for the resource).
//   - useTabProject() = undefined. Project name surfaces only in the
//     stripped-down footer — no breadcrumb in v1.
//
// Future v2 may pass paneId/tabId via ctx + a subscribe API for active
// changes; punt for now.

import type { TabProjectContext } from "./pane-types.js";

export function useIsTabActive(): boolean {
  return true;
}

export function usePaneId(): string | null {
  return null;
}

export function useTabId(): string | null {
  return null;
}

export function useTabProject(): TabProjectContext | undefined {
  return undefined;
}
