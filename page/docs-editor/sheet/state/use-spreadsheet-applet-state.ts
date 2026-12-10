// applets/spreadsheet/src/state/use-spreadsheet-applet-state.ts
//
// Per-resource defineAppletState slot — keyed
// `spreadsheet:doc:<resourceId>`. Cascade-deletes with the resource.
// Uses `flush()` on cleanup so StrictMode dev double-invoke can't
// permanently kill the persister.

import { useEffect, useRef, useState } from "react";
import {
  createAppletStore,
  createCtxStorage,
  defineAppletState,
  type AppletCtx,
  type AppletStateApi,
} from "@rightplace/applet-sdk/v2";

import {
  activeSheetIdAtom,
  frozenRowCountAtom,
  bulkRowCountAtom,
  borderStyleAtom,
  borderWidthAtom,
  borderColorAtom,
  scrollTopBySheetAtom,
  scrollLeftBySheetAtom,
  selectionBySheetAtom,
  viewConfigBySheetAtom,
  activeViewIdBySheetAtom,
} from "./atoms.js";

export interface UseSpreadsheetAppletStateResult {
  state: AppletStateApi;
  /** False until the first `hydrate()` resolves. */
  hydrated: boolean;
  hydrationError: boolean;
  retryHydration(): void;
}

export function useSpreadsheetAppletState(
  ctx: AppletCtx,
  /** `spreadsheet:doc:<resourceId>` */
  key: string,
): UseSpreadsheetAppletStateResult {
  const stateRef = useRef<AppletStateApi | null>(null);
  if (stateRef.current == null) {
    const store = ctx.appletStore ?? createAppletStore();
    stateRef.current = defineAppletState({
      store,
      storage: createCtxStorage(ctx, { resourceId: ctx.resourceId ?? "" }),
      key,
      atoms: {
        activeSheetId: activeSheetIdAtom,
        frozenRowCount: frozenRowCountAtom,
        bulkRowCount: bulkRowCountAtom,
        borderStyle: borderStyleAtom,
        borderWidth: borderWidthAtom,
        borderColor: borderColorAtom,
        scrollTopBySheet: scrollTopBySheetAtom,
        scrollLeftBySheet: scrollLeftBySheetAtom,
        selectionBySheet: selectionBySheetAtom,
        viewConfigBySheet: viewConfigBySheetAtom,
        activeViewIdBySheet: activeViewIdBySheetAtom,
      },
      debounceMs: 250,
    });
  }
  const state = stateRef.current;
  const [hydrated, setHydrated] = useState(false);
  const [hydrationError, setHydrationError] = useState(false);
  const [hydrationAttempt, setHydrationAttempt] = useState(0);

  const retryHydration = () => {
    setHydrated(false);
    setHydrationError(false);
    setHydrationAttempt((attempt) => attempt + 1);
  };

  useEffect(() => {
    let cancelled = false;
    state.hydrate().then(() => {
      if (!cancelled) setHydrated(true);
    }).catch(() => {
      if (!cancelled) setHydrationError(true);
    });
    return () => {
      cancelled = true;
      // Cleanup may run for StrictMode dev double-invoke (not a real
      // unmount). `flush()` is safe; `dispose()` would kill the persister
      // permanently and break persistence after first remount.
      void state.flush();
    };
  }, [state, hydrationAttempt]);

  return { state, hydrated, hydrationError, retryHydration };
}
