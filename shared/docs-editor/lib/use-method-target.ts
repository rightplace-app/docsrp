// Bundle-local clone of `useMethodTarget`. Registers as the active target for
// agent-facing docs methods (selectDoc / getOpenedFile / setSelection /
// insertAtSelection / etc.) so external callers (LLM / MCP / agent harness)
// can drive the editor.

import { useEffect, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

type MethodHandler = (params: unknown) => Promise<unknown>;

export interface UseMethodTargetOpts {
  resourceId: string;
  paneId?: string;
  handlersRef: React.MutableRefObject<Record<string, MethodHandler>>;
  methods: string[];
}

interface InvokePayload {
  request_id: string;
  method: string;
  params: unknown;
}

export function useMethodTarget({
  resourceId,
  paneId,
  handlersRef,
  methods,
}: UseMethodTargetOpts) {
  const targetIdRef = useRef<string>("");
  const methodsKey = methods.join("|");

  useEffect(() => {
    const targetId = crypto.randomUUID();
    targetIdRef.current = targetId;
    let unlisten: UnlistenFn | null = null;
    let cancelled = false;

    (async () => {
      try {
        await invoke("cmd_method_target_register", {
          targetId,
          resourceId,
          paneId: paneId ?? null,
          methods,
        });
        if (cancelled) {
          await invoke("cmd_method_target_release", { targetId });
          return;
        }

        unlisten = await listen<InvokePayload>(
          `method-invoke:${targetId}`,
          async (evt) => {
            const { request_id, method, params } = evt.payload;
            const handler = handlersRef.current[method];
            if (!handler) {
              await invoke("cmd_method_target_reply", {
                requestId: request_id,
                result: { Err: `no handler for ` },
              });
              return;
            }
            try {
              const value = await handler(params);
              await invoke("cmd_method_target_reply", {
                requestId: request_id,
                result: { Ok: value },
              });
            } catch (err) {
              const msg = err instanceof Error ? err.message : String(err);
              await invoke("cmd_method_target_reply", {
                requestId: request_id,
                result: { Err: msg },
              });
            }
          },
        );
      } catch (err) {
        console.error("[useMethodTarget] register failed:", err);
      }
    })();

    return () => {
      cancelled = true;
      if (unlisten) unlisten();
      invoke("cmd_method_target_release", { targetId }).catch(() => {});
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resourceId, paneId, methodsKey]);
}
