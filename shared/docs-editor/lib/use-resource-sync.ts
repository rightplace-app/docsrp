// Bundle-local clone of the host's `useResourceSync`. Listens to
// `resource-updated` Tauri events and dispatches by changeType. The host
// emits these via `cmd_notify_resource_content_changed` + every Rust-side
// resource mutation — bundles can subscribe directly via the Tauri event
// API since `@tauri-apps/api/event` is available in the bundle context.

import { useEffect, useMemo, useRef } from "react";
import { listen } from "@tauri-apps/api/event";

export type ResourceChangeType = "meta" | "content" | "created" | "deleted";

interface ResourceUpdatedPayload {
  resourceId: string;
  projectId: string | null;
  changeType: ResourceChangeType;
  origin?: "remote";
  paths?: string[];
}

interface UseResourceSyncHandlers {
  onMetaChange?: () => void;
  /** `reason` is "reconnected" when the browser event stream resynced after
   *  a disconnect; the change itself is then unknown, not observed. */
  onContentChange?: (change?: { reason?: string; paths?: string[] }) => void;
  onDelete?: () => void;
}

interface UseResourceSyncReturn {
  markLocalSave: () => void;
}

const SELF_SAVE_WINDOW_MS = 1500;

export function useResourceSync(
  resourceId: string | undefined,
  handlers: UseResourceSyncHandlers,
): UseResourceSyncReturn {
  const handlersRef = useRef(handlers);
  handlersRef.current = handlers;

  const selfSaveAtRef = useRef(0);

  useEffect(() => {
    if (!resourceId) return;
    let active = true;
    const unlistenPromise = listen<ResourceUpdatedPayload>(
      "resource-updated",
      (evt) => {
        if (!active) return;
        const p = evt.payload;
        if (!p || p.resourceId !== resourceId) return;

        // Deletion is terminal and cannot be a local-save echo. Let the page
        // tear down before applying the suppression window used for content.
        if (p.changeType === "deleted") {
          selfSaveAtRef.current = 0;
          handlersRef.current.onDelete?.();
          return;
        }

        const browserMode = Boolean((window as unknown as { __rp?: { appletBrowserMode?: boolean } }).__rp?.appletBrowserMode);
        const sinceSelfSave = Date.now() - selfSaveAtRef.current;
        // A time window cannot distinguish a different browser's concurrent
        // edit from our own save. Browser delivery must suppress an actual
        // originating instance at the event source instead.
        // The native Mirror reports remote effects only, even right after our save.
        if (p.origin !== "remote" && !browserMode && sinceSelfSave < SELF_SAVE_WINDOW_MS) {
          selfSaveAtRef.current = 0;
          return;
        }

        const h = handlersRef.current;
        switch (p.changeType) {
          case "meta":
            h.onMetaChange?.();
            break;
          case "content": {
            const reason = (p as { reason?: unknown }).reason === "reconnected" ? "reconnected" : undefined;
            h.onContentChange?.(p.paths ? { reason, paths: p.paths } : { reason });
            break;
          }
          case "created":
            break;
        }
      },
    );

    return () => {
      active = false;
      unlistenPromise.then((unlisten) => unlisten()).catch(() => {});
    };
  }, [resourceId]);

  return useMemo(
    () => ({
      markLocalSave: () => {
        selfSaveAtRef.current = Date.now();
      },
    }),
    [],
  );
}
