// Bundle-local replacement for `useTabParams`. The host hook reads URL
// route params from React-Router; the bundle gets the resourceId via
// `ctx` and stores `sessionId` (per-pane multi-instance state) in
// view-state. For v1 we expose a minimal stub that returns whatever the
// caller passes in via `ctx + extra`.

import type { AppletCtx } from "@rightplace/applet-sdk/v2";

export interface DocsTabParams {
  resourceId?: string;
  sessionId?: string;
}

export function useTabParams(ctx: AppletCtx, sessionId?: string): DocsTabParams {
  return {
    resourceId: ctx.resourceId,
    sessionId,
  };
}
