// The Docs page's reach into RightPlace (in-app layout): its frame's ctx, set once by mount()
// before anything renders. Panels are frames of their own and set it too.

import type { AppletCtx } from "@rightplace/applet-sdk/v2";

import { ReadOnlyError, guardWrites, isReadOnly, presentable, setAccessSource } from "./docs-editor/lib/read-only.js";

let current: AppletCtx | null = null;

export function setDocsCtx(ctx: AppletCtx): void {
  current = ctx;
  setAccessSource(ctx);
}

export function docsCtx(): AppletCtx {
  if (!current) throw new Error("docs: the page has no ctx yet");
  return current;
}

/** Call a method by its canonical name (this Applet's own, or another's it declares). */
export function callMethod<T = unknown>(name: string, params?: unknown): Promise<T> {
  const methods = guardWrites(docsCtx().methods as unknown as Record<string, ((p: unknown) => Promise<unknown>) | undefined>);
  const method = methods[name];
  if (!method) return Promise.reject(new Error(`${name} is not available`));
  return method(params ?? {}) as Promise<T>;
}

/**
 * The page runs in a frame: like the former browser tab it has no host internals (no
 * spreadsheet.changed, no file paths from dialogs), so the code written for that case runs.
 */
export function isAppletBrowserMode(): boolean {
  return true;
}

let filesBase: { baseUrl: string; folder: string } | null = null;

/** Load the file URL base of this frame's Resource (ctx.sdk.fileUrls); call before rendering. */
export async function loadFileUrls(): Promise<void> {
  const api = docsCtx().sdk.fileUrls;
  if (!api) return;
  try {
    filesBase = await api.base();
  } catch (error) {
    console.warn("[docs] file URLs are unavailable:", error);
  }
}

/**
 * A URL for a file of this Docs folder, by absolute path, formed synchronously as Tauri's
 * convertFileSrc did. A path outside the folder (or before loadFileUrls) gives "".
 */
export function convertFileSrc(path: string): string {
  if (!filesBase) return "";
  const norm = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "");
  const folder = norm(filesBase.folder);
  const target = norm(path);
  const lower = (p: string) => (/^[a-z]:/i.test(p) ? p.toLowerCase() : p);
  let rel: string;
  if (target === folder) rel = "";
  else if (lower(target).startsWith(lower(folder) + "/")) rel = target.slice(folder.length + 1);
  else return "";
  // The base URL already ends in "/"; a trailing slash on the folder path must not double it.
  const base = filesBase.baseUrl.replace(/\/+$/, "") + "/";
  return base + rel.split("/").map(encodeURIComponent).join("/") + (path.endsWith("/") && rel ? "/" : "");
}

/** Show a file of this folder in Finder / Explorer. */
export async function revealItemInDir(path: string): Promise<void> {
  await docsCtx().sdk.localFiles?.reveal(path);
}

const MIME: Record<string, string> = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", svg: "image/svg+xml",
  bmp: "image/bmp", avif: "image/avif", ico: "image/x-icon", pdf: "application/pdf", mp4: "video/mp4", webm: "video/webm",
  mov: "video/quicktime", mp3: "audio/mpeg", wav: "audio/wav", ogg: "audio/ogg",
};

const urls = new Map<string, Promise<string>>();

/** A blob URL for a file inside this Docs folder (by absolute path under `basePath`), cached per path. */
export function fileUrl(path: string, basePath: string): Promise<string> {
  const key = `${basePath}\u0000${path}`;
  let url = urls.get(key);
  if (!url) {
    url = callMethod<string>("@rightplace/docs.readFileBase64", { path, basePath }).then((b64) => {
      const bin = atob(String(b64));
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
      const ext = path.slice(path.lastIndexOf(".") + 1).toLowerCase();
      return URL.createObjectURL(new Blob([bytes], { type: MIME[ext] ?? "application/octet-stream" }));
    });
    url.catch(() => urls.delete(key));
    urls.set(key, url);
  }
  return url;
}

/**
 * A file inside this Docs folder as a `data:` URL. A document that runs without an origin of its
 * own (the HTML preview) cannot load the folder's file URLs or this page's blob URLs; data it can.
 */
export async function fileDataUrl(path: string, basePath: string): Promise<string> {
  if (pictureSource) return pictureSource(path);
  const b64 = await callMethod<string>("@rightplace/docs.readFileBase64", { path, basePath });
  const ext = path.slice(path.lastIndexOf(".") + 1).toLowerCase();
  return `data:${MIME[ext] ?? "application/octet-stream"};base64,${String(b64)}`;
}

let pictureSource: ((path: string) => Promise<string>) | null = null;

/** Docs as a tool shows a file of another Applet's folder: its pictures are read there. Returns the undo. */
export function setPictureSource(source: (path: string) => Promise<string>): () => void {
  pictureSource = source;
  return () => { if (pictureSource === source) pictureSource = null; };
}

/** Forget cached blob URLs (after a file changes). */
export function forgetFileUrl(path?: string): void {
  for (const [key, url] of urls) {
    if (path === undefined || key.endsWith(`\u0000${path}`)) {
      urls.delete(key);
      void url.then((u) => URL.revokeObjectURL(u)).catch(() => {});
    }
  }
}

type EventCallback<T> = (event: { payload: T }) => void;

/**
 * The host events the editor listens to, from the frame's SDK: `resource-updated` (this page's
 * own Resource, ctx.sdk.resourceEvents) and `menu-find` (ctx.sdk.commands). Other names have
 * no source in a frame and never fire.
 */
export function listen<T = unknown>(name: string, cb: EventCallback<T>): Promise<() => void> {
  if (!current) return Promise.resolve(() => {});
  const sdk = current.sdk;
  const resourceId = current.resourceId;
  let off: (() => void) | undefined;
  if (name === "resource-updated") {
    off = sdk.resourceEvents?.on((event) => cb({ payload: { resourceId, ...event } as unknown as T }));
  } else if (name === "menu-find") {
    off = sdk.commands?.on("find", () => cb({ payload: null as unknown as T }));
  }
  return Promise.resolve(off ?? (() => {}));
}

/**
 * Called after a write or delete method of this Applet completed on this page's Resource
 * (ctx.sdk.dataChanges): an agent through `rprp`, another window, or this page's own save.
 * Core assigns the subscription's Applet and Resource. A host without it never calls back.
 */
export function onAppletDataChanged(cb: () => void): Promise<() => void> {
  const changes = current?.sdk.dataChanges;
  if (!changes) return Promise.resolve(() => {});
  return changes.subscribe(cb);
}

/**
 * The system Open dialog (ctx.sdk.dialog): a path, paths, or null. `filesAndDirectories`: files
 * and folders in one picker where the system has one (macOS); a Core without it opens the file
 * picker.
 */
export async function openDialog(opts: { multiple?: boolean; directory?: boolean; filesAndDirectories?: boolean; filters?: Array<{ name: string; extensions: string[] }>; title?: string }): Promise<string | string[] | null> {
  const dialog = docsCtx().sdk.dialog;
  if (!dialog) return null;
  return dialog.openFile({ multiple: opts.multiple, directory: opts.directory, filesAndDirectories: opts.filesAndDirectories, filters: opts.filters });
}

type DragDropEvent =
  | { type: "over"; paths?: string[]; position: { x: number; y: number } }
  | { type: "drop"; paths: string[]; position: { x: number; y: number } }
  | { type: "leave" }
  | { type: "error"; error: unknown };

/**
 * The webview's file drag-and-drop, from the frame: `over` / `leave` from the page's own drag
 * events, `drop` from ctx.sdk.drops with the dropped paths (claimed once).
 */
export function getCurrentWebview() {
  return {
    onDragDropEvent(handler: (event: { payload: DragDropEvent }) => void): Promise<() => void> {
      const ctx = docsCtx();
      let last = { x: 0, y: 0 };
      const over = (e: DragEvent) => {
        if (!e.dataTransfer?.types?.includes("Files")) return;
        e.preventDefault();
        last = { x: e.clientX, y: e.clientY };
        handler({ payload: { type: "over", position: last } });
      };
      const leave = (e: DragEvent) => {
        if (e.relatedTarget === null) handler({ payload: { type: "leave" } });
      };
      window.addEventListener("dragover", over);
      window.addEventListener("dragleave", leave);
      const off = ctx.sdk.drops?.on(async (drop) => {
        let paths: string[];
        try {
          const claimed = await ctx.sdk.localFiles?.claimDrop(drop.receiptId);
          paths = [...(claimed?.files ?? []), ...(claimed?.directories ?? [])];
        } catch (error) {
          handler({ payload: { type: "error", error } });
          return;
        }
        handler({ payload: { type: "drop", paths, position: last } });
      });
      return Promise.resolve(() => {
        window.removeEventListener("dragover", over);
        window.removeEventListener("dragleave", leave);
        off?.();
      });
    },
  };
}

/** Drag files of this folder out of the app. */
export async function startDrag(paths: string[]): Promise<void> {
  await docsCtx().sdk.drag?.start(paths);
}

/**
 * Copy files into a folder of this Docs Resource. Files already inside it are copied by the
 * Docs backend (`copyFiles`); files from outside (a drop, a dialog, the clipboard) are copied
 * by Core (ctx.sdk.localFiles.copyInto) and then given portable names (`settleImported`).
 */
export async function importFiles(
  copyInside: (paths: string[], dest: string, base: string) => Promise<string[]>,
  paths: string[],
  dest: string,
  base: string,
): Promise<string[]> {
  if (isReadOnly()) throw new ReadOnlyError();
  const norm = (p: string) => p.replace(/\\/g, "/");
  const root = norm(base).replace(/\/+$/, "") + "/";
  const inside = paths.filter((p) => norm(p).startsWith(root));
  const outside = paths.filter((p) => !norm(p).startsWith(root));
  const created: string[] = [];
  if (inside.length > 0) created.push(...(await copyInside(inside, dest, base)));
  if (outside.length > 0) {
    const copied = (await docsCtx().sdk.localFiles?.copyInto(outside, dest).catch((error: unknown) => { throw presentable(error); })) ?? [];
    const settled = await callMethod<string[]>("@rightplace/docs.settleImported", { paths: copied, basePath: base });
    created.push(...settled);
  }
  return created;
}

/** Agent methods answered by the open page (ctx.sdk.methodTarget). */
export async function registerMethodTarget(
  methods: string[],
  handler: (method: string, params: unknown) => unknown | Promise<unknown>,
): Promise<() => void> {
  const api = docsCtx().sdk.methodTarget;
  if (!api) return () => {};
  return api.register(methods, handler);
}

/**
 * The page's Open dialog for one file to read as text (a CSV to import): the file comes back as
 * a blob with its name, as the former browser tab got it (backend `openTextFile`).
 */
export async function hostDialogOpen(opts: { filters?: Array<{ name: string; extensions: string[] }>; multiple?: boolean }): Promise<{ path?: string; blob?: Blob; filename?: string }> {
  const picked = await callMethod<{ name?: string; content?: string } | null>("@rightplace/docs.openTextFile", { filters: opts.filters });
  if (!picked) return {};
  return { blob: new Blob([picked.content ?? ""], { type: "text/plain" }), filename: picked.name };
}

/**
 * The page's Save dialog. With a `payload` the text is written where the user chooses (backend
 * `saveTextAs`); without one there is nothing to save to a path, as in the former browser tab.
 */
export async function hostDialogSave(opts: { defaultPath?: string; filters?: Array<{ name: string; extensions: string[] }>; payload?: Blob | string }): Promise<{ path?: string; filename?: string }> {
  if (opts.payload === undefined) return {};
  const text = typeof opts.payload === "string" ? opts.payload : await opts.payload.text();
  const saved = await callMethod<{ name?: string; path?: string } | null>("@rightplace/docs.saveTextAs", {
    text,
    defaultFileName: opts.defaultPath,
    filters: opts.filters ?? [{ name: "CSV Files", extensions: ["csv"] }],
  });
  if (!saved) return {};
  return { filename: saved.name, path: saved.path };
}
