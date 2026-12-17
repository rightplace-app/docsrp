// While the Docs page shows a screen without the editor (a held folder, preparing, a failed first open, an
// error), nothing is registered for a close, and the host treats zero registrations as unsafe to quit.
// This registers the one close flush those screens need: the page's own state. It is never registered while
// the editor is mounted, whose own flush and exit guard decide about unsaved edits.

import { useEffect } from "react";
import { flushAppletUiState, getAppletUiPersistenceStatus, type AppletCtx, type AppletStateApi } from "@rightplace/applet-sdk/v2";

const READ_ERRORS = new Set(["APPLET_UI_STATE_READ_FAILED", "APPLET_UI_STATE_READ_TIMEOUT"]);

export function useNonEditorCloseFlush(ctx: AppletCtx, state: AppletStateApi, editorMounted: boolean): void {
  useEffect(() => {
    if (editorMounted) return;
    return ctx.viewActivity?.registerCloseFlush?.(async ({ signal }) => {
      await state.flush();
      await flushAppletUiState(ctx);
      const stateStatus = state.getPersistenceStatus?.();
      const uiStatus = getAppletUiPersistenceStatus(ctx);
      // A failed *read* loses nothing: with no edit pending there is nothing to save. Counting it blocked
      // the close for good on a view whose Resource Core no longer finds (its reads are refused).
      const uiWriteError = uiStatus.errorCode && !READ_ERRORS.has(uiStatus.errorCode);
      if (signal.aborted || !stateStatus || stateStatus.pending || stateStatus.writing || stateStatus.errorCode
        || uiStatus.hydrating || uiStatus.pending || uiStatus.writing || uiWriteError) {
        throw new Error("APPLET_STATE_FLUSH_INCOMPLETE");
      }
    });
  }, [ctx, state, editorMounted]);
}
