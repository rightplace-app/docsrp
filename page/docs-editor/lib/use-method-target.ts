// Bundle-local clone of `useMethodTarget`. Registers as the active target for
// agent-facing docs methods (selectDoc / getOpenedFile / setSelection /
// insertAtSelection / etc.) so external callers (LLM / MCP / agent harness)
// can drive the editor.

import { useEffect } from "react";
import { registerMethodTarget } from "../../host.js";

type MethodHandler = (params: unknown) => Promise<unknown>;

export interface UseMethodTargetOpts {
  resourceId: string;
  paneId?: string;
  handlersRef: React.MutableRefObject<Record<string, MethodHandler>>;
  methods: string[];
}

export function useMethodTarget({
  resourceId,
  paneId,
  handlersRef,
  methods,
}: UseMethodTargetOpts) {
  const methodsKey = methods.join("|");

  useEffect(() => {
    let release: (() => void) | null = null;
    let cancelled = false;
    // The frame registers through ctx.sdk.methodTarget (Core tags it with this page's Resource).
    void registerMethodTarget(methods, async (method, params) => {
      const handler = handlersRef.current[method];
      if (!handler) throw new Error(`no handler for ${method}`);
      return handler(params);
    })
      .then((off) => {
        if (cancelled) off();
        else release = off;
      })
      .catch((err) => console.error("[useMethodTarget] register failed:", err));
    return () => {
      cancelled = true;
      release?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resourceId, paneId, methodsKey]);
}
