// Adapter contract for the docs bundle. UI imports `DocsDataSource`; the
// HostHookAdapter routes every method through `ctx.hooks.<verb>`.
import type { DataItem, DataSource } from "@rightplace/applet-sdk/v2";

/** Error-display option understood by current hosts and ignored by older ones. */
export interface DocsReadOptions {
  errorPresentation?: "caller";
}

export interface BacklinkEntry {
  sourceResourceId: string;
  sourceFile: string;
  line: number;
  snippet: string;
}

export interface DocLink {
  sourceResourceId: string;
  sourceFile: string;
  target: string;
  anchor: string | null;
  line: number;
}

export interface TagFileRef {
  resourceId: string;
  file: string;
}

export interface TagEntry {
  tag: string;
  count: number;
  files: TagFileRef[];
}

export interface NoteEntry {
  /** Path under the Docs root, with `.md`. */
  rel: string;
  /** The file name without `.md`. */
  name: string;
  folder: string;
}

export interface TemplateEntry {
  name: string;
  fileName: string;
}

export interface FileReadResult {
  content: string;
}

export interface FileEntry {
  id: string;
  name: string;
  type: "file" | "folder";
  children?: FileEntry[];
  size?: number;
  modifiedAt?: number;
  metadata?: unknown;
}

export interface NoteGraph {
  nodes: { id: string; name: string }[];
  links: { from: string; to: string; references: number; embeds: number }[];
}

export interface DocsDataSource {
  getLinkGraph(args: { projectId: string; folderPath: string }): Promise<NoteGraph>;
  // ── Docs index ──────────────────────────────────────────────────────────
  scanLinks(args: { projectId: string; folderPath: string }): Promise<DocLink[]>;
  getBacklinks(args: { projectId: string; fileName: string }): Promise<BacklinkEntry[]>;
  getTags(args: { projectId: string }): Promise<TagEntry[]>;
  listTemplates(args: { folderPath: string }): Promise<TemplateEntry[]>;
  getTemplate(args: {
    folderPath: string;
    templateName: string;
    projectName?: string;
  }): Promise<string>;
  getUnlinkedMentions(args: {
    projectId: string;
    folderPath: string;
    fileName: string;
  }): Promise<BacklinkEntry[]>;
  /** Every Markdown note of the Docs folder, from the per-device link index. */
  listNotes(args: { projectId: string; folderPath?: string; linkSource?: string; query?: string }): Promise<NoteEntry[]>;
  /** Deletes the link index and builds it again from the files. */
  rebuildLinkIndex(args: { projectId: string; folderPath: string }): Promise<{ files: number; links: number; tags: number }>;

  // ── Filesystem ──────────────────────────────────────────────────────────
  listEntries(args: {
    path: string;
    basePath: string;
    depth?: number;
    foldersOnly?: boolean;
  }, options?: DocsReadOptions): Promise<FileEntry[]>;
  readFile(args: { path: string; basePath: string }, options?: DocsReadOptions): Promise<FileReadResult>;
  readFileBase64(args: { path: string; basePath: string }): Promise<string>;
  writeFile(args: {
    path: string;
    basePath: string;
    content: string;
    __rpExpectedContent?: string;
    expectedSha256?: string;
    overwrite?: boolean;
  }): Promise<void>;
  writeBinary(args: { path: string; basePath: string; data: number[]; expectedSha256?: string }): Promise<void>;
  writeNewBinary(args: { path: string; basePath: string; data: number[] }): Promise<string>;
  /** One Spreadsheet engine command on a `.csv` file (restored Spreadsheet). */
  runSheetCommand(args: {
    path: string;
    basePath: string;
    command: string;
    args?: Record<string, unknown>;
    title?: string;
    keepLayout?: boolean;
  }, options?: DocsReadOptions): Promise<{ result: unknown; csvChanged: boolean }>;
  /** Download a URL into a temp file (Canvas image drops); returns its absolute path. */
  fetchRemoteToTemp(args: { url: string }): Promise<string>;
  /** OOM-safe binary write — bytes as a single base64 string, not a per-byte array. */
  writeBase64(args: { path: string; basePath: string; base64: string }): Promise<void>;
  createDocument(args: { path: string; basePath: string; kind: string }): Promise<void>;
  /** A new Markdown file from items handed over by another Applet; the first free name is used. */
  createFromData(args: { basePath: string; folder: string; items: DataItem[]; source?: DataSource }): Promise<{ path: string }>;
  createFile(args: { path: string; basePath: string }): Promise<void>;
  createFolder(args: { path: string; basePath: string }): Promise<void>;
  trash(args: { path: string; basePath: string }): Promise<void>;
  rename(args: { oldPath: string; newPath: string; basePath: string }): Promise<void>;
  copyFiles(args: {
    sourcePaths: string[];
    destDir: string;
    basePath: string;
  }): Promise<string[]>;
  moveFiles(args: {
    sourcePaths: string[];
    destDir: string;
    basePath: string;
  }): Promise<string[]>;
  gitIgnoredPaths(args: { path: string; basePath: string }): Promise<string[]>;

  // ── Clipboard ───────────────────────────────────────────────────────────
  clipboardCopyFiles(args: { paths: string[] }): Promise<void>;
  clipboardReadFiles(): Promise<string[]>;

  // ── Notifications / events ──────────────────────────────────────────────
  notifyResourceContentChanged(args: { resourceId: string }): Promise<void>;

  // ── Publish ─────────────────────────────────────────────────────────────
  publishCreateSite(args: {
    projectId: string;
    hostname: string;
    kind: string;
  }): Promise<void>;
  publishDeleteSite(args: { hostname: string }): Promise<void>;
  publishSetAcl(args: {
    projectId: string;
    rows: Array<{
      path: string;
      mode: string;
      password?: string;
      handlerKind?: string;
    }>;
  }): Promise<void>;
  publishGetAcl(args: { projectId: string }): Promise<
    Array<{
      path: string;
      mode: string;
      password?: string;
      handlerKind?: string;
    }>
  >;
}
