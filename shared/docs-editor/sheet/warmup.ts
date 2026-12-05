import * as smartTable from "@rightplace/smart-table";
import type {
  AppletCtx,
  AppletWarmupV1,
  PreparedEngineContext,
} from "@rightplace/applet-sdk/v2";
import type { PreparedSpreadsheetUiEngine } from "@rightplace/smart-table";

type PrepareSpreadsheetUiEngine = typeof smartTable.prepareSpreadsheetUiEngine;

const prepareSpreadsheetUiEngine = Reflect.get(
  smartTable,
  "prepareSpreadsheetUiEngine",
) as PrepareSpreadsheetUiEngine | undefined;

export const warmup: AppletWarmupV1<PreparedSpreadsheetUiEngine> | undefined =
  typeof prepareSpreadsheetUiEngine === "function"
    ? {
        version: 1,
        kind: "spreadsheet-ui-core",
        prepare: async ({ signal }) => {
          const value = await prepareSpreadsheetUiEngine({ signal });
          if (signal.aborted) {
            throw signal.reason ?? new DOMException("Aborted", "AbortError");
          }
          return { value, dispose: () => undefined };
        },
      }
    : undefined;

export function getPreparedSpreadsheetUiEngine(
  ctx: Pick<AppletCtx, "preparedEngine">,
): PreparedSpreadsheetUiEngine | undefined {
  const prepared = ctx.preparedEngine as
    | PreparedEngineContext<PreparedSpreadsheetUiEngine>
    | undefined;
  if (prepared?.version !== 1 || prepared.kind !== "spreadsheet-ui-core") return undefined;
  const value = prepared.value;
  if (
    !value ||
    value.version !== 1 ||
    value.SmartTable !== smartTable.SmartTable ||
    value.getEditor !== smartTable.getEditor ||
    value.applyTableFilters !== smartTable.applyTableFilters
  ) {
    return undefined;
  }
  return value;
}
