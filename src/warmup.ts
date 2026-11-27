import * as docsEngine from "@shared/docs-editor/engine";
import type {
  AppletWarmupV1,
} from "@rightplace/applet-sdk/v2";
import type { PreparedDocsUiEngine } from "@shared/docs-editor/engine";

type PrepareDocsUiEngine = typeof docsEngine.prepareDocsUiEngine;

const prepareDocsUiEngine = Reflect.get(
  docsEngine,
  "prepareDocsUiEngine",
) as PrepareDocsUiEngine | undefined;
const hasDocsUiWarmup = Reflect.get(docsEngine, "hasDocsUiWarmup") as
  | (() => boolean)
  | undefined;

export const warmup: AppletWarmupV1<PreparedDocsUiEngine> | undefined =
  typeof prepareDocsUiEngine === "function" &&
  typeof hasDocsUiWarmup === "function" &&
  hasDocsUiWarmup()
    ? {
        version: 1,
        kind: "docs-ui-core",
        prepare: async ({ signal }) => {
          const value = await prepareDocsUiEngine({ signal });
          if (signal.aborted) {
            throw signal.reason ?? new DOMException("Aborted", "AbortError");
          }
          return { value, dispose: () => undefined };
        },
      }
    : undefined;
