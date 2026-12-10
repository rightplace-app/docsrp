// Adapter factory. UI imports `createDocsDataSource(ctx)` and gets a
// `DocsDataSource`. Internal swap targets (Mock, Remote, Local) drop in
// here without UI changes.

import type { AppletCtx } from "@rightplace/applet-sdk/v2";

import { HostHookAdapter } from "./HostHookAdapter.js";
import type { DocsDataSource } from "./types.js";

export type { DocsDataSource } from "./types.js";
export type {
  BacklinkEntry,
  DocLink,
  FileEntry,
  FileReadResult,
  NoteEntry,
  TagEntry,
  TagFileRef,
  TemplateEntry,
} from "./types.js";

export function createDocsDataSource(ctx: AppletCtx): DocsDataSource {
  return new HostHookAdapter(ctx);
}
