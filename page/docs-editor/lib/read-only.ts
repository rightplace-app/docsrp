// Whether the open Docs may only be read (project sharing: a Viewer's `ctx.resource.access` is
// "read"). Components ask `useReadOnly()`, other code `isReadOnly()`; nothing passes it as a prop.
// Whether it is somebody else's Docs at all, in any role, is `useForeign()`.
//
// Core is the one that refuses (`resource_read_only`). The page hides what writes, and
// `guardWrites` keeps a call that would be refused from leaving it, so a late save (a timer, a
// closing panel) meets the same answer as one Core refused: the quiet sentence below.

import { useSyncExternalStore } from "react";
import type { AppletCtx } from "@rightplace/applet-sdk/v2";

export const READ_ONLY_CODE = "resource_read_only";
export const READ_ONLY_NOTICE = "You can view this. Ask the owner to edit.";

let frame: Pick<AppletCtx, "resource"> | null = null;

/** This frame's ctx (host.ts `setDocsCtx`). Kept whole: Core writes a changed role into it in place. */
export function setAccessSource(ctx: Pick<AppletCtx, "resource">): void {
  frame = ctx;
}

/** The access now. A host without the field, and a view without a Resource, may write. */
export function isReadOnly(): boolean {
  return frame?.resource?.access === "read";
}

/** Another account shares this Docs with this one. False for one's own, also when it is shared with others. */
export function isForeign(): boolean {
  return frame?.resource?.shared === true;
}

/** Core tells no event for a changed role, so an open page that draws nothing looks again this often. */
const RECHECK_MS = 1000;
const watchers = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | undefined;

function subscribe(changed: () => void): () => void {
  watchers.add(changed);
  timer ??= setInterval(() => {
    for (const watcher of [...watchers]) watcher();
  }, RECHECK_MS);
  return () => {
    watchers.delete(changed);
    if (watchers.size > 0) return;
    clearInterval(timer);
    timer = undefined;
  };
}

/** `isReadOnly()`, read each time the component draws and drawn again when the role changed. */
export function useReadOnly(): boolean {
  return useSyncExternalStore(subscribe, isReadOnly, isReadOnly);
}

/** Whether this is somebody else's Docs, read as `useReadOnly()` is: Core can know it later than the first
 *  open. Its owner decides about its sync, so nobody else is offered to switch or repair it. */
export function useForeign(): boolean {
  return useSyncExternalStore(subscribe, isForeign, isForeign);
}

/** A change that was not made because this account can only read. */
export class ReadOnlyError extends Error {
  readonly code = READ_ONLY_CODE;
  constructor() {
    super(READ_ONLY_NOTICE);
    this.name = "ReadOnlyError";
  }
  /** Messages made with `String(error)` show the sentence alone. */
  override toString(): string {
    return this.message;
  }
}

/** Core's refusal in any shape a rejected method has: an Error, `{ code, message }`, the host's
 *  `{ error: ... }` envelope or a plain string. */
export function isReadOnlyRefusal(error: unknown): boolean {
  if (typeof error === "string") return error.includes(READ_ONLY_CODE);
  const envelope = error as { code?: unknown; message?: unknown; error?: unknown } | null | undefined;
  if (envelope?.error && envelope.error !== error) return isReadOnlyRefusal(envelope.error);
  return envelope?.code === READ_ONLY_CODE
    || (typeof envelope?.message === "string" && envelope.message.includes(READ_ONLY_CODE));
}

/** The error to show: the quiet sentence for a refusal, every other error as it is. */
export function presentable(error: unknown): unknown {
  return isReadOnlyRefusal(error) ? new ReadOnlyError() : error;
}

const PREFIX = "@rightplace/docs.";

/** Methods that change the Resource's folder or what it publishes. */
export const WRITING_METHODS: ReadonlySet<string> = new Set([
  "initResource", "recoverCsvOperation",
  "writeFile", "writeBinary", "writeNewBinary", "writeBase64", "writeToolFile",
  "createFile", "createDocument", "createFromData", "createFolder",
  "delete", "trash", "rename", "copyFiles", "moveFiles", "pasteClipboardFiles", "settleImported",
  "createSite", "deleteSite", "setAcl",
  "docxToMarkdown", "docxReplaceText", "docxSetParagraphText",
  "rotatePages", "merge", "split", "extractPages", "reorderPages", "deletePages",
  "addText", "addImage", "addWatermark", "addPageNumbers", "cropPages", "imagesToPdf",
]);

/** `runSheetCommand` commands that leave the file and its layout alone. Any other one writes. */
const READING_SHEET_COMMANDS: ReadonlySet<string> = new Set([
  "cmd_sheet_get_capabilities", "cmd_sheet_bootstrap", "cmd_sheet_open", "cmd_sheet_init", "cmd_sheet_list_sheets",
  "cmd_sheet_get_grid", "cmd_sheet_get_rows", "cmd_sheet_get_view_rows", "cmd_sheet_get_views", "cmd_sheet_get_columns",
  "cmd_sheet_watch_start", "cmd_sheet_watch_stop",
  "cmd_sheet_export_csv", "cmd_sheet_export_csv_chunk", "cmd_sheet_save_export_as",
  // These two touch only what this device keeps about the file.
  "docs_csv_status", "docs_csv_follow_rename",
]);

function writes(verb: string, params: unknown): boolean {
  if (verb !== "runSheetCommand") return WRITING_METHODS.has(verb);
  const { command, args } = (params ?? {}) as { command?: unknown; args?: { decision?: unknown } };
  // Dropping this device's unsaved edits changes no file.
  if (command === "docs_csv_recover") return args?.decision !== "discard";
  return typeof command !== "string" || !READING_SHEET_COMMANDS.has(command);
}

type Method = (...args: never[]) => Promise<unknown>;

/** The methods object with its writing methods refused here while the page may only read, and
 *  Core's own refusal turned into the same error. Reading methods are handed out untouched. */
export function guardWrites<T extends object>(methods: T): T {
  return new Proxy(methods, {
    get(target, name) {
      const method = Reflect.get(target, name) as unknown;
      if (typeof name !== "string" || typeof method !== "function" || !name.startsWith(PREFIX)) return method;
      const verb = name.slice(PREFIX.length);
      if (verb !== "runSheetCommand" && !WRITING_METHODS.has(verb)) return method;
      return async (...args: never[]) => {
        if (isReadOnly() && writes(verb, args[0])) throw new ReadOnlyError();
        try {
          return await (method as Method)(...args);
        } catch (error) {
          throw presentable(error);
        }
      };
    },
  });
}
