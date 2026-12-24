// HostHookAdapter — Option B implementation of DocsDataSource.
// Every method is a thin pass-through to `ctx.hooks["<namespace.verb>"](args)`.
// Hook names mirror the bundle's `applet.json::hooks.fromHost[]`.
//
// Use full names (bracket access) — the SDK proxy detects ambiguous verbs
// (e.g. `copyFiles` is shared by `fs.copyFiles` and `clipboard.copyFiles`)
// and throws HOOK_AMBIGUOUS at the dot-access path. Bracket access with the
// full name is unambiguous.

import type { AppletCtx } from "@rightplace/applet-sdk/v2";

import type {
  BacklinkEntry,
  DocLink,
  DocsDataSource,
  DocsReadOptions,
  FileEntry,
  FileReadResult,
  NoteEntry,
  NoteGraph,
  TagEntry,
  TemplateEntry,
} from "./types.js";
import { guardWrites, isReadOnlyRefusal } from "../lib/read-only.js";

type HookFn = (args: Record<string, unknown>, options?: DocsReadOptions) => Promise<unknown>;

export class HostHookAdapter implements DocsDataSource {
  private h: Record<string, HookFn>;

  constructor(ctx: AppletCtx) {
    // After the 2026-04 hook→method rename the host exposes the proxy as
    // `ctx.methods`. Older trusted-tier mounts may still attach `ctx.hooks`
    // as an alias — fall through to it so the adapter keeps working during
    // staged rollouts. If neither exists, scream loudly so the empty
    // sidebar (silent `undefined["@rightplace/docs.listEntries"]` TypeErrors swallowed by
    // FileNavigator's async path) is traceable.
    const ctxAny = ctx as unknown as {
      hooks?: Record<string, HookFn>;
      methods?: Record<string, HookFn>;
    };
    const proxy = ctxAny.methods ?? ctxAny.hooks;
    if (!proxy) {
      console.error(
        "[docs-editor/HostHookAdapter] ctx.methods AND ctx.hooks both undefined — adapter calls will fail. ctx keys:",
        Object.keys(ctx as object),
      );
    } else {
      console.debug(
        "[docs-editor/HostHookAdapter] bound to",
        ctxAny.methods ? "ctx.methods" : "ctx.hooks (legacy alias)",
      );
    }
    this.h = guardWrites((proxy ?? {}) as Record<string, HookFn>);
  }

  private invoke<T>(name: string, args: Record<string, unknown>, options?: DocsReadOptions): Promise<T> {
    const fn = this.h[name];
    if (typeof fn !== "function") {
      console.error(
        `[docs-editor/HostHookAdapter] hook "${name}" not on proxy. Available keys (sample):`,
        Object.keys(this.h).slice(0, 20),
      );
      return Promise.reject(
        new Error(`docs-editor: host method "${name}" not registered`),
      );
    }
    return Promise.resolve(options ? fn(args, options) : fn(args)).then((res) => res as T).catch((err) => {
      // A Viewer's late save (a timer, a closing sheet) is refused as expected.
      if (!isReadOnlyRefusal(err)) console.error(`[docs-editor/HostHookAdapter] "${name}" failed`, err);
      throw err;
    });
  }

  // ── Docs index ────────────────────────────────────────────────────────
  scanLinks(args: { projectId: string; folderPath: string }) {
    return this.invoke<DocLink[]>("@rightplace/docs.scanLinks", args);
  }
  getBacklinks(args: { projectId: string; fileName: string }) {
    return this.invoke<BacklinkEntry[]>("@rightplace/docs.getBacklinks", args);
  }
  getTags(args: { projectId: string }) {
    return this.invoke<TagEntry[]>("@rightplace/docs.getTags", args);
  }
  listTemplates(args: { folderPath: string }) {
    return this.invoke<TemplateEntry[]>("@rightplace/docs.listTemplates", args);
  }
  getTemplate(args: { folderPath: string; templateName: string; projectName?: string }) {
    return this.invoke<string>("@rightplace/docs.getTemplate", args);
  }
  getUnlinkedMentions(args: { projectId: string; folderPath: string; fileName: string }) {
    return this.invoke<BacklinkEntry[]>("@rightplace/docs.getUnlinkedMentions", args);
  }
  getLinkGraph(args: { projectId: string; folderPath: string }) {
    return this.invoke<NoteGraph>("@rightplace/docs.getLinkGraph", args);
  }
  listNotes(args: { projectId: string; folderPath?: string; linkSource?: string; query?: string }) {
    return this.invoke<NoteEntry[]>("@rightplace/docs.listNotes", args);
  }
  rebuildLinkIndex(args: { projectId: string; folderPath: string }) {
    return this.invoke<{ files: number; links: number; tags: number }>("@rightplace/docs.rebuildLinkIndex", args);
  }

  // ── Filesystem ────────────────────────────────────────────────────────
  listEntries(args: { path: string; basePath: string; depth?: number; foldersOnly?: boolean }, options?: DocsReadOptions) {
    return this.invoke<FileEntry[]>("@rightplace/docs.listEntries", args, options);
  }
  readFile(args: { path: string; basePath: string }, options?: DocsReadOptions) {
    return this.invoke<FileReadResult>("@rightplace/docs.readFile", args, options);
  }
  readFileBase64(args: { path: string; basePath: string }) {
    return this.invoke<string>("@rightplace/docs.readFileBase64", args);
  }
  writeFile(args: Parameters<DocsDataSource["writeFile"]>[0]) {
    return this.invoke<void>("@rightplace/docs.writeFile", args);
  }
  writeBinary(args: { path: string; basePath: string; data: number[] }) {
    return this.invoke<void>("@rightplace/docs.writeBinary", args);
  }
  writeNewBinary(args: { path: string; basePath: string; data: number[] }) {
    return this.invoke<string>("@rightplace/docs.writeNewBinary", args);
  }
  runSheetCommand(args: { path: string; basePath: string; command: string; args?: Record<string, unknown>; title?: string; keepLayout?: boolean }, options?: DocsReadOptions) {
    return this.invoke<{ result: unknown; csvChanged: boolean }>("@rightplace/docs.runSheetCommand", args, options);
  }
  fetchRemoteToTemp(args: { url: string }) {
    return this.invoke<string>("@rightplace/docs.fetchRemoteToTemp", args);
  }
  writeBase64(args: { path: string; basePath: string; base64: string }) {
    return this.invoke<void>("@rightplace/docs.writeBase64", args);
  }
  createDocument(args: { path: string; basePath: string; kind: string }) {
    return this.invoke<void>("@rightplace/docs.createDocument", args);
  }
  createFromData(args: Parameters<DocsDataSource["createFromData"]>[0]) {
    return this.invoke<{ path: string }>("@rightplace/docs.createFromData", args);
  }
  createFile(args: { path: string; basePath: string }) {
    return this.invoke<void>("@rightplace/docs.createFile", args);
  }
  createFolder(args: { path: string; basePath: string }) {
    return this.invoke<void>("@rightplace/docs.createFolder", args);
  }
  trash(args: { path: string; basePath: string }) {
    return this.invoke<void>("@rightplace/docs.trash", args);
  }
  rename(args: { oldPath: string; newPath: string; basePath: string }) {
    return this.invoke<void>("@rightplace/docs.rename", args);
  }
  copyFiles(args: { sourcePaths: string[]; destDir: string; basePath: string }) {
    return this.invoke<string[]>("@rightplace/docs.copyFiles", args);
  }
  moveFiles(args: { sourcePaths: string[]; destDir: string; basePath: string }) {
    return this.invoke<string[]>("@rightplace/docs.moveFiles", args);
  }
  /** Best effort: a folder that is not a git repository, or a paired browser
   *  (git is not available there), answers with an error the caller turns into
   *  no marks. Such an error is expected, so it is not logged. */
  gitIgnoredPaths(args: { path: string; basePath: string }) {
    const fn = this.h["@rightplace/docs.gitIgnoredPaths"];
    if (typeof fn !== "function") return Promise.reject(new Error('docs-editor: host method "@rightplace/docs.gitIgnoredPaths" not registered'));
    return Promise.resolve(fn(args)).then((res) => res as string[]);
  }

  // ── Clipboard ─────────────────────────────────────────────────────────
  clipboardCopyFiles(args: { paths: string[] }) {
    return this.invoke<void>("@rightplace/docs.copyFilesToClipboard", args);
  }
  clipboardReadFiles() {
    return this.invoke<string[]>("@rightplace/docs.readFiles", {});
  }

  // ── Notify ────────────────────────────────────────────────────────────
  notifyResourceContentChanged(args: { resourceId: string }) {
    return this.invoke<void>("@rightplace/docs.resourceContentChanged", args);
  }

  // ── Publish ───────────────────────────────────────────────────────────
  publishCreateSite(args: { projectId: string; hostname: string; kind: string }) {
    return this.invoke<void>("@rightplace/docs.createSite", args);
  }
  publishDeleteSite(args: { hostname: string }) {
    return this.invoke<void>("@rightplace/docs.deleteSite", args);
  }
  publishSetAcl(args: Parameters<DocsDataSource["publishSetAcl"]>[0]) {
    return this.invoke<void>("@rightplace/docs.setAcl", args as unknown as Record<string, unknown>);
  }
  publishGetAcl(args: { projectId: string }) {
    return this.invoke<Awaited<ReturnType<DocsDataSource["publishGetAcl"]>>>(
      "@rightplace/docs.getAcl",
      args,
    );
  }
}
