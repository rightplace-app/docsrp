// Adapter factory.
//
// `createDataSource(ctx, resourceId)` is the only entry the UI imports. Future
// swaps (mock for tests, remote for cloud sync, in-process TS port) live as
// sibling files and are selected here.

import type { AppletCtx } from "@rightplace/applet-sdk/v2";
import { HostMethodAdapter } from "./HostMethodAdapter.js";
import type { DataSourceType, SpreadsheetDataSource } from "./types.js";

export interface CreateDataSourceOptions {
  /** Optional override — defaults to `"spreadsheet"`. The adapter corrects
   *  itself once `getCapabilities()` resolves. */
  type?: DataSourceType;
}

export function createDataSource(
  ctx: AppletCtx,
  resourceId: string,
  opts: CreateDataSourceOptions = {},
): SpreadsheetDataSource {
  return new HostMethodAdapter({ ctx, resourceId, type: opts.type });
}

export type { SpreadsheetDataSource } from "./types.js";
export * from "./types.js";
