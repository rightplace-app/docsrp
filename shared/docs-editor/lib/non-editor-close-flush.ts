// While the Docs page shows a screen without the editor (a held folder, preparing, a failed first open, an
// error), nothing is registered for a close, and the host treats zero registrations as unsafe to quit.
// This registers the one close flush those screens need: the page's own state. It is never registered while
// the editor is mounted, whose own flush and exit guard decide about unsaved edits.

import { useEffect } from "react";
import { flushAppletUiState, getAppletUiPersistenceStatus, type AppletCtx, type AppletStateApi } from "@rightplace/applet-sdk/v2";

export function useNonEditorCloseFlush(ctx: AppletCtx, state: AppletStateApi, editorMounted: boolean): void {
  useEffect(() => {
    if (editorMounted) return;
    return ctx.viewActivity?.registerCloseFlush?.(async ({ signal }) => {
      await state.flush();
      await flushAppletUiState(ctx);
      const stateStatus = state.getPersistenceStatus?.();
      const uiStatus = getAppletUiPersistenceStatus(ctx);
      if (signal.aborted || !stateStatus || stateStatus.pending || stateStatus.writing || stateStatus.errorCode
        || uiStatus.hydrating || uiStatus.pending || uiStatus.writing || uiStatus.errorCode) {
        throw new Error("APPLET_STATE_FLUSH_INCOMPLETE");
      }
    });
  }, [ctx, state, editorMounted]);
}
