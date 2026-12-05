// Bundle-local replacement for the host's `useViewState`. Persists per
// `<scopeKey>:<pageKey>` via `ctx.sdk.viewState` — host-side store is
// `appcache.db::resource_view_state` (same backend the original used) plus
// applet-id namespacing the SDK adds automatically.
//
// Sync read on mount: `viewState.get` is async, so initial render returns
// the default state. A useEffect hydrates from storage and re-renders.
// Writes are debounced via `queueMicrotask` (single store write per tick).

import { useState, useRef, useEffect, useCallback } from "react";

import type { AppletCtx } from "@rightplace/applet-sdk/v2";

interface ViewStateApi {
  get<T = unknown>(key: string): Promise<T | null>;
  set<T = unknown>(key: string, value: T): Promise<void>;
}

function getApi(ctx: AppletCtx): ViewStateApi | null {
  const vs = ctx.sdk?.viewState;
  if (!vs) return null;
  return vs as ViewStateApi;
}

export function useAppletViewState<T extends object>(
  ctx: AppletCtx,
  scopeKey: string | null | undefined,
  pageKey: string,
  defaultState: T,
): [T, (patch: Partial<T>) => void] {
  const cacheKey = scopeKey ? `${scopeKey}:${pageKey}` : null;
  const api = getApi(ctx);

  const [state, setStateRaw] = useState<T>(defaultState);
  const stateRef = useRef(state);
  stateRef.current = state;
  const hydratedRef = useRef(false);

  useEffect(() => {
    if (!api || !cacheKey || hydratedRef.current) return;
    hydratedRef.current = true;
    api
      .get<Partial<T>>(cacheKey)
      .then((stored) => {
        if (!stored) return;
        setStateRaw((prev) => {
          const next = { ...defaultState, ...stored };
          if (JSON.stringify(prev) === JSON.stringify(next)) return prev;
          stateRef.current = next;
          return next;
        });
      })
      .catch(() => {
        /* ignore */
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cacheKey]);

  const setState = useCallback(
    (patch: Partial<T>) => {
      setStateRaw((prev) => {
        const next = { ...prev, ...patch };
        stateRef.current = next;
        return next;
      });
      if (!api || !cacheKey) return;
      queueMicrotask(() => {
        void api.set(cacheKey, stateRef.current);
      });
    },
    [api, cacheKey],
  );

  // Flush on unmount.
  useEffect(() => {
    return () => {
      if (!api || !cacheKey) return;
      void api.set(cacheKey, stateRef.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cacheKey]);

  return [state, setState];
}
