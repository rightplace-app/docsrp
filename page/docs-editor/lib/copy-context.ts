// "Copy context": hands a file, a folder or cells of a sheet to the user's agent as a short rpid
// (`ctx.sdk.contextIds`), read with `rprp context`. Modelled on the Email Applet's
// `page/mail/lib/copyContext.ts`. The same request goes on the item as `data-rp-context`
// (`SidebarItem.context` for a row Core draws), so dragging it onto Agent Chat gives the same rpid.
//
// Copying the same thing again answers the same rpid (`reuse`): the match is on kind, text and
// references, so `text` holds only paths, cell addresses and commands, never file content.
import type { AppletCtx } from "@rightplace/applet-sdk/v2";
import { docsRelativePath } from "./docs-nav.js";
import { pathBasename } from "./path-utils.js";
import { colToLetter } from "../sheet/lib/cell-utils.js";

const TTL_SECONDS = 30 * 86_400;
/** Core allows 50 references; one is the Resource. */
const MAX_ITEMS = 49;

export interface ContextRequest {
  kind: string;
  title: string;
  refs: { type: string; id: string; resourceId?: string; projectId?: string; label?: string }[];
  text: string;
  ttlSeconds: number;
  reuse: boolean;
}

export interface DocsPlace {
  resourceId: string;
  projectId?: string | null;
  /** The Docs folder on this device. */
  folderPath: string;
}

export interface DocsItem {
  /** Absolute path. */
  path: string;
  type: "file" | "folder";
}

/** Grid positions, 0-based and inclusive. `rows` are the file's own rows, whatever a view shows. */
export interface SheetSelection {
  rows: { from: number; to: number }[];
  cols: { from: number; to: number };
  /** Every column of the sheet: whole rows. */
  allCols?: boolean;
  /** Every row of the sheet: whole columns. */
  allRows?: boolean;
}

function run(verb: string, args: Record<string, unknown>): string {
  // The command is pasted into a shell: a quote in a file name must not end the argument.
  return `rprp execute --id @rightplace/docs.${verb} --args '${JSON.stringify(args).replace(/'/g, "'\\''")}'`;
}

function request(place: DocsPlace, kind: string, title: string, items: { type: string; id: string; label: string }[], text: string[]): ContextRequest {
  const { resourceId, projectId } = place;
  return {
    kind,
    title: [...title].slice(0, 100).join(""),
    refs: [
      ...items.slice(0, MAX_ITEMS).map((item) => ({ ...item, resourceId })),
      { type: "resource", id: resourceId, ...(projectId ? { projectId } : {}) },
    ],
    text: text.join("\n"),
    ttlSeconds: TTL_SECONDS,
    reuse: true,
  };
}

const where = (place: DocsPlace) =>
  `Paths are relative to the Docs folder, on the device that copied this: ${place.folderPath} (elsewhere: configJson.folderPath of rprp resource get ${place.resourceId}).`;

/** A file, a folder, or several of them. */
export function itemsContext(place: DocsPlace, items: DocsItem[]): ContextRequest {
  const basePath = place.folderPath;
  const refs = items.map((item) => ({
    type: `docs.${item.type}`,
    id: docsRelativePath(item.path, basePath),
    label: pathBasename(item.path),
  }));
  if (items.length === 1) {
    const [{ type, path }] = items;
    const [ref] = refs;
    return request(place, `docs.${type}`, ref.label, refs, [
      `A ${type} in a RightPlace Docs Applet: ${ref.id}`,
      type === "folder"
        ? `What is in it: ${run("listEntries", { path, basePath })}`
        : `Read it (text files): ${run("readFile", { path, basePath })}`,
      where(place),
    ]);
  }
  return request(place, "docs.items", `${items.length} items: ${refs.map((ref) => ref.label).join(", ")}`, refs, [
    `${items.length} items in a RightPlace Docs Applet${items.length > MAX_ITEMS ? ` (the first ${MAX_ITEMS} are listed)` : ""}:`,
    ...refs.slice(0, MAX_ITEMS).map((ref) => `- ${ref.id}`),
    `Read a text file: ${run("readFile", { path: `${basePath}/<path>`, basePath })}`,
    where(place),
  ]);
}

/** Ascending rows as runs: 3, 4, 5, 9 is 3-5 and 9. */
export function rowRuns(rows: readonly number[]): { from: number; to: number }[] {
  const runs: { from: number; to: number }[] = [];
  for (const row of [...rows].sort((a, b) => a - b)) {
    const last = runs[runs.length - 1];
    if (last && row <= last.to + 1) last.to = row;
    else runs.push({ from: row, to: row });
  }
  return runs;
}

/** The selection as a spreadsheet writes it: B3, B3:D5, 3:5 (rows), B:D (columns). */
export function sheetAddress({ rows, cols, allCols, allRows }: SheetSelection): string {
  const [a, b] = [colToLetter(cols.from), colToLetter(cols.to)];
  if (allRows && !allCols) return `${a}:${b}`;
  const shown = rows.slice(0, 100).map(({ from, to }) => {
    if (allCols) return `${from + 1}:${to + 1}`;
    return from === to && a === b ? `${a}${from + 1}` : `${a}${from + 1}:${b}${to + 1}`;
  });
  return shown.join(",") + (rows.length > shown.length ? ",…" : "");
}

/** Selected cells, rows or columns of a CSV sheet. */
export function sheetContext(place: DocsPlace, path: string, selection: SheetSelection): ContextRequest {
  const file = docsRelativePath(path, place.folderPath);
  const address = sheetAddress(selection);
  const what = selection.allCols ? "Rows" : selection.allRows ? "Columns" : "Cells";
  const label = `${pathBasename(path)} ${address}`;
  return request(place, "docs.cells", label, [{ type: "docs.cells", id: `${file}#${address}`, label }], [
    `${what} ${address} of a CSV sheet in a RightPlace Docs Applet: ${file}`,
    "Row 1 is the first record of the file and column A its first field; a quoted field may hold line breaks.",
    `Read the file: ${run("readFile", { path, basePath: place.folderPath })}`,
    where(place),
  ]);
}

/** What goes on the clipboard: the line Core and the other Applets copy. */
export const contextLine = (name: string, rpid: string) => `“${name}” (${rpid}, read it with \`rprp context ${rpid}\`)`;

/** The same facts without an rpid, for a host that cannot make one. */
export const contextText = (input: ContextRequest) => `“${input.title}”\n${input.text}`;

/** Make the rpid and copy the line; answers the rpid, or null when the host made none. */
export async function copyContext(sdk: AppletCtx["sdk"], input: ContextRequest): Promise<string | null> {
  const made = await sdk.contextIds?.create(input).catch(() => null);
  const rpid = made?.rpid ?? null;
  const text = rpid ? contextLine(input.title, rpid) : contextText(input);
  if (sdk.clipboard) await sdk.clipboard.write(text);
  else await navigator.clipboard.writeText(text);
  return rpid;
}

/** The value of `data-rp-context`. */
export function contextRecipe({ kind, title, refs, text, ttlSeconds }: ContextRequest): string {
  return JSON.stringify({ kind, title, refs, text, ttlSeconds });
}
