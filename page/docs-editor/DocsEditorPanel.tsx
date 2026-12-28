import { DocLinkPicker, type LinkPickerRequest } from "./DocLinkPicker.js";
import LinkUrlDialog from "./components/LinkUrlDialog.js";
import { useState, useMemo, useCallback, useEffect, useLayoutEffect, useRef } from "react";
import { useSetAtom, useAtomValue } from "jotai";
import type { AppletCtx, AppletStateApi, DataItem, DataSource } from "@rightplace/applet-sdk/v2";
import {
  flushAppletUiState,
  getAppletUiPersistenceStatus,
  useBridgedAtom,
  useBridgedAtomEffect,
  useBridgedAtomSetter,
  useAppletVisibility,
  useAppletUiState,
} from "@rightplace/applet-sdk/v2";
import {
  expandedFoldersAtom,
  selectedFileAtom,
  navigatorWidthAtom,
  navigatorCollapsedAtom,
  openFilePathAtom,
  openFileIdAtom,
  showSourceAtom,
  sourcePanelWidthAtom,
  showGraphAtom,
  graphModeAtom,
  graphWidthAtom,
} from "./lib/state-atoms.js";
import { useResourceSync } from "./lib/use-resource-sync.js";
import { shouldRefreshDocsTree } from "./lib/resource-events.js";
import { LiveMarkdownEditor, type LiveMarkdownEditorRef } from "@rightplace/markdown-editor";
import { applyTableOp, type TableOp } from "@rightplace/markdown-editor";
import { linkAt } from "@rightplace/markdown-editor";
import { insertUrlLink, normalizeLinkUrl } from "./lib/link-url.js";
import { toMarkdownImageSrc } from "@rightplace/markdown-editor";
import { createEditorDocumentIdentity } from "@rightplace/markdown-editor";
import { captureLiveImageTarget, insertLiveNativeImageDrop as insertNativeImageDrop } from "@rightplace/markdown-editor";
import { findNodeById } from "@rightplace/file-navigator";
// Include the navigator implementation that owns the sidebar slots in the
// Applet bundle. Older Core UI import maps expose a tree without those slots.
import { FileNavigator } from "@rightplace/file-navigator";
import { sidebarNavigation } from "@rightplace/file-navigator";
import type { FileNode } from "@rightplace/file-navigator";
import { Button, ContextMenu, ResizeHandle, useResize, PromptTemplatesModal, ConfirmDialog, Modal, useToast } from "@rightplace/ui";
import { StockImagesPicker, buildAttribution, type NormalizedImage } from "@rightplace/stock-images-picker";
import type { ContextMenuState, ContextMenuItem, PromptTemplateDescriptor, PromptTemplateSkillRef } from "@rightplace/ui";
import { createFsHelpers } from "./lib/fs-source.js";
import { deleteDocsEntryAndNotify } from "./lib/deleteDocsEntryAndNotify.js";
import { isDocsFileUnavailable, isDocsSizeLimit, DOCS_TEXT_LIMIT_BYTES } from "./lib/docs-file-unavailable.js";
import { containsDocsPath, movedDocsPath, moveSelectedDocsEntries, selectedRoots } from "./lib/tree-file-operations.js";
import { DocsContentCache } from "./lib/docs-content-cache.js";
import { IMAGE_EXTENSIONS, isDocsMediaPath, isImagePath, listDocsMediaAssets, MEDIA_DIR, type DocsMediaAsset } from "./lib/docs-media.js";
import { BrowserDocsDraftStore, type BrowserDocsDraft } from "./lib/browser-drafts.js";
import { createFilteredFsSource } from "./lib/filtered-fs-source.js";
import { SOURCE_FILE_EXTENSIONS, displayName, docsItemIcon, docsKind, docsRelativePath, docsSidebarItemStyle, docsSidebarRowStyle, renamedEntryName, sourceFileLanguage } from "./lib/docs-nav.js";
import { afterEdit, afterSave, loadedGuard, textToSave, type EditOrigin, type SaveGuard } from "./lib/save-guard.js";
import { resolveImageSrc } from "./lib/image-src.js";
import { concernsFile, dataChangeAction, externalChangeAction, isOutsideChange } from "./lib/external-change.js";
import { checkEntryName, collisionKey, nameProblemMessage, pathTooLong } from "./lib/file-name.js";
import { FileChangedError, FileUnavailableError, createGuardedWriter } from "./lib/guarded-write.js";
import { READ_ONLY_NOTICE, ReadOnlyError, isForeign, isReadOnly, isReadOnlyRefusal, useForeign, useReadOnly } from "./lib/read-only.js";
import { openFileStateKey, openPathOfKey, renameChangesKind, renamedKey } from "./lib/rename-follow.js";
import type { DocsSync } from "./lib/use-docs-sync.js";
import type { OpenPanelFlush } from "./lib/open-panel-flush.js";
import { NoteList } from "./lib/note-list.js";
import { contentWidthValue } from "./lib/content-width.js";
import { colWidthsKey } from "./sheet/lib/device-col-widths.js";
import { useContentWidth } from "./lib/use-content-width.js";
import { useMarkdownTextSize } from "./lib/markdown-text-size.js";
import { editorBackgroundColor, useEditorBackground } from "./lib/editor-background.js";
import { useIsLight } from "./canvas/lib/use-is-light.js";
import "./lib/docs-content-width.css";
import "./components/docs-tree-add.css";
import { appendRelated, planLinks, type Direction } from "./graph/related.js";
import { sha256Hex } from "./lib/guarded-write.js";
import DocsGraphView from "./graph/DocsGraphView.js";
import { DOCS_GOTO_KEY, DOCS_OPEN_FILE_KEY, type DocsGoto, type DocsOpenFile } from "./lib/linksWidgetBridge.js";
import type { LinkTargetItem } from "./lib/link-resolver.js";
import DocsInlineTitle, { type DocsInlineTitleHandle, type TitleCommitResult } from "./components/DocsInlineTitle.js";
import { splitFrontmatter } from "./lib/frontmatter.js";
import { findMarkdownWarning, type MarkdownNoteWarning } from "./lib/protected-note.js";
import { DOCS_FILE_EXTENSIONS, useDocsSidebarSearch } from "./components/DocsSidebarSearch.js";
import DocsRenameInput from "./components/DocsRenameInput.js";
import { useDocsFileTree } from "./lib/use-docs-file-tree.js";
import { copyContext, itemsContext } from "./lib/copy-context.js";
import { createClipboardHelpers } from "./lib/clipboard-files.js";
import { insertStockImage } from "./lib/stockImageInsert.js";
import type { DocsDataSource } from "./adapter/index.js";
import { convertFileSrc, getCurrentWebview, importFiles, listen, onAppletDataChanged, openDialog, revealItemInDir, startDrag } from "../host.js";
import {
  ChevronRight,
  Star,
  StarOff,
  FilePlus,
  FolderPlus,
  Plus,
  Pencil,
  Trash2,
  RefreshCw,
  Copy,
  Clipboard,
  ClipboardPaste,
  ExternalLink,
  SquareArrowOutUpRight,
  FileX,
  Code2,
    Check,
  Upload,
  Search,
  X,
  Network,
  Images,
  ImagePlus,
  Cloud,
  CloudOff,
  Wrench,
} from "lucide-react";
import { CopyContextIcon } from "./CopyContextIcon.js";
import { useIsTabActive, useTabProject, usePaneId, useTabId } from "./lib/pane-stubs.js";
import { pathBasename, pathDirname, pathJoin } from "./lib/path-utils.js";
import { useSlashCommandItems } from "./useSlashCommandItems.js";
import { usePaneActions } from "./lib/use-pane-actions.js";
import { type DocHeading, docEditorFocusAtom } from "./lib/outline-atoms.js";
import { PaneFooterPortal } from "./lib/PaneFooterPortal.js";
import { useMethodTarget } from "./lib/use-method-target.js";
import DocsImagePreview from "./components/DocsImagePreview.js";
import HtmlEditorPanel from "./HtmlEditorPanel.js";
import SourceFilePanel from "./SourceFilePanel.js";
import PdfDocPanel from "./pdf/PdfDocPanel.js";
import DocsCanvasHost from "./canvas/DocsCanvasHost.js";
import DocsSheetHost from "./sheet/DocsSheetHost.js";
import DbmlDocPanel from "./dbml/DbmlDocPanel.js";
import DocxDocPanel from "./docx/DocxDocPanel.js";
import ExcelDocPanel from "./excel/ExcelDocPanel.js";
import { getPreparedDocsUiEngine } from "./engine.js";
import NewDocumentDialog, { type DocumentKind } from "./components/NewDocumentDialog.js";
import DocsMediaLibrary from "./components/DocsMediaLibrary.js";
import DocFindPopup from "./components/DocFindPopup.js";
import ReadOnlyLine from "./components/ReadOnlyLine.js";
import DocsSyncControl, { headerText, repairText, statusText, syncDot } from "./components/DocsSyncControl.js";
import { DocsAsideLine, DocsFolderStopped, DocsFolderTaken, DocsMassDelete, DocsRootUnavailable, DocsSyncBadge } from "./components/DocsSyncScreens.js";
import { useDocsSync } from "./lib/use-docs-sync.js";
import { HISTORY_UNREADABLE, fileBadge, statusView } from "./lib/docs-sync.js";
import { SYNC_STRINGS } from "./lib/sync-status-strings.js";
import { useHostSidebar, type BuildDocsSidebarModelInput, type DocsSidebarHandlers, type DocsSidebarSyncStatus } from "./nav/use-host-sidebar.js";
import { useDocsAgent } from "./agent/useDocsAgent";
import { useLiveMarkdown } from "./live/use-live-markdown.js";

import { atom } from "jotai";

// Stubs for host couplings dropped in the bundle port:
//   - sidebarViewModeAtom — host's sidebar mode (tabs / outline / graph);
//     bundle's editor only branches on this for one widget; const fallback.
//   - ICON_MAP — host's project-icon map; only used for the footer
//     breadcrumb which is stripped in the bundle's PaneFooterPortal.
//   - useLocation / NavHistory — react-router + cross-pane nav history;
//     the bundle owns its own URL state via ctx.
//   - logResourceActivity — host's activity log (appcache.db). Stub for v1.
interface SelectedFileInfo {
  id?: string;
  name?: string;
  type?: string;
  size?: number | null;
  modifiedAt?: number | null;
  ext?: string;
  fileUrl?: string;
}
const sidebarViewModeAtom = atom<string>("tabs");
const NavHistory = {
  push: (_entry: Record<string, unknown>) => {},
  back: () => {},
  forward: () => {},
  isSuppressed: () => false,
};
function logResourceActivity(
  _resourceId: string,
  _category: string,
  _action: string,
  _data: Record<string, unknown>,
): Promise<void> {
  return Promise.resolve();
}
const EMPTY_FAVORITES: string[] = [];
const ICON_MAP: Record<
  string,
  React.ComponentType<{
    size?: number;
    className?: string;
    style?: React.CSSProperties;
  }>
> = {};
function useLocation() {
  return { pathname: "", search: "", hash: "", state: null, key: "default" };
}

// Content cache (HTML + markdown) of this frame's Docs Resource (lib/docs-content-cache.ts).

/** This frame's content cache (one per page frame; a frame is one Docs Resource). */
let frameCache: DocsContentCache | null = null;
function frameContentCache(): DocsContentCache {
  frameCache ??= new DocsContentCache();
  return frameCache;
}

interface DocsEditorPanelProps {
  /** Bundle applet context — used for SDK calls (events, lifecycle). */
  ctx: AppletCtx;
  /** Per-mount applet state API created in `applets/docs/src/App.tsx`
   *  via `defineAppletState`. The whole panel reads/writes its persisted
   *  view state through this single API; one DB row per docs resource. */
  state: AppletStateApi;
  /** Adapter routing every host call through ctx.hooks.<verb>. */
  adapter: DocsDataSource;
  folderPath: string;
  sessionId?: string;
  /** Resource ID for hook target registration (docs resource). Optional for standalone tabs. */
  resourceId?: string;
  /** Pre-seed the file to open on mount (used by standalone docs tabs). */
  initialFilePath?: string | null;
  onFileOpen?: (filename: string, ext: string) => void;
  onDirtyChange?: (dirty: boolean) => void;
  onOpenInNewTab?: (filePath: string, filename: string, sessionState: Record<string, unknown>) => void;
  /** Applet-scope Prompt Templates — opened by the resource-header button.
   *  Whole-library orientation (identity + tools), no single doc body. When
   *  provided, publishes header availability. */
  appletPromptTemplates?: PromptTemplateDescriptor[];
  /** Item-scope Prompt Templates — opened by a doc's right-click "Get context"
   *  menu item. Scoped to the selected doc (path + body). */
  /** The docs applet's real skills, for suggestion-chip labels + validation. */
  promptSkills?: PromptTemplateSkillRef[];
  /** The docs applet's real tool names, for suggestion validation. */
  promptTools?: string[];
}

interface InlineInput {
  parentPath: string;
  type: "folder" | "rename";
  originalPath?: string;
  originalName?: string;
  isFolder?: boolean;
}

const CALLER_PRESENTS_ERROR = { errorPresentation: "caller" } as const;

function generateImageName(ext: string): string {
  const now = new Date();
  const ts = now.toISOString().replace(/[-:T]/g, "").replace(/\.\d+Z$/, "");
  return `img-${ts}.${ext}`;
}

/** A short reason for a failed save, from the method error's message. */
function saveFailureReason(error: unknown): string {
  const envelope = error as { message?: unknown; error?: { message?: unknown } } | null;
  const message = typeof envelope?.message === "string" ? envelope.message
    : typeof envelope?.error?.message === "string" ? envelope.error.message : String(error);
  const text = message.replace(/\s+/g, " ").trim();
  return text.length > 160 ? `${text.slice(0, 157)}...` : text || "the save failed";
}

/** The operation notice for a paste, drop or upload that did not happen. */
function failureNotice(what: string, error: unknown): string {
  return isReadOnlyRefusal(error) ? READ_ONLY_NOTICE : `${what}: ${saveFailureReason(error)}`;
}

function unresolveImageSrc(src: string, folderPath: string): string {
  const prefix = convertFileSrc(folderPath + "/");
  return toMarkdownImageSrc(src, prefix);
}

function imageMarkdownSrcToPath(src: string, folderPath: string): string | null {
  const raw = src.trim().replace(/^<|>$/g, "");
  if (!raw || /^(https?:|data:)/i.test(raw)) return null;
  let decoded = raw;
  try { decoded = decodeURIComponent(raw); } catch { /* Keep the raw path. */ }
  const absolute = decoded.startsWith("/")
    ? decoded
    : pathJoin(folderPath, ...decoded.split(/[\\/]/));
  return containsDocsPath(folderPath, absolute) ? absolute : null;
}

/** True for `.html` / `.htm` paths — routed to the HTML View/Edit panel
 *  instead of the Tiptap markdown editor. */
function isHtmlPath(path: string): boolean {
  return /\.html?$/i.test(path);
}

/** True for `.pdf` paths — routed to the PdfDocPanel (viewer + edit toolbar,
 *  folded in from the standalone PDF applet). */
function isPdfPath(path: string): boolean {
  return /\.pdf$/i.test(path);
}

/** True for `.docx` paths — routed to the DocxDocPanel (docx-preview viewer +
 *  minimal in-place text editing; see docs/design/docx-reader/). */
function isDocxPath(path: string): boolean {
  return /\.docx$/i.test(path);
}

/** True for `.csv` paths — routed to the CsvDocPanel (editable spreadsheet grid
 *  over the shared SmartTable + csv-grid parser). */
function isCanvasPath(path: string): boolean { return /\.rpcanvas$/i.test(path); }

function isCsvPath(path: string): boolean {
  return /\.csv$/i.test(path);
}

/** Files another panel shows (canvas, sheet, PDF, HTML, image, source, ...) never load into the
 *  Markdown editor, so a deferred editor load must not be left pending for them: the stale mark
 *  kept an open canvas from being moved ("1 left in place") and the tab from closing cleanly. */
function opensInMarkdownEditor(path: string): boolean {
  return !(isImagePath(path) || sourceFileLanguage(path) || isHtmlPath(path) || isPdfPath(path) || isDocxPath(path)
    || isCanvasPath(path) || isCsvPath(path) || isDbmlPath(path) || isExcelPath(path));
}

/** True for `.dbml` paths — routed to the DbmlDocPanel (editable source + live
 *  React Flow ER diagram, parsed with @dbml/core). */
function isDbmlPath(path: string): boolean {
  return /\.dbml$/i.test(path);
}

/** True for Excel workbooks — routed to the ExcelDocPanel (read-only grid over
 *  the Rust calamine + presentation reader; see docs/design/excel/). */
function isExcelPath(path: string): boolean {
  return /\.(xlsx|xlsm|xlsb|xls|ods)$/i.test(path);
}

// ── Folder upload ───────────────────────────────────────────────────
// The upload button copies picked files / an entire folder tree into the
// docs resource, keeping document types AND images (recursive). Images
// import alongside the docs at the same relative location so markdown
// image links keep resolving — project images remain visible in the tree. Everything else in the picked folder is skipped.
const UPLOAD_EXTENSIONS = new Set([
  "md", "markdown", "html", "htm", "docx", "pdf", "csv", "dbml",
  ...SOURCE_FILE_EXTENSIONS.map((extension) => extension.slice(1)),
  // Excel workbooks — open read-only in the ExcelDocPanel (see isExcelPath).
  "xlsx", "xlsm", "xlsb", "xls", "ods",
]);

/** Phantom (in-flight upload) tree row. Rendered greyed-out + disabled with a
 *  progress bar until the copy finishes, then removed. */
interface UploadPhantom {
  id: string;
  name: string;
  total: number;
  copied: number;
  error?: string;
}

const PHANTOM_ID_PREFIX = "__rp_upload__:";
/** How long a browser recovery-copy write may stay pending before its notice shows. */
const DRAFT_SAVING_NOTICE_DELAY_MS = 500;
/** As long as Core UI waits with its own line about a missing connection. */
const OFFLINE_SHOWN_AFTER_MS = 5_000;
function isPhantomNode(node: { id?: string }): boolean {
  return typeof node.id === "string" && node.id.startsWith(PHANTOM_ID_PREFIX);
}

export default function DocsEditorPanel({
  ctx,
  state,
  adapter,
  folderPath,
  sessionId,
  resourceId,
  initialFilePath,
  onFileOpen,
  onDirtyChange,
  onOpenInNewTab,
  appletPromptTemplates,
  promptSkills,
  promptTools,
}: DocsEditorPanelProps) {
  const appletVisibility = useAppletVisibility();
  // A Viewer reads, searches, copies and exports; every control that writes is left out below.
  const readOnly = useReadOnly();
  const foreign = useForeign();
  const preparedEngine = getPreparedDocsUiEngine(ctx);
  const PreparedHtmlEditorPanel = preparedEngine?.renderers.HtmlEditorPanel ?? HtmlEditorPanel;
  const PreparedPdfDocPanel = preparedEngine?.renderers.PdfDocPanel ?? PdfDocPanel;
  const PreparedDbmlDocPanel = preparedEngine?.renderers.DbmlDocPanel ?? DbmlDocPanel;
  const PreparedDocxDocPanel = preparedEngine?.renderers.DocxDocPanel ?? DocxDocPanel;
  const PreparedExcelDocPanel = preparedEngine?.renderers.ExcelDocPanel ?? ExcelDocPanel;
  console.log("[docs] DocsEditorPanel mounted, folderPath:", folderPath);
  // Per-resource HTML/markdown cache — slot registered in
  // `applets/docs/src/index.ts::defineApplet({ dataCache })`. Suspends
  // on first acquire (host wraps applet in <Suspense>); refcount held
  // until DocsEditorPanel unmounts, then 30-min idle TTL kicks in
  // before the cache is disposed.
  const contentCache = frameContentCache();
  const fs = useMemo(() => createFsHelpers(adapter), [adapter]);
  const clipboard = useMemo(() => createClipboardHelpers(adapter), [adapter]);
  const {
    createTauriFsSource,
    readFileContent,
    writeFileContent,
    writeNewBinaryFile,
    createFolder,
    deleteEntry,
    renameEntry,
    copyFiles: copyInside,
  } = fs;
  // Files from outside the folder (drops, dialogs, the clipboard) are imported by Core; files
  // inside it are copied by the Docs backend (host.ts importFiles).
  const copyFiles = useCallback(
    (paths: string[], dest: string, base: string) => importFiles(copyInside, paths, dest, base),
    [copyInside],
  );
  const { copyFilesToClipboard, readFilesFromClipboard } = clipboard;
  // sessionKey kept for downstream code that still treats it as a stable
  // identifier (logs, hook target registration, etc.).
  const sessionKey = sessionId ?? folderPath;

  // ── Persisted view state (single applet_state row, 5s debounce) ─
  // Atoms declared in `lib/state-atoms.ts`, wired into `defineAppletState`
  // up in `applets/docs/src/App.tsx`. Hooks below MUST live inside the
  // `<state.Provider>` JSX subtree (DocsPage renders us inside it).
  const selectedFile = state.useAtomValue(selectedFileAtom);
  const expandedFolders = state.useAtomValue(expandedFoldersAtom);
  const navWidth = state.useAtomValue(navigatorWidthAtom);
  const navCollapsed = state.useAtomValue(navigatorCollapsedAtom);
  const persistedOpenFilePath = state.useAtomValue(openFilePathAtom);
  const persistedOpenFileId = state.useAtomValue(openFileIdAtom);
  const showSource = state.useAtomValue(showSourceAtom);
  const showGraph = state.useAtomValue(showGraphAtom);
  const [hoveredWikiLink, setHoveredWikiLink] = useState<HTMLElement | null>(null);
  const graphMode = state.useAtomValue(graphModeAtom);
  const setGraphMode = state.useSetAtom(graphModeAtom);
  const graphWidth = state.useAtomValue(graphWidthAtom);
  const setGraphWidth = state.useSetAtom(graphWidthAtom);
  const persistedSourceWidth = state.useAtomValue(sourcePanelWidthAtom);

  const setSelectedFile = state.useSetAtom(selectedFileAtom);
  const setExpandedFoldersAtomRaw = state.useSetAtom(expandedFoldersAtom);
  const setNavWidth = state.useSetAtom(navigatorWidthAtom);
  const setNavCollapsed = state.useSetAtom(navigatorCollapsedAtom);
  const setPersistedOpenFilePath = state.useSetAtom(openFilePathAtom);
  const setPersistedOpenFileId = state.useSetAtom(openFileIdAtom);
  const setShowSource = state.useSetAtom(showSourceAtom);
  const setShowGraph = state.useSetAtom(showGraphAtom);
  const setPersistedSourceWidth = state.useSetAtom(sourcePanelWidthAtom);

  const setExpandedFolders = useCallback(
    (v: string[] | ((prev: string[]) => string[])) => {
      setExpandedFoldersAtomRaw((prev) =>
        typeof v === "function" ? (v as (p: string[]) => string[])(prev) : v,
      );
    },
    [setExpandedFoldersAtomRaw],
  );
  // File selection → widget panel atom (bridged to host via applet-atom bridge)
  const [, setSelectedFileInfo] = useBridgedAtom<SelectedFileInfo | null>("file.selected", null);

  // Project context — provides project ID for template commands
  const tabProject = useTabProject();
  const projectId = ctx.projectId ?? tabProject?.id;
  console.log("[docs] projectId:", projectId);

  // Wiki-link: prompt for target name (basic MVP — will be replaced with resource picker)
  // Defined early so it can be passed to useSlashCommandItems
  const handleWikiLinkCreate = useCallback(
    async (selection?: string): Promise<{ target: string; resourceId?: string } | null> => {
      const target = window.prompt("Link to doc:", selection || "");
      if (!target?.trim()) return null;
      return { target: target.trim() };
    },
    [],
  );

  // The live editor has `[[` autocomplete: the slash item types `[[` and the suggestions take over.
  const hostSuggestsLinks = true;
  const getSlashCommandItems = useSlashCommandItems(folderPath, handleWikiLinkCreate, hostSuggestsLinks);

  const [picker, setPicker] = useState<LinkPickerRequest | null>(null);
  const dismissPicker = useCallback(() => setPicker(null), []);
  const [linkUrlDialog, setLinkUrlDialog] = useState<{
    text: string;
    initialUrl: string;
    apply: (url: string) => void;
  } | null>(null);
  const [ctxMenu, setCtxMenu] = useState<ContextMenuState | null>(null);
  // Pending delete-confirmation target (file or folder from the tree).
  const [confirmDelete, setConfirmDelete] = useState<FileNode[] | null>(null);
  const [operationNotice, setOperationNotice] = useState<string | null>(null);
  const [treeMovePending, setTreeMovePending] = useState(false);
  const treeMoveInFlight = useRef(false);
  // In-flight folder uploads — each renders a phantom tree row with a progress
  // bar until its copy completes, then is removed.
  const [uploads, setUploads] = useState<UploadPhantom[]>([]);
  const uploadCounterRef = useRef(0);
  const docsRootRef = useRef<HTMLDivElement>(null);
  const fileSearchInput = useRef<HTMLInputElement>(null);
  const favoriteKey = "docs:favorites:" + (resourceId ?? folderPath);
  const [favorites, setFavorites] = useAppletUiState(ctx, favoriteKey, EMPTY_FAVORITES);
  const [favoritesCollapsed, setFavoritesCollapsed] = useAppletUiState(ctx, favoriteKey + ":collapsed", true);
  const favoritesRef = useRef(favorites);
  favoritesRef.current = favorites;
  const changeFavorites = useCallback((change: (paths: string[]) => string[]) => {
    const before = favoritesRef.current;
    const after = change(before);
    if (after === before) return;
    favoritesRef.current = after;
    setFavorites(after);
  }, [setFavorites]);
  const relocateFavorites = useCallback((moves: Parameters<typeof movedDocsPath>[1]) => {
    changeFavorites((paths) => {
      const moved = paths.map((path) => docsRelativePath(movedDocsPath(pathJoin(folderPath, path), moves), folderPath));
      return moved.some((path, i) => path !== paths[i]) ? [...new Set(moved)] : paths;
    });
  }, [changeFavorites, folderPath]);
  const [newDocumentFolder, setNewDocumentFolder] = useState<string | null>(null);
  const [inlineInput, setInlineInput] = useState<InlineInput | null>(null);
  const ctxPaneId = usePaneId();
  const ctxTabId = useTabId();
  const { splitPane, closeTab, closePane } = usePaneActions();
  const location = useLocation();
  const currentViewMode = useAtomValue(sidebarViewModeAtom);

  const [openFileRef] = useState(() =>
    createEditorDocumentIdentity(persistedOpenFilePath ?? initialFilePath ?? null),
  );
  useLayoutEffect(() => () => openFileRef.invalidate(), [openFileRef, folderPath, resourceId]);
  // Keep openFileRef in sync when useViewState loads from cache.db
  useEffect(() => {
    if (persistedOpenFilePath && !openFileRef.current) {
      openFileRef.current = persistedOpenFilePath;
    }
  }, [persistedOpenFilePath]);
  const [openFileName, setOpenFileName] = useState<string | null>(null);
  const [isDirty, setIsDirty] = useState(false);
  // Mirror isDirty into a ref so useMethodTarget's stable handlers can read it
  // without re-registering on every render (React Compiler compatibility).
  const isDirtyRef = useRef<boolean>(false);
  useEffect(() => { isDirtyRef.current = isDirty; }, [isDirty]);
  const unsafeHistoryRef = useRef(false);
  const pendingFileOperationsRef = useRef(0);
  const autoSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const editRevisionRef = useRef(0);
  const saveProblemRef = useRef<string | null>(null);
  const [saveProblem, setSaveProblem] = useState<string | null>(null);
  const [copyProblem, setCopyProblem] = useState<string | null>(null);
  const [recoveryPath, setRecoveryPath] = useState<string | null>(null);
  const browserMode = Boolean((window as unknown as { __rp?: { appletBrowserMode?: boolean } }).__rp?.appletBrowserMode);
  const draftScope = (window as unknown as { __rp_bootstrap?: { docsDraftScope?: unknown } }).__rp_bootstrap?.docsDraftScope;
  const draftStore = useMemo(() =>
    browserMode && resourceId && typeof draftScope === "string" && /^[a-f0-9]{64}$/.test(draftScope)
      && typeof crypto.randomUUID === "function"
      ? new BrowserDocsDraftStore(draftScope, resourceId) : null,
  [browserMode, resourceId, draftScope]);
  const [recoverableDrafts, setRecoverableDrafts] = useState<BrowserDocsDraft[]>([]);
  const [draftStorageUnavailable, setDraftStorageUnavailable] = useState(false);
  // A recovery copy is written on every edit and usually settles within a
  // few milliseconds. The notice appears only when a write is still pending
  // after DRAFT_SAVING_NOTICE_DELAY_MS, so ordinary typing shows nothing.
  const [draftSaving, setDraftSaving] = useState(false);
  const draftWriteRevisionRef = useRef(0);
  const draftSettledRevisionRef = useRef(0);
  const draftSavingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (draftSavingTimerRef.current) clearTimeout(draftSavingTimerRef.current);
  }, []);
  const clearSavedDraft = useCallback((filePath: string, content: string) => {
    if (draftStore) void draftStore.clearSaved(filePath, content).catch(() => setDraftStorageUnavailable(true));
  }, [draftStore]);
  const reportSubviewDirty = useCallback((dirty: boolean) => {
    if (dirty) unsafeHistoryRef.current = true;
    isDirtyRef.current = dirty;
    setIsDirty(dirty);
    onDirtyChange?.(dirty);
    ctx.viewActivity?.notifyExitStateChanged?.();
  }, [ctx.viewActivity, onDirtyChange]);
  const protectUnsavedFile = useCallback((filePath: string, message: string) => {
    if (openFileRef.current !== filePath) return;
    saveProblemRef.current = filePath;
    if (browserMode) window.dispatchEvent(new CustomEvent("rp:docs-quarantine-path", { detail: { path: filePath } }));
    setSaveProblem(message);
    if (autoSaveTimerRef.current) {
      clearTimeout(autoSaveTimerRef.current);
      autoSaveTimerRef.current = null;
    }
    reportSubviewDirty(true);
  }, [browserMode, reportSubviewDirty]);
  const blockUnsafeFileChange = useCallback((target?: string): boolean => {
    if (!browserMode || !openFileRef.current) return false;
    if (!saveProblemRef.current && !isDirtyRef.current && !autoSaveTimerRef.current && pendingFileOperationsRef.current === 0) return false;
    setCopyProblem(target === openFileRef.current
      ? "Your current edits have not been confirmed yet."
      : "Wait for the current save or copy your edits before opening another file.");
    return true;
  }, [browserMode]);

  useEffect(() => {
    if (!browserMode) return;
    const onSaveProblem = (event: Event) => {
      const filePath = (event as CustomEvent<{ path?: unknown }>).detail?.path;
      if (typeof filePath === "string") protectUnsavedFile(filePath, "The save could not be confirmed. Your edits are still here.");
    };
    const onSaveRejected = (event: Event) => {
      const detail = (event as CustomEvent<{ path?: unknown; cause?: unknown }>).detail;
      if (typeof detail?.path !== "string") return;
      setRecoveryPath(null);
      protectUnsavedFile(detail.path, detail.cause === "conflict"
        ? "This document changed elsewhere, so your save was not applied. Your edits are still here."
        : "Your save was not applied. Your edits are still here.");
    };
    const onExternalConflict = () => {
      const filePath = openFileRef.current;
      if (filePath) protectUnsavedFile(filePath, "This document changed elsewhere. Your edits are still here.");
    };
    const onSaveCheck = (event: Event) => {
      const detail = (event as CustomEvent<{ path?: unknown; state?: unknown }>).detail;
      if (detail?.path !== openFileRef.current) return;
      if (detail.state === "committed" || detail.state === "rejected") setRecoveryPath(null);
      setCopyProblem(detail.state === "committed"
        ? "The last submitted save was confirmed. Copy any newer edits before reopening."
        : detail.state === "rejected"
          ? "The last save was not applied. Copy your edits, then reopen the file to see its current version."
          : "The last save is still unconfirmed. Check the file and copy any edits before leaving.");
    };
    const onRecoveryAvailable = (event: Event) => {
      const path = (event as CustomEvent<{ path?: unknown }>).detail?.path;
      if (typeof path === "string" && path === openFileRef.current) setRecoveryPath(path);
    };
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (!isDirtyRef.current && !saveProblemRef.current && pendingFileOperationsRef.current === 0) return;
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("rp:docs-save-problem", onSaveProblem);
    window.addEventListener("rp:docs-save-rejected", onSaveRejected);
    window.addEventListener("rp:docs-external-conflict", onExternalConflict);
    window.addEventListener("rp:docs-save-check-result", onSaveCheck);
    window.addEventListener("rp:docs-recovery-available", onRecoveryAvailable);
    window.addEventListener("beforeunload", beforeUnload);
    return () => {
      window.removeEventListener("rp:docs-save-problem", onSaveProblem);
      window.removeEventListener("rp:docs-save-rejected", onSaveRejected);
      window.removeEventListener("rp:docs-external-conflict", onExternalConflict);
      window.removeEventListener("rp:docs-save-check-result", onSaveCheck);
      window.removeEventListener("rp:docs-recovery-available", onRecoveryAvailable);
      window.removeEventListener("beforeunload", beforeUnload);
    };
  }, [browserMode, protectUnsavedFile]);
  const runTrackedFileOperation = useCallback(async <T,>(operation: () => Promise<T>): Promise<T> => {
    pendingFileOperationsRef.current += 1;
    ctx.viewActivity?.notifyExitStateChanged?.();
    try {
      return await operation();
    } finally {
      pendingFileOperationsRef.current = Math.max(0, pendingFileOperationsRef.current - 1);
      ctx.viewActivity?.notifyExitStateChanged?.();
    }
  }, [ctx.viewActivity]);
  const [isFileLoaded, setIsFileLoaded] = useState(false);
  const [fileError, setFileError] = useState<string | null>(null);
  // The file whose read was refused for its size (shown instead of "Unable to read file").
  const [fileTooLarge, setFileTooLarge] = useState<string | null>(null);
  const savedMarkdownRef = useRef<string>("");
  // Decides when a save may write and which text it writes (lib/save-guard.ts): an unedited note is
  // never rewritten from the visual editor's normalized text, and Source panel text is written verbatim.
  const guardRef = useRef<SaveGuard>(loadedGuard("", null));
  const [warningEntry, setWarningEntry] = useState<{ path: string; warning: MarkdownNoteWarning } | null>(null);
  const noteWarning = warningEntry?.path === openFileRef.current ? warningEntry?.warning : undefined;
  const [reviewSourceFile, setReviewSourceFile] = useState<string | null>(null);
  const reviewingSource = noteWarning !== undefined && reviewSourceFile === openFileRef.current;
  const sourcePanelOpen = showSource || reviewingSource;
  useEffect(() => {
    setReviewSourceFile((path) => path === persistedOpenFilePath ? path : null);
  }, [persistedOpenFilePath]);
  const updateNoteWarning = useCallback((text: string, normalized: string | null) => {
    const path = openFileRef.current;
    const warning = findMarkdownWarning(text, normalized);
    setWarningEntry(path && warning ? { path, warning } : null);
  }, [openFileRef]);
  // The visual editor never sees a note's frontmatter: it is cut off on the way in and put back,
  // byte for byte, in front of whatever the editor writes (lib/frontmatter.ts).
  const frontmatterRef = useRef("");
  const setNoteContent = useCallback((full: string) => {
    const { prefix, body } = splitFrontmatter(full);
    frontmatterRef.current = prefix;
    editorRef.current?.setContent(body);
  }, []);
  const readNoteText = useCallback(() => frontmatterRef.current + (editorRef.current?.getMarkdown() ?? ""), []);
  const markLoaded = useCallback((saved: string) => {
    // A desktop "changed elsewhere" notice belongs to the text that was loaded before.
    if (!browserMode) {
      saveProblemRef.current = null;
      setSaveProblem(null);
    }
    const normalized = editorRef.current?.getMarkdown() ?? null;
    guardRef.current = loadedGuard(saved, normalized);
    // The live editor edits the file text itself: nothing is normalized, so no note is protected.
    setWarningEntry(null);
  }, [browserMode]);
  // Bumped after every save so the Links panel reads the note's links again.
  const [linksRev, setLinksRev] = useState(0);
  const settleSave = useCallback((written: string) => {
    const normalized = editorRef.current?.getMarkdown() ?? null;
    const result = afterSave(guardRef.current, written, normalized);
    guardRef.current = result.guard;
    setLinksRev((n) => n + 1);
    if (!browserMode && !result.dirty) {
      saveProblemRef.current = null;
      setSaveProblem(null);
    }
    return result.dirty;
  }, [browserMode]);
  const isLoadingFileRef = useRef(false);
  const editorRef = useRef<LiveMarkdownEditorRef>(null);
  // The other people who have this note open: their carets and selections, and one text with them.
  // While `sharedNotes.managed(path)` is true the shared session saves the note and takes in what
  // changes on the disk; the autosave, reloads and "changed elsewhere" below are for one person.
  const liveMarkdown = useLiveMarkdown();
  const sharedNotes = liveMarkdown.notes;
  const lastSyncedChangeAt = useRef(-Infinity);
  const inlineTitleRef = useRef<DocsInlineTitleHandle>(null);
  const pendingNewMarkdownFocus = useRef<(() => boolean) | null>(null);
  const previousEditorPath = useRef(persistedOpenFilePath);
  useLayoutEffect(() => {
    if (previousEditorPath.current === persistedOpenFilePath) return;
    previousEditorPath.current = persistedOpenFilePath;
    // The reused editor must release the old note's caret before painting the next note.
    editorRef.current?.blur();
  }, [persistedOpenFilePath]);
  const captureImageInsertionGuard = useCallback(() => {
    const isCurrent = openFileRef.capture();
    return () => isCurrent() && !isLoadingFileRef.current;
  }, [openFileRef]);
  const captureImageTarget = useCallback(
    () => captureLiveImageTarget(editorRef, captureImageInsertionGuard()),
    [captureImageInsertionGuard],
  );
  const [imageNotice, setImageNotice] = useState<string | null>(null);


  // Stats from editor
  const [wordCount, setWordCount] = useState(0);
  const [charCount, setCharCount] = useState(0);

  // ── Prompt Templates for the open doc ───────────────────────────
  // The host header's "Prompt templates" button opens PromptTemplatesModal,
  // which renders the applet-authored templates (prompts/*.md) with live
  // context. Availability + open are driven by the same bridged atoms the
  // header uses (internal identifier `targetContext.*`, user-facing label
  // "Prompt templates").
  const [promptOpen, setPromptOpen] = useState(false);
  const showToast = useToast();
  const hasAppletPrompts = (appletPromptTemplates?.length ?? 0) > 0;

  const promptBuiltins = useMemo<Record<string, string>>(() => {
    const route =
      typeof window !== "undefined" && window.location
        ? window.location.pathname + window.location.hash || "/"
        : "";
    return {
      "applet.id": "@rightplace/docs",
      "applet.name": "Docs",
      "project.id": projectId ?? "",
      "resource.id": resourceId ?? "",
      route,
    };
  }, [projectId, resourceId]);

  const esc = useCallback((s: string) => (s ?? "").replace(/`/g, "'").replace(/\r?\n/g, " ").trim(), []);

  // Applet-scope context — resource identity only, no doc body.
  const appletPromptContext = useCallback((): Record<string, string> => {
    return { basePath: esc(folderPath) };
  }, [folderPath, esc]);

  // Header button availability = whole-library (applet-scope) templates exist.
  const setTargetAvailable = useBridgedAtomSetter<boolean>("targetContext.available");
  useEffect(() => {
    setTargetAvailable(hasAppletPrompts);
    return () => setTargetAvailable(false);
  }, [setTargetAvailable, hasAppletPrompts]);
  useBridgedAtomEffect<{ ts: number } | null>("targetContext.open", (msg) => {
    if (msg && hasAppletPrompts) setPromptOpen(true);
  });

  // Outline panel
  const [, setDocHeadings] = useBridgedAtom<DocHeading[]>("outline.headings", []);
  const setDocEditorFocus = useSetAtom(docEditorFocusAtom);
  const [, setBridgedFolderPath] = useBridgedAtom<string | null>("folder.path", null);
  // showSource is read from persisted state above.
  const showSourceRef = useRef(false);
  useEffect(() => { showSourceRef.current = showSource; }, [showSource]);
  const [toolbarContainer, setToolbarContainer] = useState<HTMLDivElement | null>(null);
  // The editor draws its formatting buttons into the element it is given. A Viewer's never joins the page.
  const [unusedToolbar] = useState(() => document.createElement("div"));
  // useResize is uncontrolled past mount — seed it with the persisted
  // width and write back via onResizeEnd. After hydrate the atom may
  // diverge from useResize's internal size; sync once via the ref-tracked
  // effect below.
  const {
    size: sourcePanelWidth,
    setSize: setSourcePanelWidth,
    handleProps: sourceResizeProps,
  } = useResize({
    defaultSize: persistedSourceWidth,
    min: 250,
    max: 800,
    edge: "left",
    onResizeEnd: setPersistedSourceWidth,
  });
  const lastSyncedWidthRef = useRef(persistedSourceWidth);
  useEffect(() => {
    if (persistedSourceWidth !== lastSyncedWidthRef.current) {
      lastSyncedWidthRef.current = persistedSourceWidth;
      setSourcePanelWidth(persistedSourceWidth);
    }
  }, [persistedSourceWidth, setSourcePanelWidth]);

  // Only the root media library is managed by Docs. Project images are ordinary files.
  const baseSource = useMemo(
    () => createTauriFsSource(folderPath),
    [folderPath],
  );
  const source = useMemo(
    () =>
      createFilteredFsSource(baseSource, {
        extensions: DOCS_FILE_EXTENSIONS,
        exclude: [".rightplacedoc"],
        excludeRootFolders: [MEDIA_DIR],
      }),
    [baseSource],
  );
  const { data, loadingIds, loadChildren, reloadFolder, reloadExpanded, errors: treeErrors } =
    useDocsFileTree(source, folderPath);
  const rootFetchError = treeErrors.get("__roots__");

  // Drop target ref — written by FileNavigator when a folder is hovered during drag
  const dropTargetRef = useRef<string | null>(null);
  // Drag out from file tree to Finder / other panes
  const handleDragOut = useCallback(async (paths: string[]) => {
    try {
      await startDrag(paths);
    } catch (e) {
      console.error("Drag failed:", e);
    }
  }, []);

  // Tauri system file drop — images go to editor, others to folder tree
  const isTabActive = useIsTabActive();
  const [isDragOver, setIsDragOver] = useState(false);
  const folderPathRef = useRef(folderPath);
  folderPathRef.current = folderPath;
  const reloadFolderRef = useRef(reloadFolder);
  reloadFolderRef.current = reloadFolder;
  // Expanded-folder ids in a ref so the (once-registered) refresh listeners can
  // reload deep folders without re-subscribing on every expand/collapse.
  const expandedFoldersRef = useRef(expandedFolders);
  expandedFoldersRef.current = expandedFolders;
  // Set below, beside the content-change handling it shares.
  const checkOpenFileAfterDataChangeRef = useRef<() => void>(() => {});

  // Full refresh: reload the root AND every expanded folder's children, so a
  // change ANYWHERE in the tree (not just at the root) is reflected. Debounced
  // so bursts (a save that fires docs-changed + resource-updated, or focus +
  // visibility together) collapse into a single reload.
  const refreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [fileTreeRevision, setFileTreeRevision] = useState(0);
  const searchFileEntries = useCallback((args: Parameters<DocsDataSource["listEntries"]>[0]) => adapter.listEntries(args), [adapter]);
  const refreshTree = useCallback(() => {
    if (refreshTimerRef.current) clearTimeout(refreshTimerRef.current);
    refreshTimerRef.current = setTimeout(() => {
      setLinksRev((revision) => revision + 1);
      setFileTreeRevision((revision) => revision + 1);
      void reloadExpanded(folderPath, expandedFoldersRef.current);
    }, 250);
  }, [folderPath, reloadExpanded]);
  useEffect(() => {
    return () => {
      if (refreshTimerRef.current) clearTimeout(refreshTimerRef.current);
    };
  }, [refreshTree]);

  // Auto-refresh the file tree on external / background changes without needing
  // to reopen the applet. Layered so we don't depend on any single mechanism:
  //   1. `docs-changed` — the host's native dir-watcher (watches `rightplace/**`
  //      recursively via the `notify` crate) fires this on any CLI/MCP/git/manual
  //      change under a docs folder.
  //   2. `resource-updated` — other in-app surfaces (agent methods, other panes)
  //      emit this; we refresh when it targets this resource.
  //   3. window focus / tab re-activation / becoming visible — catches changes to
  //      folders the native watcher doesn't cover (e.g. an adopted EXTERNAL
  //      folder outside `rightplace/`) the moment the user returns.
  //   4. a gentle poll while the tab is active AND visible — the backstop that
  //      makes it behave like a true watch even for uncovered folders.
  //   5. `ctx.sdk.dataChanges` — Core's signal after any write method of this
  //      Applet on this Resource, including an agent's `rprp execute` (which
  //      emits neither 1 nor 2). The open note is checked in its own effect.
  useEffect(() => {
    if (appletVisibility !== "visible") return;
    const unlistenDocs = listen("docs-changed", () => refreshTree());
    const unlistenData = onAppletDataChanged(() => {
      refreshTree();
      checkOpenFileAfterDataChangeRef.current();
    });
    const unlistenRes = listen("resource-updated", (e) => {
      const payload = e.payload as {
        resourceId?: string;
        changeType?: "meta" | "content" | "created" | "deleted";
      } | null | undefined;
      // The parent page tears down on deletion. Do not queue a final tree read
      // against a folder the delete command is removing.
      if (shouldRefreshDocsTree(payload, resourceId)) refreshTree();
    });
    const onFocus = () => refreshTree();
    const onVisible = () => {
      if (document.visibilityState === "visible") refreshTree();
    };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      unlistenDocs.then((f) => f());
      unlistenRes.then((f) => f());
      unlistenData.then((f) => f()).catch(() => {});
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [appletVisibility, refreshTree, resourceId]);

  // Refresh when this tab becomes active again (e.g. returning to it).
  const isActiveView = isTabActive && appletVisibility === "visible";
  const wasActiveRef = useRef(isActiveView);
  useEffect(() => {
    if (isActiveView && !wasActiveRef.current) refreshTree();
    wasActiveRef.current = isActiveView;
  }, [isActiveView, refreshTree]);

  useLayoutEffect(() => {
    const isCurrent = pendingNewMarkdownFocus.current;
    if (!isCurrent) return;
    if (!isCurrent() || !isActiveView || fileError) {
      pendingNewMarkdownFocus.current = null;
      return;
    }
    // Let the creation dialog close and the loaded body become visible first.
    if (newDocumentFolder || !isFileLoaded) return;
    pendingNewMarkdownFocus.current = null;
    const editor = editorRef.current;
    if (editor?.view && !editor.view.state.readOnly && editor.isEmpty()) editor.focus();
  }, [persistedOpenFilePath, isActiveView, newDocumentFolder, isFileLoaded, fileError]);

  // Poll backstop — only while the tab is active AND the window is visible. To
  // avoid flicker (a blind reloadFolder would flash loading spinners every tick),
  // this computes a cheap signature of the root + expanded folders (names + size
  // + mtime) and only triggers a real refresh when that signature CHANGES. So on
  // a quiet folder it's a couple of listEntries every 5s and zero re-renders;
  // when something changes on disk, the tree updates within ~5s even for folders
  // the native watcher doesn't cover.
  const pollSigRef = useRef<string | null>(null);
  useEffect(() => {
    if (!isActiveView) return;
    let cancelled = false;
    const computeSig = async (): Promise<string> => {
      // Parents before children, and an expanded folder is listed only when
      // its parent's listing in this same tick still contains it: a deleted
      // or renamed folder must not be listed (each rejection is a toast).
      const expanded = expandedFoldersRef.current
        .filter((id) => id && id !== folderPath)
        .sort((a, b) => a.length - b.length);
      const dirs = [folderPath, ...expanded];
      const present = new Set<string>([folderPath]);
      const parts: string[] = [];
      for (const dir of dirs) {
        if (!present.has(dir)) continue;
        try {
          const entries = (await adapter.listEntries({ path: dir, basePath: folderPath, depth: 1 })) as Array<
            { id?: string; type?: string; name?: string; size?: number | null; modifiedAt?: number | string | null }
          >;
          for (const e of entries) {
            if (e?.type === "folder" && e.id) present.add(e.id);
            parts.push(`${dir}/${e?.name}:${e?.size ?? ""}:${e?.modifiedAt ?? ""}`);
          }
        } catch {
          /* folder gone / unreadable — ignore */
        }
      }
      return parts.sort().join("|");
    };
    const tick = async () => {
      if (document.visibilityState !== "visible") return;
      const sig = await computeSig();
      if (cancelled) return;
      if (pollSigRef.current !== null && sig !== pollSigRef.current) {
        refreshTree();
        // A program outside RightPlace may have written the open note: no event tells that. Whoever has it open
        // on another computer gets the change from here.
        checkOpenFileAfterDataChangeRef.current();
      }
      pollSigRef.current = sig;
    };
    void tick(); // seed the signature without refreshing
    const timer = setInterval(() => void tick(), 5000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [isActiveView, folderPath, adapter, refreshTree]);

  const htmlDropHandledAtRef = useRef(0);
  const selectedFileRef = useRef(selectedFile);
  selectedFileRef.current = selectedFile;

  // Sidebar-to-editor image drag: dragging an image file from the Docs file tree onto the
  // Markdown editor inserts it at the drop position.
  useEffect(() => {
    if (!isActiveView) return;
    let drag: { pointerId: number; paths: string[]; startX: number; startY: number; active: boolean } | null = null;
    const editorElAt = (x: number, y: number) =>
      document.elementFromPoint(x, y)?.closest<HTMLElement>(".comp-docs-live-editor") ?? null;

    const onPointerDown = (event: PointerEvent) => {
      if (event.button !== 0 || !event.isPrimary || event.altKey || event.ctrlKey) return;
      const target = event.target instanceof HTMLElement ? event.target : null;
      const row = target?.closest<HTMLElement>("[data-row-type='file'][data-row-id]");
      if (!row || !row.closest(".comp-file-navigator")) return;
      const rowId = row.dataset.rowId;
      if (!rowId) return;
      const selected = selectedFileRef.current;
      const candidatePaths = selected.includes(rowId) ? selected : [rowId];
      const imagePaths = candidatePaths.filter(isImagePath);
      if (imagePaths.length === 0) return;
      drag = { pointerId: event.pointerId, paths: imagePaths, startX: event.clientX, startY: event.clientY, active: false };
    };

    const onPointerMove = (event: PointerEvent) => {
      if (!drag || event.pointerId !== drag.pointerId) return;
      if (!drag.active) {
        if (Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) < 5) return;
        drag.active = true;
      }
      const overEditor = Boolean(editorRef.current?.view && !editorRef.current.view.state.readOnly && editorElAt(event.clientX, event.clientY));
      setIsDragOver(overEditor);
    };

    const onPointerEnd = (event: PointerEvent) => {
      if (!drag || event.pointerId !== drag.pointerId) return;
      const finished = drag;
      drag = null;
      if (!finished.active) return;
      setIsDragOver(false);
      if (event.type !== "pointerup" || event.button !== 0) return;
      const editor = editorRef.current;
      const view = editor?.view;
      if (!editor || !view || view.state.readOnly) return;
      if (!editorElAt(event.clientX, event.clientY)) return;
      const pos = view.posAtCoords({ x: event.clientX, y: event.clientY }) ?? view.state.doc.length;
      let cursor = pos;
      for (const path of finished.paths) {
        const url = convertFileSrc(path);
        if (!url) continue;
        editor.insertImageAt({ from: cursor, to: cursor }, url, "");
        cursor = view.state.selection.main.head;
      }
    };

    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("pointermove", onPointerMove, true);
    window.addEventListener("pointerup", onPointerEnd, true);
    window.addEventListener("pointercancel", onPointerEnd, true);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("pointermove", onPointerMove, true);
      window.removeEventListener("pointerup", onPointerEnd, true);
      window.removeEventListener("pointercancel", onPointerEnd, true);
    };
  }, [isActiveView]);

  useEffect(() => {
    if (!isActiveView) return;

    let cancelled = false;
    let unlisten: (() => void) | undefined;

    getCurrentWebview()
      .onDragDropEvent(async (event) => {
        // The drop is still taken (the page must not open the file), and nothing is made of it.
        if (cancelled || isReadOnly()) return;
        if (event.payload.type === "error") {
          setIsDragOver(false);
          setOperationNotice(failureNotice("Could not add the dropped files", event.payload.error));
        } else if (event.payload.type === "over") {
          setIsDragOver(true);
        } else if (event.payload.type === "drop") {
          setIsDragOver(false);
          const paths = event.payload.paths;
          if (paths.length === 0) return;

          // Always route images to media/ and insert into editor
          const imagePaths = paths.filter(isImagePath);
          const otherPaths = paths.filter((p) => !isImagePath(p));

          if (imagePaths.length > 0 && editorRef.current?.view) {
            // If the editor's own HTML5 drop handler already inserted this Finder drop, skip duplicating it.
            if (Date.now() - htmlDropHandledAtRef.current < 500) return;
            const view = editorRef.current.view;
            const pos = event.payload.position;
            if (pos && (pos.x > 0 || pos.y > 0)) {
              const dropPos = view.posAtCoords(pos);
              if (dropPos !== null) {
                view.dispatch({ selection: { anchor: dropPos } });
              }
            }
            const target = captureImageTarget();
            const root = folderPathRef.current;
            const mediaDir = pathJoin(root, MEDIA_DIR);
            const reportChanged = () => {
              if (!cancelled) setImageNotice("Document changed. Image was not inserted.");
            };
            setImageNotice(null);
            try {
              const result = await insertNativeImageDrop({
                target,
                paths: imagePaths,
                root,
                mediaDir,
                isCancelled: () => cancelled,
                createFolder,
                copyFiles,
                imageSrc: (path) => convertFileSrc(pathJoin(root, MEDIA_DIR, pathBasename(path))),
              });
              if (result === "changed") reportChanged();
              if (result === "partial" && !cancelled) {
                setImageNotice("Some images could not be inserted. Check the document before trying again.");
              }
            } catch (e) {
              console.error("Image insert failed:", e);
              if (cancelled) return;
              if (isReadOnlyRefusal(e)) setOperationNotice(READ_ONLY_NOTICE);
              else setImageNotice("Images could not be inserted. Check the document before trying again.");
            }
          }

          // Non-images: copy to hovered folder or docs root
          if (otherPaths.length > 0) {
            const target = dropTargetRef.current;
            const dest = (target != null && target !== "") ? target : folderPathRef.current;
            const sourceDir = otherPaths[0].substring(0, otherPaths[0].lastIndexOf("/"));
            if (sourceDir !== dest) {
              copyFiles(otherPaths, dest, folderPathRef.current)
                .then(() => reloadFolderRef.current(dest))
                .catch((e) => {
                  console.error("Drop copy failed:", e);
                  setOperationNotice(failureNotice("Could not add the dropped files", e));
                });
            }
          }
        } else if (event.payload.type === "leave") {
          setIsDragOver(false);
        }
      })
      .then((fn) => {
        if (cancelled) { fn(); } else { unlisten = fn; }
      });

    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [isActiveView, captureImageTarget]);

  // Scroll/cursor/selection persistence is handled by `MarkdownEditor`
  // itself via the `stateId` prop (see `useEditorViewStatePersistence`).

  // Save an image blob in the Docs media folder and return the asset URL.
  const saveImageToMedia = useCallback(
    async (blob: Blob, ext: string): Promise<string> => {
      const name = generateImageName(ext);
      const mediaDir = pathJoin(folderPath, MEDIA_DIR);
      const filePath = pathJoin(mediaDir, name);
      const buffer = await blob.arrayBuffer();
      const data = Array.from(new Uint8Array(buffer));
      const savedPath = await runTrackedFileOperation(async () => {
        try { await createFolder(mediaDir, folderPath); } catch { /* The media folder may already exist. */ }
        return writeNewBinaryFile(filePath, folderPath, data);
      });
      return convertFileSrc(pathJoin(folderPath, MEDIA_DIR, pathBasename(savedPath)));
    },
    [createFolder, folderPath, runTrackedFileOperation, writeNewBinaryFile],
  );

  const copyImagesToMedia = useCallback((sourcePaths: string[]) => {
    const mediaDir = pathJoin(folderPath, MEDIA_DIR);
    return runTrackedFileOperation(async () => {
      await createFolder(mediaDir, folderPath);
      return copyFiles(sourcePaths, mediaDir, folderPath);
    });
  }, [copyFiles, createFolder, folderPath, runTrackedFileOperation]);

  // ── Stock image insert (Stock Images picker) ─
  // Flow: .download (fires required provider tracking, returns direct URL)
  // → .fetchToTemp (temp file on disk; bytes never cross IPC as arrays)
  // → Core copies the temp file into media/ (this page and Docs' backend cannot read outside the folder)
  // → Tiptap setImage with attribution alt.
  const [stockPickerOpen, setStockPickerOpen] = useState(false);
  const [stockImportId, setStockImportId] = useState<string | null>(null);
  const stockTargetRef = useRef<ReturnType<typeof captureImageTarget> | null>(null);
  const stockPendingRef = useRef(false);
  useEffect(() => () => { stockTargetRef.current = null; }, []);
  const openStockPicker = useCallback(() => {
    const target = captureImageTarget();
    if (!target.isCurrent()) {
      setImageNotice("Document changed. Image was not inserted.");
      return;
    }
    setImageNotice(null);
    stockTargetRef.current = target;
    setStockPickerOpen(true);
  }, [captureImageTarget]);
  const closeStockPicker = useCallback(() => {
    stockTargetRef.current = null;
    setStockPickerOpen(false);
  }, []);
  // A framed page may call only its own methods: Docs' backend forwards the picker's
  // calls to @wiredwp.com/stock-images by the method's verb.
  const callStockImages = useCallback(
    (name: string, params: Record<string, unknown>) =>
      (ctx.methods as Record<string, (p: unknown) => Promise<unknown>>)["@rightplace/docs.callStockImages"]({
        method: name.slice(name.lastIndexOf(".") + 1),
        params,
      }),
    [ctx],
  );
  const handleStockPick = useCallback(
    async (image: NormalizedImage) => {
      if (stockPendingRef.current) return;
      const target = stockTargetRef.current;
      if (!target?.editor || !target.isCurrent()) {
        setImageNotice("Document changed. Image was not inserted.");
        closeStockPicker();
        return;
      }
      stockPendingRef.current = true;
      setStockImportId(`${image.provider}:${image.id}`);
      try {
        const result = await insertStockImage({
          target,
          image,
          isCancelled: () => stockTargetRef.current !== target,
          download: async (selected) => {
            const result = (await callStockImages("@wiredwp.com/stock-images.download", {
              provider: selected.provider,
              id: selected.id,
              url: selected.full,
              downloadLocation: selected.downloadLocation,
            })) as { url: string };
            return result.url;
          },
          fetchToTemp: async (url) => (await callStockImages("@wiredwp.com/stock-images.fetchToTemp", { url })) as string,
          importImage: async (path) => {
            const [copied] = await copyImagesToMedia([path]);
            if (!copied) throw new Error("The image could not be copied to the media folder");
            return convertFileSrc(copied);
          },
          attribution: buildAttribution,
        });
        if (result === "changed") {
          setImageNotice("Document changed. Image was not inserted.");
        } else if (result === "partial") {
          setImageNotice("Image could not be inserted. Check the document before trying again.");
        }
        if (result !== "cancelled") closeStockPicker();
      } catch (e) {
        console.error("[docs] stock image insert failed", e);
        if (stockTargetRef.current === target) {
          if (isReadOnlyRefusal(e)) setOperationNotice(READ_ONLY_NOTICE);
          else setImageNotice("Image could not be inserted. Check the document before trying again.");
          closeStockPicker();
        }
      } finally {
        stockPendingRef.current = false;
        setStockImportId(null);
      }
    },
    [callStockImages, closeStockPicker, copyImagesToMedia],
  );

  // Extract headings from editor and push to atom (called after setContent)
  const syncHeadings = useCallback(() => {
    setDocHeadings(editorRef.current?.headings() ?? []);
  }, [setDocHeadings]);

  const closeOpenFile = useCallback((path: string) => {
    contentCache.remove(path);
    setSelectedFile((previous) => previous.filter((id) => !containsDocsPath(path, id)));
    openFileRef.current = null;
    setOpenFileName(null);
    setIsFileLoaded(false);
    isLoadingFileRef.current = false;
    setNoteContent("");
    setPersistedOpenFilePath(null);
    setSelectedFileInfo(null);
  }, [contentCache, openFileRef, setNoteContent, setPersistedOpenFilePath, setSelectedFile, setSelectedFileInfo]);

  // ── Outside renames (design portable-names-and-outside-renames.md 2 and 6) ──────────
  // The folder sync's file states (read below by useDocsSync), the open file's last known file id,
  // and the wait for a rename after the open path went missing.
  const folderSyncRef = useRef<DocsSync | null>(null);
  const lastOpenIdRef = useRef<{ path: string; id: string } | null>(null);
  const renameWaitRef = useRef<{ path: string; revision: number; timer: ReturnType<typeof setTimeout> } | null>(null);
  // The save problem was raised because the file went missing (a followed rename clears it).
  const missingProblemRef = useRef<string | null>(null);
  // The open file was renamed to another type while it had unsaved edits: nothing is written.
  const typeChangedRef = useRef<string | null>(null);

  const showUnavailableFile = useCallback((path: string) => {
    if (openFileRef.current !== path) return;
    refreshTree();
    if (isDirtyRef.current || autoSaveTimerRef.current || saveProblemRef.current === path) {
      protectUnsavedFile(path, "This document was moved or deleted. Your open edits are still here.");
      missingProblemRef.current = path;
      return;
    }
    closeOpenFile(path);
    setFileError(null);
    setOperationNotice(`${pathBasename(path)} was moved or deleted. Select a file to continue.`);
  }, [closeOpenFile, openFileRef, protectUnsavedFile, refreshTree]);

  // P1-A: while sync is on and the open file had an id, a missing file is not declared "moved or
  // deleted" at once. Writes for it are held and Docs waits for the file states (at most 5 s): a
  // rename there is followed, otherwise the existing notice or kept-edits banner shows.
  const handleUnavailableFile = useCallback((path: string) => {
    if (openFileRef.current !== path) return;
    if (typeChangedRef.current === path) {
      protectUnsavedFile(path, "This document was renamed to a different type. Your edits are still here.");
      return;
    }
    if (renameWaitRef.current?.path === path) return;
    const folderSync = folderSyncRef.current;
    if (!browserMode && folderSync?.status.enabled && lastOpenIdRef.current?.path === path) {
      const timer = setTimeout(() => {
        if (renameWaitRef.current?.timer !== timer) return;
        renameWaitRef.current = null;
        showUnavailableFile(path);
      }, 5000);
      renameWaitRef.current = { path, revision: folderSync.files.revision, timer };
      void folderSync.refresh();
      return;
    }
    showUnavailableFile(path);
  }, [browserMode, openFileRef, protectUnsavedFile, showUnavailableFile]);
  useEffect(() => () => {
    if (renameWaitRef.current) clearTimeout(renameWaitRef.current.timer);
  }, []);

  // P1-B: every desktop save of an open document's text goes through one writer that passes the
  // SHA-256 of the text last read from or written to the file, so it can never recreate a renamed
  // or removed file nor overwrite an outside change (lib/guarded-write.ts).
  const guardedWriter = useMemo(
    () => createGuardedWriter({
      write: (path, text, expectedSha256) =>
        adapter.writeFile({ path, basePath: folderPath, content: text, ...(expectedSha256 ? { expectedSha256 } : {}) }),
      read: (path) => readFileContent(path, folderPath, CALLER_PRESENTS_ERROR),
      isUnavailable: isDocsFileUnavailable,
    }),
    [adapter, folderPath, readFileContent],
  );
  /** The text of an open document was read from disk: it is the base of its next save. */
  const noteDiskText = useCallback((path: string, text: string) => {
    guardedWriter.noteRead(path, text);
    if (!browserMode && openFileRef.current === path && opensInMarkdownEditor(path)) sharedNotes.loaded(path, text);
  }, [browserMode, guardedWriter, openFileRef, sharedNotes]);
  /** What the file of a shared note holds now. `here`: a program on this computer wrote it. */
  const takeDiskText = useCallback((path: string, text: string, here = false) => {
    if (!sharedNotes.managed(path) || text === guardRef.current.saved) return;
    guardedWriter.noteRead(path, text);
    savedMarkdownRef.current = text;
    const shown = sharedNotes.text(path);
    guardRef.current = { ...guardRef.current, saved: text, pending: shown === text ? null : shown };
    sharedNotes.disk(path, text, here);
  }, [guardedWriter, sharedNotes]);
  const readDiskText = useCallback(async (path: string, here = false) => {
    await guardedWriter.settled(path);
    try {
      takeDiskText(path, await readFileContent(path, folderPath, CALLER_PRESENTS_ERROR), here);
    } catch (error) {
      if (openFileRef.current === path && isDocsFileUnavailable(error)) handleUnavailableFile(path);
    }
  }, [folderPath, guardedWriter, handleUnavailableFile, openFileRef, readFileContent, takeDiskText]);
  /** What the open panel last read or wrote: the note's text, or the base of the HTML or DBML
   *  panel. Undefined for a panel that keeps no text (PDF, Word, canvas, sheet, ...). */
  const textBaseOf = useCallback(async (path: string): Promise<string | undefined> => {
    if (opensInMarkdownEditor(path)) return guardRef.current.saved;
    await guardedWriter.settled(path);
    return guardedWriter.base(path);
  }, [guardedWriter]);
  const presentSaveRefusal = useCallback((path: string, error: unknown) => {
    if (isReadOnlyRefusal(error)) {
      // The edits made before the role was lowered stay on screen to be copied.
      if (openFileRef.current === path) protectUnsavedFile(path, READ_ONLY_NOTICE);
      else setOperationNotice(READ_ONLY_NOTICE);
    } else if (error instanceof FileUnavailableError) {
      if (openFileRef.current === path) handleUnavailableFile(path);
      else setOperationNotice(`Your last edits to ${pathBasename(path)} were not saved: it was moved or deleted.`);
    } else if (error instanceof FileChangedError) {
      if (openFileRef.current === path) protectUnsavedFile(path, "This document changed elsewhere. Your edits are still here.");
      else setOperationNotice(`Your last edits to ${pathBasename(path)} were not saved: it changed elsewhere.`);
    } else {
      // Any other failed save is said, never dropped: the edits stay on screen and are tried again on the next edit.
      const reason = isDocsSizeLimit(error)
        ? "the document is too large to save from Docs"
        : saveFailureReason(error);
      // The open document is kept as Protected, so leaving it asks "Discard my edits and open?"
      // instead of refusing every switch.
      if (openFileRef.current === path) protectUnsavedFile(path, `Your edits were not saved: ${reason}. Your edits are still here.`);
      else setOperationNotice(`Your last edits to ${pathBasename(path)} were not saved: ${reason}.`);
    }
  }, [handleUnavailableFile, openFileRef, protectUnsavedFile]);
  /** Saves the text of the open Markdown note (and the HTML and DBML panels). */
  const saveOpenText = useCallback(async (path: string, text: string): Promise<void> => {
    if (browserMode) return writeFileContent(path, folderPath, text, savedMarkdownRef.current);
    if (renameWaitRef.current?.path === path || typeChangedRef.current === path) {
      throw new FileUnavailableError(path);
    }
    try {
      await guardedWriter.write(path, text);
      sharedNotes.saved(path, text);
    } catch (error) {
      presentSaveRefusal(path, error);
      throw error;
    }
  }, [browserMode, folderPath, guardedWriter, presentSaveRefusal, sharedNotes, writeFileContent]);
  const saveOpenTextRef = useRef(saveOpenText);
  saveOpenTextRef.current = saveOpenText;

  // ── Leaving the open document (design 6.7) ──────────────────────────────────
  // The HTML and DBML panels register how to save their pending text now and how to drop it.
  const panelFlushRef = useRef<OpenPanelFlush | null>(null);
  const registerPanelFlush = useCallback((handle: OpenPanelFlush | null) => {
    panelFlushRef.current = handle;
  }, []);
  // The open canvas registers how to write its pending scene now, so renaming it waits for that
  // write instead of letting a late save reach the old path.
  const canvasFlushRef = useRef<(() => Promise<void>) | null>(null);
  const registerCanvasFlush = useCallback((flush: (() => Promise<void>) | null) => {
    canvasFlushRef.current = flush;
  }, []);
  // Whether the Markdown editor holds the open document (set at render).
  const textEditorOpenRef = useRef(false);
  const [leavePrompt, setLeavePrompt] = useState<{ resolve: (discard: boolean) => void } | null>(null);
  /**
   * Every way of leaving the open document goes through here. Clean: leave. Pending: save now and
   * wait; a refused save keeps the document (it becomes Protected). Protected: ask "Discard my edits
   * and open?"; Stay (also Esc or a click outside) keeps everything. The unsaved state is cleared only
   * by a successful write, a clean load, or Discard. The browser page keeps its own rule.
   */
  const leaveOpenDocument = useCallback(async (target?: string, { allowDiscard = true } = {}): Promise<boolean> => {
    if (browserMode) return !blockUnsafeFileChange(target);
    const open = openFileRef.current;
    if (!open || open === target) return true;
    if (saveProblemRef.current !== open) {
      if (autoSaveTimerRef.current) {
        clearTimeout(autoSaveTimerRef.current);
        autoSaveTimerRef.current = null;
      }
      // A save already on its way finishes first: its outcome decides like this one's.
      await guardedWriter.settled(open);
      // Let that save's own completion handler run (it settles the guard or raises the banner).
      await new Promise((resolve) => setTimeout(resolve, 0));
      if (saveProblemRef.current === open || renameWaitRef.current?.path === open) return false;
      const panel = panelFlushRef.current;
      if (panel) {
        if (!(await panel.flushNow())) return false;
      } else if (sharedNotes.managed(open)) {
        // Written here, or everything is with somebody who saves it.
        if (!(await sharedNotes.finish(open))) return false;
        if (openFileRef.current === open) {
          guardRef.current = { ...guardRef.current, pending: null };
          reportSubviewDirty(false);
        }
      } else if (textEditorOpenRef.current) {
        const text = textToSave(guardRef.current);
        if (text !== null) {
          try {
            await runTrackedFileOperation(() => saveOpenTextRef.current(open, text));
          } catch {
            return false;
          }
          if (openFileRef.current === open) {
            savedMarkdownRef.current = text;
            reportSubviewDirty(settleSave(text));
          }
        } else if (saveProblemRef.current !== open) {
          // Everything was written by the save that just finished: the note is clean.
          reportSubviewDirty(false);
        }
      }
      if (openFileRef.current !== open) return true;
      if (saveProblemRef.current !== open && renameWaitRef.current?.path !== open) return true;
      // The save was refused while leaving: the document stays, now Protected.
      return false;
    }
    if (!allowDiscard) return false;
    const discard = await new Promise<boolean>((resolve) => setLeavePrompt({ resolve }));
    setLeavePrompt(null);
    if (!discard) return false;
    if (openFileRef.current !== open) return true;
    panelFlushRef.current?.discard();
    if (autoSaveTimerRef.current) {
      clearTimeout(autoSaveTimerRef.current);
      autoSaveTimerRef.current = null;
    }
    if (renameWaitRef.current?.path === open) {
      clearTimeout(renameWaitRef.current.timer);
      renameWaitRef.current = null;
    }
    guardRef.current = { ...guardRef.current, pending: null };
    saveProblemRef.current = null;
    setSaveProblem(null);
    missingProblemRef.current = null;
    typeChangedRef.current = null;
    reportSubviewDirty(false);
    return true;
  }, [blockUnsafeFileChange, browserMode, guardedWriter, openFileRef, reportSubviewDirty, runTrackedFileOperation, settleSave, sharedNotes]);

  const loadFileIntoEditorRef = useRef<(filePath: string, again?: number) => Promise<void>>(async () => {});
  // Load file content into editor (cache-first for instant tab switching)
  const loadFileIntoEditor = useCallback(
    async (filePath: string, again = 0) => {
      // Other formats have their own panels and must not enter the Markdown cache.
      // The HTML and DBML panels read their file once; a later reload only checks it still exists.
      if (isHtmlPath(filePath) || isDbmlPath(filePath)) {
        if (openFileRef.current !== filePath) return;
        const isCurrentFile = openFileRef.capture();
        void readFileContent(filePath, folderPath, CALLER_PRESENTS_ERROR).catch((error: unknown) => {
          if (!isCurrentFile()) return;
          if (isDocsFileUnavailable(error)) handleUnavailableFile(filePath);
          else setOperationNotice(`Could not refresh ${pathBasename(filePath)}. The open copy is still here.`);
        });
        return;
      }
      if (!opensInMarkdownEditor(filePath)) return;
      sharedNotes.only(filePath);
      if (sharedNotes.managed(filePath)) {
        void readDiskText(filePath);
        return;
      }
      if (browserMode) {
        setRecoverableDrafts([]);
        if (draftStore) {
          void draftStore.list(filePath).then((drafts) => {
            if (openFileRef.current === filePath) setRecoverableDrafts(drafts);
          }).catch(() => setDraftStorageUnavailable(true));
        } else {
          setDraftStorageUnavailable(true);
        }
      }
      console.log(`[content-change] docs loadFileIntoEditor(${filePath}) editorRef=${!!editorRef.current}`);
      if (!editorRef.current || openFileRef.current !== filePath) return;
      setFileError(null);
      const startingRevision = editRevisionRef.current;
      const isCurrentFile = openFileRef.capture();
      // The editor changed while the file was read, and nothing in it waits to be saved: another reading of the
      // same file filled it, or an edit was made and saved. What was read can be older, so it is read again.
      const readAgain = () => again < 2 && editRevisionRef.current !== startingRevision;

      // Try cache first for instant render
      const cached = contentCache.get(filePath);
      if (cached) {
        isLoadingFileRef.current = true;
        savedMarkdownRef.current = cached.markdown;
        setNoteContent(cached.markdown);
        markLoaded(cached.markdown);
        syncHeadings();
        // Scroll/cursor/selection restored by MarkdownEditor's stateId.
        setIsFileLoaded(true);
        reportSubviewDirty(false);
        isLoadingFileRef.current = false;

        // Background refresh: re-read from disk in case external changes occurred.
        // Guard async branches: user may have switched files; only mutate editor
        // state if the open file still matches the one we kicked off the read for.
        runTrackedFileOperation(() => readFileContent(filePath, folderPath, CALLER_PRESENTS_ERROR))
          .then((content) => {
            if (!isCurrentFile()) return;
            if (sharedNotes.managed(filePath)) {
              takeDiskText(filePath, content);
              return;
            }
            if (content === cached.markdown) noteDiskText(filePath, content);
            if (content !== cached.markdown) {
              if (isDirtyRef.current || pendingFileOperationsRef.current > 0) {
                // Desktop too: the refresh must not replace edits made since the cached copy was shown.
                protectUnsavedFile(filePath, "This document changed while you were editing. Your edits are still here.");
                return;
              }
              if (readAgain()) return loadFileIntoEditorRef.current(filePath, again + 1);
              // File changed on disk — update editor
              isLoadingFileRef.current = true;
              noteDiskText(filePath, content);
              savedMarkdownRef.current = content;
              setNoteContent(content);
              markLoaded(content);
              syncHeadings();
              const rawHtml = editorRef.current?.getHTML() ?? "";
              contentCache.set(filePath, rawHtml, content);
              reportSubviewDirty(false);
              isLoadingFileRef.current = false;
            }
          })
          .catch((error: unknown) => {
            if (!isCurrentFile()) return;
            if (isDocsFileUnavailable(error)) {
              handleUnavailableFile(filePath);
            } else if (browserMode || isDirtyRef.current) {
              protectUnsavedFile(filePath, "The document could not be refreshed. Your open content is still here.");
            } else {
              setOperationNotice(`Could not refresh ${pathBasename(filePath)}. The open copy is still here.`);
            }
          });
        return;
      }

      // No cache — load from disk
      try {
        if (!browserMode) isLoadingFileRef.current = true;
        const content = await runTrackedFileOperation(() => readFileContent(filePath, folderPath, CALLER_PRESENTS_ERROR));
        if (!isCurrentFile()) return;
        if (sharedNotes.managed(filePath)) {
          takeDiskText(filePath, content);
          return;
        }
        // Desktop too: a reload triggered by a change event must not replace edits typed while it was reading.
        if (isDirtyRef.current) {
          protectUnsavedFile(filePath, "The document changed while it was loading. Your edits are still here.");
          return;
        }
        if (readAgain()) return loadFileIntoEditorRef.current(filePath, again + 1);
        isLoadingFileRef.current = true;
        noteDiskText(filePath, content);
        savedMarkdownRef.current = content;
        setNoteContent(content);
        markLoaded(content);
        syncHeadings();
        const rawHtml = editorRef.current.getHTML();
        contentCache.set(filePath, rawHtml, content);
        setIsFileLoaded(true);
        reportSubviewDirty(false);
        // Scroll/cursor/selection restored by MarkdownEditor's stateId.
      } catch (error: unknown) {
        if (!isCurrentFile()) return;
        if (isDocsFileUnavailable(error)) {
          handleUnavailableFile(filePath);
        } else if (isDirtyRef.current) {
          protectUnsavedFile(filePath, "The document could not be refreshed. Your open edits are still here.");
        } else {
          setIsFileLoaded(false);
          setFileTooLarge(isDocsSizeLimit(error) ? filePath : null);
          setFileError(pathBasename(filePath, filePath));
        }
      } finally {
        isLoadingFileRef.current = false;
      }
    },
    [folderPath, syncHeadings, showSource, contentCache, runTrackedFileOperation, browserMode, protectUnsavedFile, draftStore, markLoaded, setNoteContent, handleUnavailableFile, openFileRef, noteDiskText, readDiskText, sharedNotes, takeDiskText],
  );
  loadFileIntoEditorRef.current = loadFileIntoEditor;

  // Cross-window content sync. Reloads the currently-open file from disk so
  // the Tiptap editor reflects edits made in another tab/window. Tiptap reads
  // content via `setContent` imperatively, so we can't just refetch React
  // state — we have to push through the editor ref, which `loadFileIntoEditor`
  // already does. The markLocalSave() call in the save path below suppresses
  // our own round-trip.
  // Folder sync (plan 65 K5): switch, status, per-file marks and the blocking screens. Null while
  // the host has no resourceSync surface or Docs has no grant, so nothing is shown.
  const folderSync = useDocsSync(ctx.sdk, resourceId);
  folderSyncRef.current = folderSync;
  // The applet-wide content width (Appearance setting), applied as a CSS variable on the wrapper.
  const contentWidth = useContentWidth(ctx);
  const markdownTextSize = useMarkdownTextSize(ctx);
  const editorBackground = useEditorBackground(ctx);
  const isLight = useIsLight();
  const editorBackgroundStyle = useMemo(() => {
    const color = editorBackgroundColor(editorBackground, isLight);
    return color ? ({ "--background": color, backgroundColor: color } as React.CSSProperties) : undefined;
  }, [editorBackground, isLight]);
  const folderSyncView = useMemo(
    () => (folderSync ? statusView(folderSync.status, folderSync.files) : null),
    [folderSync],
  );
  const buildStatusMenuItems = useCallback((): ContextMenuItem[] => {
    // Somebody else's folder: its owner decides how it is synced.
    if (foreign || !folderSync || !folderSyncView) return [];
    const view = folderSyncView;
    const items: ContextMenuItem[] = [];
    if (!folderSync.busy) {
      if (view.kind === "turnedOffElsewhere") {
        items.push({
          label: SYNC_STRINGS.turnedOffElsewhere.turnOnAgain,
          icon: Cloud,
          onAction: () => { void folderSync.enable(); },
        });
      } else {
        items.push({
          label: SYNC_STRINGS.switch.label,
          icon: view.on ? Cloud : CloudOff,
          checked: view.on,
          onAction: () => { if (view.on) void folderSync.disable(); else void folderSync.enable(); },
        });
      }
    }
    const canRepairHere = folderSync.canRepair && folderSync.status.state === "syncing" && folderSync.status.code !== HISTORY_UNREADABLE;
    if (canRepairHere && !folderSync.busy) {
      if (items.length > 0) items.push({ label: "", separator: true, onAction: () => {} });
      items.push({
        label: SYNC_STRINGS.repair.entry,
        icon: Wrench,
        onAction: async () => {
          const outcome = await folderSync.repair();
          const result = repairText(outcome);
          if (result) setOperationNotice(result);
        },
      });
    }
    return items;
  }, [foreign, folderSync, folderSyncView]);
  // Core closes somebody else's Docs until the server has answered, at every start and after a short
  // break: only a longer time without a connection is worth a word.
  const offline = folderSyncView?.kind === "offline";
  const [offlineLasts, setOfflineLasts] = useState(false);
  useEffect(() => {
    if (!offline) return;
    const timer = setTimeout(() => setOfflineLasts(true), OFFLINE_SHOWN_AFTER_MS);
    return () => {
      clearTimeout(timer);
      setOfflineLasts(false);
    };
  }, [offline]);
  const sidebarSyncStatus = useMemo<DocsSidebarSyncStatus | null>(() => {
    if (!folderSync || !folderSyncView) return null;
    // Core UI says above the page what it means.
    if (folderSyncView.kind === "offline") return offlineLasts ? { text: headerText("offline"), tone: "muted" } : null;
    // Sync stays quiet in the sidebar: the status line appears only when the folder needs a look
    // (paused, turned off elsewhere). The sync switch lives in the Resource's settings.
    if (syncDot(folderSyncView.kind) !== "attention") return null;
    const canRepairHere = folderSync.canRepair && folderSync.status.state === "syncing" && folderSync.status.code !== HISTORY_UNREADABLE;
    return {
      text: statusText(folderSyncView.kind),
      tone: "attention",
      menu: !foreign && (!folderSync.busy || canRepairHere),
    };
  }, [foreign, folderSync, folderSyncView, offlineLasts]);

  // Somebody else's Docs: what changed only on this computer lies in a folder beside it.
  const aside = folderSync?.status.aside;
  const asidePath = aside?.path;
  const openAside = useCallback(() => {
    if (asidePath) revealItemInDir(asidePath).catch(() => setOperationNotice(SYNC_STRINGS.aside.failed));
  }, [asidePath]);
  useEffect(() => {
    if (!asidePath) return;
    // Core tells nothing when the person takes files out of that folder, so it is asked on the way back.
    const again = () => { void folderSyncRef.current?.refresh(); };
    window.addEventListener("focus", again);
    return () => window.removeEventListener("focus", again);
  }, [asidePath]);

  // Bumped when somebody else may have changed the open file.
  const [diskRevision, setDiskRevision] = useState(0);

  const sync = useResourceSync(resourceId, {
    onContentChange: (change) => {
      const fp = openFileRef.current;
      console.log(`[content-change] docs onContentChange fp=${fp} editorRef=${!!editorRef.current}`);
      if (fp && concernsFile(change?.paths, fp, folderPath)) {
        // Somebody else's change (it names paths) or a missed one: PDF and Word look at their bytes.
        if (change?.paths || change?.reason === "reconnected") setDiskRevision((revision) => revision + 1);
        if (change?.paths) lastSyncedChangeAt.current = Date.now();
        if (sharedNotes.managed(fp)) {
          void readDiskText(fp);
          return;
        }
        const action = externalChangeAction({
          browserMode,
          busy: isDirtyRef.current || !!autoSaveTimerRef.current || pendingFileOperationsRef.current > 0,
        });
        if (action === "protect") {
          // These write through: their own write methods refuse to overwrite another's change.
          if (isPdfPath(fp) || isDocxPath(fp)) return;
          protectUnsavedFile(fp, change?.reason === "reconnected"
            ? "The connection to RightPlace was interrupted. Your edits are still here. Check the last save before continuing."
            : "This document changed elsewhere. Your edits are still here.");
          return;
        }
        if (action === "check") {
          // Desktop: the event may be the echo of this panel's own save. Compare the disk text with
          // what this panel last read or wrote; only a real outside change protects the edits.
          if (pendingFileOperationsRef.current > 0) return;
          const isCurrentFile = openFileRef.capture();
          readFileContent(fp, folderPath, CALLER_PRESENTS_ERROR)
            .then(async (diskText) => {
              const base = await textBaseOf(fp);
              if (!isCurrentFile() || base === undefined || !isOutsideChange(diskText, base)) return;
              protectUnsavedFile(fp, "This document changed elsewhere. Your edits are still here.");
            })
            .catch((error: unknown) => {
              if (isCurrentFile() && isDocsFileUnavailable(error)) handleUnavailableFile(fp);
            });
          return;
        }
        loadFileIntoEditor(fp);
      }
    },
  });

  // `ctx.sdk.dataChanges` also fires after this panel's own save, and names no file: read the
  // open note and act only when its disk text differs from what this panel last read or wrote.
  checkOpenFileAfterDataChangeRef.current = () => {
    const fp = openFileRef.current;
    // A save or file operation in flight completes with its own data change; check then.
    if (!fp || pendingFileOperationsRef.current > 0) return;
    if (sharedNotes.managed(fp)) {
      // A write method ran on this computer. Shortly after something came through sync it may be
      // that change which is read: then the session waits until it knows whose it is.
      void readDiskText(fp, Date.now() - lastSyncedChangeAt.current > 5_000);
      return;
    }
    const isCurrentFile = openFileRef.capture();
    readFileContent(fp, folderPath, CALLER_PRESENTS_ERROR)
      .then(async (diskText) => {
        const saved = await textBaseOf(fp);
        if (saved === undefined || !isCurrentFile() || pendingFileOperationsRef.current > 0) return;
        const action = dataChangeAction({
          diskText,
          saved,
          busy: isDirtyRef.current || !!autoSaveTimerRef.current,
        });
        if (action === "protect") protectUnsavedFile(fp, "This document changed elsewhere. Your edits are still here.");
        else if (action === "reload") loadFileIntoEditor(fp);
      })
      .catch((error: unknown) => {
        if (isCurrentFile() && isDocsFileUnavailable(error)) handleUnavailableFile(fp);
      });
  };

  // Tag click: placeholder until SidebarSearch gains an imperative handle for external queries
  const handleTagClick = useCallback((_tag: string) => {
    // Future: open the sidebar search panel with `#tag` pre-filled
  }, []);

  // Provide editor focus function to the outline widget via atom
  useEffect(() => {
    setDocEditorFocus(() => (pos: number) => {
      editorRef.current?.focusAt(pos);
    });
    return () => setDocEditorFocus(null);
  }, [setDocEditorFocus]);

  // Share folder path with the widget panel via bridged atom
  useEffect(() => {
    setBridgedFolderPath(folderPath ?? null);
  }, [folderPath, setBridgedFolderPath]);

  // Listen for editor focus commands from the widget (command-style bridged atom)
  useBridgedAtomEffect<{ pos: number; ts: number } | null>("editor.focus", (msg) => {
    if (!msg) return;
    editorRef.current?.focusAt(msg.pos);
  });

  // Restore previously open file on first data load (default to HOME.md or first .md file)
  const restoredRef = useRef(false);
  const pendingLoadRef = useRef<string | null>(null);
  useEffect(() => {
    if (restoredRef.current || data.length === 0) return;

    // Fall back to HOME.md, then first markdown file when no file was previously selected
    let filePath = openFileRef.current;
    if (!filePath) {
      const home = data.find(
        (n) => n.type === "file" && n.name === "HOME.md",
      );
      const firstFile = home ?? data.find((n) => n.type === "file");
      if (!firstFile) return;
      filePath = firstFile.id;
      openFileRef.current = filePath;
      setSelectedFile([filePath]);
      setPersistedOpenFilePath(filePath);
    }

    restoredRef.current = true;
    const filename = pathBasename(filePath);
    const ext = filename.split(".").pop()?.toLowerCase() ?? "";
    setOpenFileName(filename);
    onFileOpen?.(filename, ext);

    // Emit file info to the widget panel so it shows without a tree click
    const node = findNodeById(data, filePath);
    setSelectedFileInfo({
      id: filePath,
      name: node?.name ?? filename,
      type: "file",
      size: node?.size ?? null,
      modifiedAt: node?.modifiedAt ?? null,
      ext,
      fileUrl: convertFileSrc(filePath),
    });

    // If the editor isn't mounted yet (hasFile was false), defer the load
    if (editorRef.current) {
      loadFileIntoEditor(filePath);
    } else {
      pendingLoadRef.current = opensInMarkdownEditor(filePath) ? filePath : null;
    }
  }, [data, setPersistedOpenFilePath, onFileOpen, loadFileIntoEditor, setSelectedFileInfo]);

  // Load deferred file once the editor mounts (hasFile becomes true → MarkdownEditor renders)
  useEffect(() => {
    if (pendingLoadRef.current && editorRef.current) {
      loadFileIntoEditor(pendingLoadRef.current);
      pendingLoadRef.current = null;
    }
  });

  // Restore persisted expansion after the folder appears in its parent's
  // listing. Previously loaded folders keep their children across refreshes.
  useEffect(() => {
    if (data.length === 0 || expandedFolders.length === 0) return;
    for (const folderId of expandedFolders) {
      if (!folderId || folderId === folderPath) continue;
      if (loadingIds.has(folderId) || treeErrors.has(folderId)) continue;
      const node = findNodeById(data, folderId);
      if (node?.type === "folder" && !node.children) void loadChildren(folderId);
    }
  }, [data, expandedFolders, folderPath, loadingIds, treeErrors, loadChildren]);

  const refreshParent = useCallback(
    async (parentPath: string) => {
      setLinksRev((revision) => revision + 1);
      reloadFolder(parentPath);
    },
    [reloadFolder],
  );

  // Open a file by absolute path — stable function used by both the file navigator
  // click handler and the docs.selectDoc hook handler.
  const openFileByPath = useCallback(
    async (filePath: string, { focusNewMarkdown = false } = {}) => {
      if (!(await leaveOpenDocument(filePath))) throw new Error("Current document has unconfirmed edits");
      setFileError(null);
      const filename = pathBasename(filePath);
      const ext = filename.split(".").pop()?.toLowerCase() ?? "";
      if (focusNewMarkdown) contentCache.remove(filePath);
      if (!contentCache.get(filePath)) setIsFileLoaded(false);
      openFileRef.current = filePath;
      pendingNewMarkdownFocus.current = focusNewMarkdown ? openFileRef.capture() : null;
      setOpenFileName(filename);
      setSelectedFile([filePath]);
      setPersistedOpenFilePath(filePath);
      onFileOpen?.(filename, ext);

      // Emit file info to the widget panel
      const node = findNodeById(data, filePath);
      setSelectedFileInfo({
        id: filePath,
        name: node?.name ?? filename,
        type: "file",
        size: node?.size ?? null,
        modifiedAt: node?.modifiedAt ?? null,
        ext,
        fileUrl: convertFileSrc(filePath),
      });

      // If the editor was just unmounted (e.g. previous load errored and
      // cleared openFileRef), defer the load until the editor remounts.
      if (editorRef.current) {
        await loadFileIntoEditor(filePath);
      } else {
        pendingLoadRef.current = opensInMarkdownEditor(filePath) ? filePath : null;
      }
    },
    [setPersistedOpenFilePath, onFileOpen, loadFileIntoEditor, data, setSelectedFileInfo, leaveOpenDocument],
  );

  // P1-A: the open document follows a rename made outside the editor (on this device by the sync
  // Mirror or Finder, or on another device), found through the file id in the folder's file states.
  // HTML, DBML and Canvas stay mounted (they read the path from a ref); the other panels open at the new path.
  const followedToRef = useRef<string | null>(null);
  // A followed rename of the open CSV: DocsSheetHost moves its unsaved edits to the new path.
  const sheetRenamedFromRef = useRef<{ from: string; to: string } | null>(null);
  const goneCheckRef = useRef<string | null>(null);
  const panelSessionRef = useRef<{ path: string | null; key: number }>({ path: null, key: 0 });
  // The HTML and DBML panels read with the base recorded and save through the guarded writer.
  const readOpenPanelText = useCallback(async (path: string, base: string, options?: { errorPresentation: "caller" }) => {
    const text = await readFileContent(path, base, options);
    noteDiskText(path, text);
    return text;
  }, [noteDiskText, readFileContent]);
  const writeOpenPanelText = useCallback(
    (path: string, base: string, content: string) =>
      browserMode
        ? writeFileContent(path, base, content).then(() => noteDiskText(path, content))
        : saveOpenTextRef.current(path, content),
    [browserMode, noteDiskText, writeFileContent],
  );
  const followOpenFileRename = useCallback((from: string, to: string) => {
    if (openFileRef.current !== from || from === to) return;
    if (renameWaitRef.current?.path === from) {
      clearTimeout(renameWaitRef.current.timer);
      renameWaitRef.current = null;
    }
    guardedWriter.move(from, to);
    const unsaved = isDirtyRef.current || autoSaveTimerRef.current !== null || saveProblemRef.current === from;
    if (renameChangesKind(from, to)) {
      // Another editor opens the file now. A clean document is opened there; edits are kept with a
      // banner and nothing is written.
      refreshTree();
      if (unsaved) {
        typeChangedRef.current = from;
        protectUnsavedFile(from, "This document was renamed to a different type. Your edits are still here.");
        return;
      }
      void openFileByPath(to).catch(() => {});
      return;
    }
    const cached = contentCache.get(from);
    if (cached) {
      contentCache.remove(from);
      contentCache.set(to, cached.html, cached.markdown);
    }
    const viewState = ctx.sdk?.viewState;
    if ((isCsvPath(from) || isCanvasPath(from)) && viewState) {
      const kind = isCsvPath(from) ? "csv" : "canvas";
      void viewState.get(`${kind}:view:${from}`).then((old) => old && viewState.set(`${kind}:view:${to}`, old)).catch(console.error);
      if (kind === "csv") {
        void viewState.get(colWidthsKey(from)).then((widths) => widths && viewState.set(colWidthsKey(to), widths)).catch(console.error);
      }
    }
    const name = pathBasename(to);
    followedToRef.current = to;
    if (isCsvPath(from) && isCsvPath(to)) sheetRenamedFromRef.current = { from, to };
    openFileRef.current = to;
    if (lastOpenIdRef.current?.path === from) lastOpenIdRef.current = { ...lastOpenIdRef.current, path: to };
    setWarningEntry((entry) => entry?.path === from ? { ...entry, path: to } : entry);
    setReviewSourceFile((path) => path === from ? to : path);
    setOpenFileName(name);
    setSelectedFile([to]);
    setPersistedOpenFilePath(to);
    onFileOpen?.(name, name.split(".").pop()?.toLowerCase() ?? "");
    setSelectedFileInfo({ id: to, name, type: "file", ext: name.split(".").pop()?.toLowerCase() ?? "", fileUrl: convertFileSrc(to) });
    refreshTree();
    // A banner raised only because the file was missing is cleared; a changed file keeps its banner.
    if (saveProblemRef.current === from && missingProblemRef.current === from) {
      saveProblemRef.current = null;
      setSaveProblem(null);
    }
    missingProblemRef.current = null;
    // Unsaved Markdown edits land in the renamed file now (rename keeps the bytes, so the hash holds).
    if (/\.md$/i.test(to) && !saveProblemRef.current) {
      if (autoSaveTimerRef.current) {
        clearTimeout(autoSaveTimerRef.current);
        autoSaveTimerRef.current = null;
      }
      const text = textToSave(guardRef.current);
      if (text !== null) {
        void runTrackedFileOperation(() => saveOpenTextRef.current(to, text)).then(() => {
          if (openFileRef.current !== to) return;
          savedMarkdownRef.current = text;
          reportSubviewDirty(settleSave(text));
          if (resourceId) {
            sync.markLocalSave();
            adapter.notifyResourceContentChanged({ resourceId }).catch(() => {});
          }
        }).catch(() => {});
      }
    }
  }, [adapter, contentCache, ctx.sdk, guardedWriter, onFileOpen, openFileByPath, openFileRef, protectUnsavedFile, refreshTree,
    reportSubviewDirty, resourceId, runTrackedFileOperation, setPersistedOpenFilePath, setSelectedFile, setSelectedFileInfo, settleSave, sync]);

  useEffect(() => {
    if (!folderSync || browserMode || !folderSync.status.enabled) return;
    const open = openFileRef.current;
    if (!open) return;
    const view = folderSync.files;
    const key = openFileStateKey(docsRelativePath(open, folderPath));
    const entry = view.files.get(key);
    const wait = renameWaitRef.current?.path === open ? renameWaitRef.current : null;
    if (entry?.fileId && !wait) {
      lastOpenIdRef.current = { path: open, id: entry.fileId };
      // Kept with the open path, so a rename made while RightPlace was closed is followed too.
      if (persistedOpenFileId?.path !== open || persistedOpenFileId.id !== entry.fileId) {
        setPersistedOpenFileId({ path: open, id: entry.fileId });
      }
      return;
    }
    if (!lastOpenIdRef.current && persistedOpenFileId?.path === open) lastOpenIdRef.current = persistedOpenFileId;
    const last = lastOpenIdRef.current;
    if (!last || last.path !== open || entry?.fileId === last.id) return;
    const target = renamedKey(view.files, last.id, key);
    if (target) {
      const to = openPathOfKey(target).split("/").reduce((path, part) => pathJoin(path, part), folderPath);
      followOpenFileRename(open, to);
      return;
    }
    // A newer listing without the open file and without a rename: it was deleted.
    if (wait && view.revision > wait.revision && !entry) {
      clearTimeout(wait.timer);
      renameWaitRef.current = null;
      showUnavailableFile(open);
      return;
    }
    // The open file left the listing with no rename (deleted here or on another device) while
    // nothing is being saved: check it once, so a clean document gets the notice too.
    if (!wait && !entry && goneCheckRef.current !== `${open}@${view.revision}`) {
      goneCheckRef.current = `${open}@${view.revision}`;
      const isCurrent = openFileRef.capture();
      void readFileContent(open, folderPath, CALLER_PRESENTS_ERROR).catch((error: unknown) => {
        if (isCurrent() && isDocsFileUnavailable(error)) handleUnavailableFile(open);
      });
    }
    // The open file (persistedOpenFilePath follows every open and rename) is read again on a switch.
  }, [folderSync, browserMode, folderPath, openFileRef, followOpenFileRename, showUnavailableFile, persistedOpenFilePath, readFileContent, handleUnavailableFile,
    persistedOpenFileId, setPersistedOpenFileId]);

  // The folder's notes (index-backed listNotes) for `[[` suggestions and for telling a link chip whether
  // its target exists. Kept for a few seconds; a changed list makes the chips look again.
  const noteList = useMemo(
    () =>
      new NoteList({
        listNotes: async () => (projectId && folderPath ? await adapter.listNotes({ projectId, folderPath }) : []),
      }),
    [adapter, projectId, folderPath],
  );
  useEffect(() => {
    void noteList.load(true);
  }, [noteList]);
  const getLinkTargets = useCallback((query: string): Promise<LinkTargetItem[]> => noteList.suggest(query), [noteList]);

  // Wiki-link: the note a target points at, from the note list; null when there is none.
  const resolveWikiLink = useCallback(
    (target: string): { resourceId: string; resourceType: string; path: string } | null => {
      const resolution = noteList.resolve(target);
      const note = resolution.kind === "none" ? null : resolution.kind === "ambiguous" ? resolution.candidates[0] : resolution.note;
      return note ? { resourceId: resourceId ?? "", resourceType: "docs", path: note.rel } : null;
    },
    [noteList, resourceId],
  );

  // A link to a note that does not exist yet asks before creating it (click) or creates it right
  // after the suggestion inserted the link ("Create note").
  const [createLinkTarget, setCreateLinkTarget] = useState<string | null>(null);
  /** Asks before creating the note a link names; to a Viewer it only says that there is none. */
  const offerToCreateNote = useCallback((target: string) => {
    if (isReadOnly()) setOperationNotice(`"${target}" doesn't exist yet.`);
    else setCreateLinkTarget(target);
  }, []);
  const createLinkedNote = useCallback(
    async (target: string): Promise<string | null> => {
      const name = target.trim().normalize("NFC");
      const problem = name.includes("/") || name.includes("\\") ? { code: "forbidden_char" as const, char: "/" } : checkEntryName(`${name}.md`, "markdown");
      if (problem) {
        setCopyProblem(nameProblemMessage(problem));
        return null;
      }
      const path = pathJoin(folderPath, `${name}.md`);
      try {
        await runTrackedFileOperation(() => adapter.createDocument({ path, basePath: folderPath, kind: "Markdown" }));
      } catch (error) {
        setCopyProblem(error instanceof Error ? error.message : String(error));
        return null;
      }
      noteList.invalidate();
      void noteList.load(true);
      refreshParent(folderPath);
      if (resourceId) {
        sync.markLocalSave();
        void adapter.notifyResourceContentChanged({ resourceId }).catch(console.error);
      }
      return path;
    },
    [folderPath, adapter, runTrackedFileOperation, noteList, refreshParent, resourceId, sync],
  );

  // Items dragged from another Applet onto this page become a new Markdown file in the Docs folder,
  // which then opens. The registration outlives renders, so it calls the latest handler.
  const [dataDropOver, setDataDropOver] = useState(false);
  const receiveData = useCallback(
    async ({ items, source }: { items: DataItem[]; source: DataSource }) => {
      let path: string;
      try {
        ({ path } = await runTrackedFileOperation(() => adapter.createFromData({ basePath: folderPath, folder: "", items, source })));
      } catch (error) {
        setCopyProblem(error instanceof Error ? error.message : String(error));
        return;
      }
      noteList.invalidate();
      void noteList.load(true);
      refreshParent(folderPath);
      if (resourceId) {
        sync.markLocalSave();
        void adapter.notifyResourceContentChanged({ resourceId }).catch(console.error);
      }
      // An open document whose edits cannot be saved stays open; the new file is in the list.
      await openFileByPath(path).catch(() => {});
    },
    [adapter, folderPath, runTrackedFileOperation, noteList, refreshParent, resourceId, sync, openFileByPath],
  );
  const receiveDataRef = useRef(receiveData);
  receiveDataRef.current = receiveData;
  const dataTypes = ctx.sdk?.dataTypes;
  useEffect(() => {
    const el = docsRootRef.current;
    if (readOnly || !el || !dataTypes) return;
    try {
      return dataTypes.dropTarget(el, {
        types: ["*"],
        onOver: setDataDropOver,
        onDrop: (drop) => { void receiveDataRef.current(drop); },
      });
    } catch {
      return; // "Receive items" is not allowed for Docs: the page takes no drops.
    }
  }, [readOnly, dataTypes]);

  // The Links panel (a widget panel) learns which Markdown note is open, and asks the page to open
  // a note at a line or to create a missing one (same bridged-atom wiring as the PDF pages widget).
  const publishOpenFile = useBridgedAtomSetter<DocsOpenFile | null>(DOCS_OPEN_FILE_KEY);
  const openRel = openFileRef.current && /\.md$/i.test(openFileRef.current) ? docsRelativePath(openFileRef.current, folderPath) : null;
  useEffect(dismissPicker, [openRel, projectId, folderPath, dismissPicker]);
  useEffect(() => {
    publishOpenFile(openRel ? { rel: openRel, rev: linksRev } : null);
  }, [openRel, linksRev, publishOpenFile]);
  useEffect(() => () => publishOpenFile(null), [publishOpenFile]);
  useBridgedAtomEffect<DocsGoto | null>(DOCS_GOTO_KEY, (msg) => {
    if (!msg) return;
    if (msg.create) {
      offerToCreateNote(msg.create);
      return;
    }
    if (msg.rel) window.dispatchEvent(new CustomEvent("rp:docs-open-mention", { detail: { file: msg.rel, line: msg.line } }));
  });

  // Wiki-link: click handler — open a doc in the same tree if the name matches.
  // Resolves the target relative to the currently open file's directory.
  const handleWikiLinkClick = useCallback(
    async (target: string, _anchor?: string, _resourceId?: string) => {
      if (!(await leaveOpenDocument())) return;
      console.log('[wiki-link] clicked:', { target, currentFile: openFileRef.current, folderPath });
      // The note list knows the folder, including folders the tree has not loaded: exact path, unique
      // name, then the shortest path (lib/link-resolver.ts). A tie opens the first of the tied notes.
      const resolution = noteList.resolve(target);
      if (resolution.kind !== "none") {
        const note = resolution.kind === "ambiguous" ? resolution.candidates[0] : resolution.note;
        void openFileByPath(pathJoin(folderPath, ...note.rel.split(/[\\/]/))).catch(() => {});
        return;
      }
      const normalize = (s: string) => s.replace(/\.md$/i, "").toLowerCase();
      const targetNorm = normalize(target);

      // Search the tree recursively for a matching .md file
      type TreeNode = { id: string; name: string; type: string; children?: TreeNode[] };
      const findFile = (nodes: TreeNode[]): TreeNode | undefined => {
        for (const n of nodes) {
          if (n.type === "file" && normalize(n.name) === targetNorm) return n;
          // Also match by relative path within the tree (e.g. "subfolder/doc")
          if (n.type === "file" && n.id && normalize(n.id).endsWith(targetNorm)) return n;
          if (n.children) {
            const found = findFile(n.children);
            if (found) return found;
          }
        }
        return undefined;
      };

      const match = findFile(data);
      console.log('[wiki-link] tree search:', { targetNorm, match: match ? { id: match.id, name: match.name } : null, treeSize: data.length });
      if (match) {
        setFileError(null);
        openFileRef.current = match.id;
        const filename = match.name;
        const ext = filename.split(".").pop()?.toLowerCase() ?? "";
        setOpenFileName(filename);
        setSelectedFile([match.id]);
        setPersistedOpenFilePath(match.id);
        onFileOpen?.(filename, ext);
        if (editorRef.current) {
          loadFileIntoEditor(match.id);
        } else {
          pendingLoadRef.current = opensInMarkdownEditor(match.id) ? match.id : null;
        }
      } else if (!noteList.current().length || noteList.resolve(target).kind === "none") {
        // Nothing has that name: ask before creating the note.
        offerToCreateNote(target);
      } else {
        // Fallback: resolve the path relative to the currently open file's directory
        const fileName = target.endsWith(".md") ? target : `${target}.md`;
        const currentDir = openFileRef.current
          ? openFileRef.current.substring(0, openFileRef.current.lastIndexOf("/"))
          : folderPath;
        // Resolve relative paths (../, ./, nested)
        const fullPath = `${currentDir}/${fileName}`;
        const isAbsolute = fullPath.startsWith("/");
        const parts = fullPath.split("/");
        const resolved: string[] = [];
        for (const p of parts) {
          if (p === "..") resolved.pop();
          else if (p !== "." && p !== "") resolved.push(p);
        }
        const resolvedPath = (isAbsolute ? "/" : "") + resolved.join("/");

        console.log('[wiki-link] fallback resolve:', { resolvedPath, currentDir: openFileRef.current ? openFileRef.current.substring(0, openFileRef.current.lastIndexOf("/")) : folderPath });
        // Set the file ref BEFORE loading to prevent remount race
        openFileRef.current = resolvedPath;
        const name = resolvedPath.split("/").pop() ?? fileName;
        setOpenFileName(name);
        setFileError(null);
        loadFileIntoEditor(resolvedPath).then(() => {
          console.log('[wiki-link] loaded successfully:', resolvedPath);
          setSelectedFile([resolvedPath]);
          setPersistedOpenFilePath(resolvedPath);
          onFileOpen?.(name, "md");
        }).catch((err) => {
          console.log('[wiki-link] load FAILED:', resolvedPath, err);
          openFileRef.current = null;
          setOpenFileName(null);
          setFileError(resolvedPath);
        });
      }
    },
    [data, folderPath, setPersistedOpenFilePath, onFileOpen, loadFileIntoEditor, leaveOpenDocument, noteList, openFileByPath, offerToCreateNote],
  );

  // Agent view contract (APP14.AgentViewBridge): Docs view actions for an
  // agent working in this page next to the person.
  useDocsAgent({
    agent: ctx.agent,
    editorRef,
    getFilePath: () => openFileRef.current,
    openFile: openFileByPath,
    getStatus: () => ({
      dirty: isDirtyRef.current,
      saving: pendingFileOperationsRef.current > 0,
      lastSavedAt: null,
      errors: saveProblemRef.current ? [saveProblemRef.current] : [],
    }),
    extension: liveMarkdown.extension,
  });

  const handleFileSelect = useCallback(
    async (ids: string[], node: FileNode, modified?: boolean) => {
      if (isPhantomNode(node)) return; // in-flight upload row — not selectable
      if (modified || ids.length !== 1 || ids[0] !== node.id) {
        setSelectedFile(ids.filter((id) => !!findNodeById(data, id)));
        return;
      }
      if (treeMoveInFlight.current) return;
      if (browserMode && node.type === "file" && openFileRef.current === node.id && blockUnsafeFileChange(node.id)) return;
      if (browserMode && node.type === "file" && openFileRef.current && openFileRef.current !== node.id) {
        if (saveProblemRef.current) return;
        if (pendingFileOperationsRef.current > 0) {
          setCopyProblem("Wait for the current document operation to finish before switching.");
          return;
        }
        if (autoSaveTimerRef.current) {
          clearTimeout(autoSaveTimerRef.current);
          autoSaveTimerRef.current = null;
        }
        const editor = editorRef.current;
        const filePath = openFileRef.current;
        if (editor && isDirtyRef.current) {
          const submitted = textToSave(guardRef.current) ?? readNoteText();
          try {
            await runTrackedFileOperation(() => writeFileContent(filePath, folderPath, submitted, savedMarkdownRef.current));
          } catch {
            protectUnsavedFile(filePath, "The save could not be confirmed. Your edits are still here.");
            return;
          }
          if (saveProblemRef.current || openFileRef.current !== filePath || (textToSave(guardRef.current) ?? submitted) !== submitted) return;
          savedMarkdownRef.current = submitted;
          clearSavedDraft(filePath, submitted);
          reportSubviewDirty(settleSave(submitted));
        }
        setCopyProblem(null);
      }
      // Desktop: leaving the open document saves it first, or asks when its edits cannot be saved
      // (design 6.7). The browser page keeps its own branch above.
      if (!browserMode && node.type === "file" && openFileRef.current && openFileRef.current !== node.id
        && !(await leaveOpenDocument(node.id))) return;

      setSelectedFile([node.id]);
      setFileError(null);
      if (node.type === "file") {
        const ext = node.name.split(".").pop()?.toLowerCase() ?? "";
        // Hide editor if switching to an uncached file (prevents placeholder flicker)
        if (!contentCache.get(node.id)) setIsFileLoaded(false);
        openFileRef.current = node.id;
        setOpenFileName(node.name);
        setPersistedOpenFilePath(node.id);
        onFileOpen?.(node.name, ext);
        // If the editor was just unmounted, defer the load until it remounts.
        if (editorRef.current) {
          loadFileIntoEditor(node.id);
        } else {
          pendingLoadRef.current = opensInMarkdownEditor(node.id) ? node.id : null;
        }
        // Push file switch to navigation history
        if (!NavHistory.isSuppressed()) {
          NavHistory.push({
            path: location.pathname,
            viewMode: currentViewMode,
            tabId: ctxTabId ?? undefined,
            paneId: ctxPaneId ?? undefined,
            resourceState: { openFile: node.id },
            timestamp: Date.now(),
          });
        }
        const payload = {
          id: node.id,
          name: node.name,
          type: node.type,
          size: node.size,
          modifiedAt: node.modifiedAt,
          ext,
          fileUrl: convertFileSrc(node.id),
        };
        setSelectedFileInfo(payload);
      } else {
        setSelectedFileInfo(null);
      }
    },
    [data, setSelectedFile, setPersistedOpenFilePath, onFileOpen, loadFileIntoEditor, setSelectedFileInfo, folderPath, location, currentViewMode, ctxTabId, ctxPaneId, runTrackedFileOperation, reportSubviewDirty, browserMode, protectUnsavedFile, blockUnsafeFileChange, clearSavedDraft, leaveOpenDocument],
  );

  const handleTreeDrop = useCallback(async (folderId: string, ids: string[]) => {
    const destination = folderId || folderPath;
    if (treeMoveInFlight.current || (folderId && findNodeById(data, folderId)?.type !== "folder")) return;
    const paths = ids.filter((id) => {
      const node = findNodeById(data, id);
      return !!node && !isPhantomNode(node);
    });
    if (!paths.length) return;

    let refused = false;
    treeMoveInFlight.current = true;
    setTreeMovePending(true);
    setOperationNotice(null);
    try {
      // As a rename does: the open canvas writes its pending scene first, so a late save cannot
      // reach the old path after the move.
      const openBeforeMove = openFileRef.current;
      if (openBeforeMove && isCanvasPath(openBeforeMove) && paths.some((path) => containsDocsPath(path, openBeforeMove))) {
        await canvasFlushRef.current?.();
      }
      const result = await runTrackedFileOperation(async () => {
        const entries = await adapter.listEntries({ path: destination, basePath: folderPath, depth: 1 }) as FileNode[];
        return moveSelectedDocsEntries({
          paths,
          base: folderPath,
          destination,
          existingNames: entries.map((entry) => entry.name),
          canMove: (path) => {
            const open = openFileRef.current;
            return !open || !containsDocsPath(path, open)
              || !(isDirtyRef.current || saveProblemRef.current || autoSaveTimerRef.current || isLoadingFileRef.current
                || pendingLoadRef.current || pendingFileOperationsRef.current > 1);
          },
          rename: (from, to) => renameEntry(from, to, folderPath).catch((error: unknown) => {
            refused ||= isReadOnlyRefusal(error);
            throw error;
          }),
        });
      });
      if (result.moved.length) {
        const relocate = (path: string) => movedDocsPath(path, result.moved);
        relocateFavorites(result.moved);
        setSelectedFile((previous) => [...new Set(previous.map(relocate))]);
        setExpandedFolders((previous) => [...new Set([...previous.map(relocate), ...(folderId ? [folderId] : [])])]);

        const open = openFileRef.current;
        if (open && relocate(open) !== open) {
          const next = relocate(open);
          const file = findNodeById(data, open);
          const name = pathBasename(next);
          const ext = name.split(".").pop()?.toLowerCase() ?? "";
          openFileRef.current = next;
          setWarningEntry((entry) => entry?.path === open ? { ...entry, path: next } : entry);
          setReviewSourceFile((path) => path === open ? next : path);
          setOpenFileName(name);
          setPersistedOpenFilePath(next);
          setFileError(null);
          onFileOpen?.(name, ext);
          setSelectedFileInfo({ id: next, name, ext, type: "file", size: file?.size ?? null, modifiedAt: file?.modifiedAt ?? null, fileUrl: convertFileSrc(next) });
        }
        for (const { from } of result.moved) contentCache.remove(from);
        const refresh = new Set([destination, ...result.moved.map(({ from }) => pathDirname(from))]);
        for (const path of refresh) void refreshParent(path);
        if (resourceId) {
          sync.markLocalSave();
          void adapter.notifyResourceContentChanged({ resourceId }).catch(console.error);
        }
      }
      if (refused) {
        setOperationNotice(READ_ONLY_NOTICE);
      } else if (result.failed || result.skipped) {
        const details = [
          result.moved.length ? `${result.moved.length} moved.` : "",
          result.skipped ? `${result.skipped} left in place.` : "",
          result.failed ? `${result.failed} could not be moved.` : "",
        ].filter(Boolean);
        setOperationNotice(details.join(" "));
      }
    } catch (error) {
      console.error("Move failed:", error);
      setOperationNotice("Could not move the selected items.");
    } finally {
      treeMoveInFlight.current = false;
      setTreeMovePending(false);
    }
  }, [adapter, contentCache, data, folderPath, onFileOpen, openFileRef, refreshParent, relocateFavorites, renameEntry, resourceId,
    runTrackedFileOperation, setExpandedFolders, setPersistedOpenFilePath, setSelectedFile, setSelectedFileInfo, sync]);

  const handleExpandedChange = useCallback(
    (ids: string[]) => {
      const prev = new Set(expandedFolders);
      for (const id of ids) {
        if (prev.has(id)) continue;
        // A collapsed branch can have cached children that were not included
        // in the background refresh. Keep them visible while checking it.
        if (findNodeById(data, id)?.children) void reloadExpanded(id, ids);
        else void loadChildren(id);
      }
      setExpandedFolders(ids);
    },
    [data, expandedFolders, loadChildren, reloadExpanded, setExpandedFolders],
  );

  // Save on CMD/CTRL+S
  useEffect(() => {
    if (appletVisibility !== "visible") return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "s") {
        e.preventDefault();
        if (browserMode && saveProblemRef.current) return;
        if (!openFileRef.current || !editorRef.current) return;
        // Only an edited note is written, and with the text that edit produced (Source panel text verbatim).
        const md = textToSave(guardRef.current);
        if (md === null) return;
        const filePath = openFileRef.current;
        runTrackedFileOperation(() => saveOpenTextRef.current(filePath, md))
          .then(() => {
            if (browserMode && saveProblemRef.current === filePath) return;
            savedMarkdownRef.current = md;
            if (browserMode) clearSavedDraft(filePath, md);
            // Update cache with resolved HTML for fast tab switching
            const resolvedHtml = editorRef.current?.getHTML() ?? "";
            contentCache.set(filePath, resolvedHtml, md);
            if (openFileRef.current === filePath) reportSubviewDirty(settleSave(md));

          })
          .catch(() => {});
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [appletVisibility, folderPath, reportSubviewDirty, runTrackedFileOperation, browserMode, clearSavedDraft, settleSave]);

  const focusNavSearch = useCallback(() => {
    const input = fileSearchInput.current;
    const active = document.activeElement;
    if (!input || !active || !docsRootRef.current?.contains(active)
      || !active.closest(".comp-docs-nav")) return false;
    input.focus();
    input.select();
    return true;
  }, []);

  // ── In-document find/replace (markdown) ─────────────────────────
  // The shared DocFindPopup drives the MarkdownEditor's search extension
  // directly (setSearchTerm / nextMatch / replaceMatch / …). The editor's
  // own EditorSearchBar is suppressed via `externalSearch` so this popup
  // is the single search UI, same as every other doc type.
  const [mdFind, setMdFind] = useState({
    open: false,
    query: "",
    replace: "",
    caseSensitive: false,
    focusNonce: 0,
  });
  const [mdMatches, setMdMatches] = useState({ current: 0, total: 0 });
  const readMdMatches = useCallback(() => {
    setMdMatches(editorRef.current?.search.count() ?? { current: 0, total: 0 });
  }, []);
  const openMdFind = useCallback(() => {
    setMdFind((f) => ({ ...f, open: true, focusNonce: f.focusNonce + 1 }));
  }, []);
  const closeMdFind = useCallback(() => {
    editorRef.current?.search.clear();
    setMdFind((f) => ({ ...f, open: false }));
    setMdMatches({ current: 0, total: 0 });
    editorRef.current?.focus();
  }, []);
  // Close (and clear highlights) when switching to another file.
  useEffect(() => {
    setMdFind((f) => (f.open ? { ...f, open: false } : f));
    setMdMatches({ current: 0, total: 0 });
  }, [persistedOpenFilePath]);

  // ⌘F for the non-markdown panels — each opens its own DocFindPopup when
  // this nonce bumps (threaded down as the `findNonce` prop).
  const [panelFindNonce, setPanelFindNonce] = useState(0);

  const handleFindShortcut = useCallback(() => {
    if (focusNavSearch()) return;
    const filePath = openFileRef.current;
    if (!filePath || isImagePath(filePath) || sourceFileLanguage(filePath)) return;
    const isMarkdown =
      !isHtmlPath(filePath) &&
      !isPdfPath(filePath) &&
      !isDocxPath(filePath) &&
      !isCanvasPath(filePath) && !isCsvPath(filePath) &&
      !isDbmlPath(filePath) &&
      !isExcelPath(filePath);
    if (isMarkdown) {
      openMdFind();
      return;
    }
    if (isDbmlPath(filePath)) return; // diagram — no in-doc text search
    setPanelFindNonce((n) => n + 1);
  }, [focusNavSearch, openMdFind]);

  useEffect(() => {
    if (appletVisibility !== "visible") return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && (e.key === "f" || e.key === "F")) {
        if (sourceFileLanguage(openFileRef.current ?? "") && !document.activeElement?.closest(".comp-docs-nav")) return;
        e.preventDefault();
        handleFindShortcut();
      }
    };
    window.addEventListener("keydown", onKey);
    let unlisten: (() => void) | undefined;
    let alive = true;
    listen("menu-find", () => handleFindShortcut())
      .then((u) => { if (!alive) u(); else unlisten = u; })
      .catch(() => {});
    return () => {
      window.removeEventListener("keydown", onKey);
      alive = false;
      unlisten?.();
    };
  }, [appletVisibility, handleFindShortcut, openFileRef]);

  useEffect(() => {
    return ctx.viewActivity?.registerCloseFlush?.(async ({ signal }) => {
      await state.flush();
      await flushAppletUiState(ctx);
      const stateStatus = state.getPersistenceStatus?.();
      const uiStatus = getAppletUiPersistenceStatus(ctx);
      if (signal.aborted || !stateStatus || stateStatus.pending || stateStatus.writing || stateStatus.errorCode
        || uiStatus.hydrating || uiStatus.pending || uiStatus.writing || uiStatus.errorCode) {
        throw new Error("APPLET_STATE_FLUSH_INCOMPLETE");
      }
    });
  }, [ctx, state]);

  // Auto-save: debounce writes to disk so edits are never lost
  useEffect(() => {
    const activity = ctx.viewActivity;
    if (!activity) return;
    return activity.registerExitGuard(async ({ signal }) => {
      if (isLoadingFileRef.current || pendingLoadRef.current || autoSaveTimerRef.current || pendingFileOperationsRef.current > 0) {
        return { safe: false, reason: "pending-write" as const };
      }
      if (isDirtyRef.current || unsafeHistoryRef.current) {
        return { safe: false, reason: "dirty" as const };
      }
      try {
        await state.flush();
        await flushAppletUiState(ctx);
      } catch {
        return { safe: false, reason: "state-write" as const };
      }
      if (signal.aborted) return { safe: false, reason: "unknown" as const };
      const stateStatus = state.getPersistenceStatus?.();
      const uiStatus = getAppletUiPersistenceStatus(ctx);
      if (!stateStatus || stateStatus.pending || stateStatus.writing || stateStatus.errorCode
        || uiStatus.hydrating || uiStatus.pending || uiStatus.writing || uiStatus.errorCode) {
        return { safe: false, reason: "state-write" as const };
      }
      if (isLoadingFileRef.current || pendingLoadRef.current || autoSaveTimerRef.current || pendingFileOperationsRef.current > 0) {
        return { safe: false, reason: "pending-write" as const };
      }
      if (isDirtyRef.current || unsafeHistoryRef.current) return { safe: false, reason: "dirty" as const };
      return { safe: true };
    });
  }, [ctx, state]);
  useEffect(() => {
    return () => {
      if (autoSaveTimerRef.current) clearTimeout(autoSaveTimerRef.current);
    };
  }, []);

  // Flush pending edits when this tab becomes inactive (matches ResourceCanvasPage).
  // Ensures disk + resource-updated are up to date before other panes / Place read
  // the file, and clears the debounce timer so the activation safety-net is not
  // blocked by a stale timer id.
  useEffect(() => {
    if (isTabActive) return;
    if (browserMode && saveProblemRef.current) return;
    const fp = openFileRef.current;
    const ed = editorRef.current;
    if (!fp || !ed) return;
    if (autoSaveTimerRef.current) {
      clearTimeout(autoSaveTimerRef.current);
      autoSaveTimerRef.current = null;
    }
    if (sharedNotes.managed(fp)) return; // it saves what nobody else has when its stream closes
    // Only an edited note is written (never the editor's normalized text of an unedited note).
    const md = textToSave(guardRef.current);
    if (md === null) return;
    runTrackedFileOperation(() => saveOpenTextRef.current(fp, md))
      .then(() => {
        if (browserMode && saveProblemRef.current === fp) return;
        if (browserMode) clearSavedDraft(fp, md);
        if (openFileRef.current === fp) {
          savedMarkdownRef.current = md;
          reportSubviewDirty(settleSave(md));

        }
        const resolvedHtml = editorRef.current?.getHTML() ?? "";
        contentCache.set(fp, resolvedHtml, md);
        if (resourceId && !browserMode) {
          sync.markLocalSave();
          adapter.notifyResourceContentChanged({ resourceId }).catch(() => {});
        }
      })
      .catch(() => {});
  }, [isTabActive, folderPath, resourceId, sync, onDirtyChange, runTrackedFileOperation, browserMode, clearSavedDraft, settleSave]);

  // Safety-net reload after tab (re-)activation.
  //
  // Hidden tabs use React <Activity mode="hidden">, which tears down effects
  // (see PaneContent). useResourceSync's `listen` is therefore unsubscribed
  // while inactive — `resource-updated` from another tab/Place embed is
  // missed. Deferring a disk re-read matches ResourceCanvasPage's pattern and
  // picks up edits made while this tab was hidden. Skip if the user has
  // unsaved local edits or a pending auto-save.
  useEffect(() => {
    if (!isTabActive) return;
    const timer = setTimeout(() => {
      if (isLoadingFileRef.current) return;
      if (isDirtyRef.current || autoSaveTimerRef.current || pendingFileOperationsRef.current > 0) return;
      const fp = openFileRef.current;
      if (!fp) return;
      loadFileIntoEditor(fp);
    }, 500);
    return () => clearTimeout(timer);
  }, [isTabActive, loadFileIntoEditor]);

  // Listen for back/forward navigation restoring a file within this resource
  useEffect(() => {
    const handler = async (e: Event) => {
      const detail = (e as CustomEvent).detail;
      if (!detail?.resourceState?.openFile) return;
      // Only respond if this tab is the target
      if (detail.tabId && detail.tabId !== ctxTabId) return;
      const filePath = detail.resourceState.openFile as string;
      if (filePath && filePath !== openFileRef.current) {
        if (!(await leaveOpenDocument(filePath))) return;
        loadFileIntoEditor(filePath);
        openFileRef.current = filePath;
        const fileName = pathBasename(filePath) ?? filePath;
        setOpenFileName(fileName);
        setPersistedOpenFilePath(filePath);
      }
    };
    window.addEventListener("rp:nav-restore", handler);
    return () => window.removeEventListener("rp:nav-restore", handler);
  }, [ctxTabId, loadFileIntoEditor, setPersistedOpenFilePath, leaveOpenDocument]);

  // Listen for mention clicks from the DocsPanel widget
  useEffect(() => {
    const handler = (e: Event) => {
      const { file, line } = (e as CustomEvent).detail ?? {};
      if (!file) return;

      // sourceFile from Rust is relative (e.g. "HOME.md"); node IDs are absolute
      const absPath = `${folderPath}/${file}`;

      const openAndFocus = async () => {
        if (absPath !== openFileRef.current && !(await leaveOpenDocument(absPath))) return;
        // If it's a different file, load it first
        if (absPath !== openFileRef.current) {
          await loadFileIntoEditor(absPath);
          openFileRef.current = absPath;
          const fileName = pathBasename(absPath) ?? file;
          setOpenFileName(fileName);
          setSelectedFile([absPath]);
          setPersistedOpenFilePath(absPath);
          onFileOpen?.(fileName, "md");
        }

        // Scroll to the line in the editor (`line` counts the file's lines; the editor holds the body).
        const ed = editorRef.current;
        if (line && ed) {
          const frontmatterLines = frontmatterRef.current.split("\n").length - 1;
          ed.focusAt(ed.lineOffset(line - frontmatterLines));
        }
      };
      openAndFocus();
    };
    window.addEventListener("rp:docs-open-mention", handler);
    return () => window.removeEventListener("rp:docs-open-mention", handler);
  }, [folderPath, loadFileIntoEditor, setPersistedOpenFilePath, onFileOpen, leaveOpenDocument]);

  const graphWriting = useRef(false);
  async function linkNotes(ids: string[], direction: Direction) {
    const current = openFileRef.current;
    if (!current || !openRel || !projectId || graphWriting.current || isLoadingFileRef.current || saveProblemRef.current) {
      throw new Error("Wait for the current note to finish saving.");
    }
    graphWriting.current = true;
    let written = 0;
    try {
      if (!(await leaveOpenDocument()) || isDirtyRef.current) throw new Error("Save the current note first.");
      const revision = editRevisionRef.current;
      const ensureCurrent = () => {
        if (openFileRef.current !== current || editRevisionRef.current !== revision || saveProblemRef.current) {
          throw new Error("The current note changed. Check the links and try again.");
        }
      };
      ensureCurrent();
      const paths = new Map<string, string>();
      const originals = new Map<string, string>();
      const sources = direction === "to" ? [openRel] : direction === "from" ? ids : [openRel, ...ids];
      for (const id of sources) {
        const path = pathJoin(folderPath, ...id.split("/"));
        paths.set(id, path);
        originals.set(id, (await adapter.readFile({ path, basePath: folderPath })).content);
      }
      const fresh = await adapter.getLinkGraph({ projectId, folderPath });
      const changes = planLinks(fresh, openRel, ids, direction);
      for (const [id, targets] of changes) {
        const path = paths.get(id)!;
        const before = originals.get(id)!;
        const content = appendRelated(before, targets);
        const expectedSha256 = await sha256Hex(before);
        ensureCurrent();
        if (path === current) {
          if (before !== savedMarkdownRef.current) throw new Error("Reload the changed note first.");
          await runTrackedFileOperation(() => saveOpenText(path, content));
        } else {
          await runTrackedFileOperation(() => adapter.writeFile({
            path, basePath: folderPath, content, expectedSha256, __rpExpectedContent: before,
          }));
        }
        written++;
        contentCache.remove(path);
        if (path === current && openFileRef.current === current) {
          if (editRevisionRef.current !== revision) {
            protectUnsavedFile(path, "Links were added while editing. Review your edits before saving.");
            throw new Error("Review the current note before continuing.");
          }
          savedMarkdownRef.current = content;
          if (sharedNotes.managed(current)) {
            sharedNotes.change(before, content);
            syncHeadings();
            continue;
          }
          setNoteContent(content);
          markLoaded(content);
          syncHeadings();
        }
      }
    } catch (error) {
      const reason = error instanceof Error ? error.message : "Could not save links.";
      throw new Error(written ? `Updated ${written} notes. ${reason}` : reason);
    } finally {
      graphWriting.current = false;
      setLinksRev(n => n + 1);
      if (written && resourceId) {
        sync.markLocalSave();
        void adapter.notifyResourceContentChanged({ resourceId }).catch(console.error);
      }
    }
  }

  // Editor content change handler
  const handleEditorChange = useCallback((md: string, origin: EditOrigin = "editor") => {
    if (isLoadingFileRef.current || !openFileRef.current) return;
    // A Viewer changes nothing: what comes here is what others wrote.
    if (isReadOnly()) return;
    editRevisionRef.current += 1;
    // An edit is judged against what the editor reported right after load or save, not against the
    // file text: normalizing can make the editor's text differ from the file without any edit.
    const normalized = origin === "source" ? editorRef.current?.getMarkdown() ?? null : null;
    if (origin === "source") updateNoteWarning(md, normalized);
    const edit = afterEdit(guardRef.current, md, origin, normalized, frontmatterRef.current);
    guardRef.current = edit.guard;
    // `md` is the editor's text (without frontmatter) for a visual edit and the whole file text for a source edit.
    const full = origin === "editor" ? frontmatterRef.current + md : md;
    const shared = sharedNotes.managed(openFileRef.current);
    const dirty = shared
      ? sharedNotes.needsSave(openFileRef.current)
      : edit.dirty || (browserMode && saveProblemRef.current === openFileRef.current);
    if (dirty) unsafeHistoryRef.current = true;
    reportSubviewDirty(dirty);
    // Sync source panel if visible
    // Keep content cache fresh for instant tab switching
    const rawHtml = editorRef.current?.getHTML() ?? "";
    const filePath = openFileRef.current;
    contentCache.set(filePath, rawHtml, full);
    if (browserMode && dirty && draftStore) {
      const revision = ++draftWriteRevisionRef.current;
      // Start the delay when writes become pending; later edits do not
      // restart it, so a slow store still shows the notice while typing.
      if (!draftSavingTimerRef.current) {
        draftSavingTimerRef.current = setTimeout(() => {
          draftSavingTimerRef.current = null;
          if (draftSettledRevisionRef.current !== draftWriteRevisionRef.current) setDraftSaving(true);
        }, DRAFT_SAVING_NOTICE_DELAY_MS);
      }
      const settle = () => {
        if (draftWriteRevisionRef.current !== revision) return;
        draftSettledRevisionRef.current = revision;
        if (draftSavingTimerRef.current) {
          clearTimeout(draftSavingTimerRef.current);
          draftSavingTimerRef.current = null;
        }
        setDraftSaving(false);
      };
      void draftStore.write(filePath, full).then(settle).catch(() => {
        settle();
        setDraftStorageUnavailable(true);
      });
    }

    // Debounced auto-save to disk
    if (dirty && !shared && !(browserMode && saveProblemRef.current === filePath)) {
      if (autoSaveTimerRef.current) clearTimeout(autoSaveTimerRef.current);
      autoSaveTimerRef.current = setTimeout(() => {
        autoSaveTimerRef.current = null;
        if (sharedNotes.managed(filePath)) return;
        // The latest pending text, not the closure's: the user may have reverted to the loaded state.
        const text = openFileRef.current === filePath ? textToSave(guardRef.current) : null;
        if (text === null) return;
        console.log(`[content-change] docs save START resourceId=${resourceId}`);
        runTrackedFileOperation(() => saveOpenTextRef.current(filePath, text))
          .then(() => {
            if (browserMode && saveProblemRef.current === filePath) return;
            if (browserMode) clearSavedDraft(filePath, text);
            // Only update if the file hasn't changed while we were saving
            if (openFileRef.current === filePath) {
              savedMarkdownRef.current = text;
              reportSubviewDirty(settleSave(text));

            }
            if (resourceId && !browserMode) {
              // Mark right before notify so the suppression window isn't
              // eaten by the file-write latency.
              sync.markLocalSave();
              console.log(`[content-change] docs save OK, invoking notify resourceId=${resourceId}`);
              adapter
                .notifyResourceContentChanged({ resourceId })
                .then(() => console.log(`[content-change] docs notify OK`))
                .catch((e) => console.error(`[content-change] docs notify FAILED:`, e));
            } else if (!resourceId) {
              console.warn(`[content-change] docs save OK but no resourceId prop — cannot notify`);
            }
          })
          .catch(() => {});
      }, 1000);
    }
  }, [reportSubviewDirty, folderPath, resourceId, sync, runTrackedFileOperation, browserMode, draftStore, clearSavedDraft, settleSave, updateNoteWarning, sharedNotes]);

  // The editor does not catch a failed image save, so it is said here; "" inserts nothing.
  const saveEditorImage = useCallback(async (file: File, ext: string): Promise<string> => {
    try {
      return await saveImageToMedia(file, ext);
    } catch (error) {
      console.error("[docs] image save failed:", error);
      setOperationNotice(failureNotice("Could not add the image", error));
      return "";
    }
  }, [saveImageToMedia]);

  // Image paste handler
  const handleImagePaste = useCallback(async (file: File): Promise<string> => {
    const ext = file.type.split("/")[1]?.replace("jpeg", "jpg") || "png";
    return saveEditorImage(file, ext);
  }, [saveEditorImage]);

  // Image drop handler (HTML5 DnD, not Tauri native)
  const handleImageDrop = useCallback(async (file: File): Promise<string> => {
    const ext = file.name.split(".").pop()?.toLowerCase() || "png";
    return saveEditorImage(file, ext);
  }, [saveEditorImage]);

  // The disk picker remains available for a single image at the caret.
  const handleImageInsert = useCallback(async (): Promise<string | null> => {
    const selected = await openDialog({
      multiple: false,
      filters: [{ name: "Images", extensions: ["png", "jpg", "jpeg", "gif", "webp", "svg"] }],
    });
    if (!selected) return null;
    try {
      const [copiedPath] = await copyImagesToMedia([String(selected)]);
      if (!copiedPath) throw new Error("The selected image could not be copied.");
      return convertFileSrc(copiedPath);
    } catch (error) {
      console.error("[docs] image insert failed:", error);
      setOperationNotice(failureNotice("Could not add the image", error));
      return null;
    }
  }, [copyImagesToMedia]);

  type MediaTarget =
    | { kind: "markdown"; target: ReturnType<typeof captureImageTarget>; replace?: { from: number; to: number; alt: string } }
    | { kind: "canvas"; path: string | null; insert: (asset: DocsMediaAsset) => Promise<boolean> };
  const [mediaLibraryMode, setMediaLibraryMode] = useState<"manage" | MediaTarget["kind"] | null>(null);
  const [mediaLibraryInitialPath, setMediaLibraryInitialPath] = useState<string | null>(null);
  const [mediaLibraryInitialAlt, setMediaLibraryInitialAlt] = useState("");
  const mediaTarget = useRef<MediaTarget | null>(null);
  const openMediaLibrary = useCallback(() => {
    mediaTarget.current = null;
    setMediaLibraryInitialPath(null);
    setMediaLibraryInitialAlt("");
    setMediaLibraryMode("manage");
  }, []);
  const openMarkdownMediaLibrary = useCallback(() => {
    const target = captureImageTarget();
    if (!target.isCurrent()) return;
    mediaTarget.current = { kind: "markdown", target };
    setImageNotice(null);
    setMediaLibraryInitialPath(null);
    setMediaLibraryInitialAlt("");
    setMediaLibraryMode("markdown");
  }, [captureImageTarget]);
  const openImageMediaLibrary = useCallback((image: { src: string; from: number; to: number; alt: string }) => {
    const assetPath = imageMarkdownSrcToPath(image.src, folderPath);
    if (!assetPath) return;
    const target = captureImageTarget();
    if (!target.isCurrent()) return;
    mediaTarget.current = { kind: "markdown", target, replace: { from: image.from, to: image.to, alt: image.alt } };
    setImageNotice(null);
    setMediaLibraryInitialPath(assetPath);
    setMediaLibraryInitialAlt(image.alt);
    setMediaLibraryMode("markdown");
  }, [captureImageTarget, folderPath]);
  const openCanvasMediaLibrary = useCallback((insert: (asset: DocsMediaAsset) => Promise<boolean>) => {
    mediaTarget.current = { kind: "canvas", path: openFileRef.current, insert };
    setMediaLibraryInitialPath(null);
    setMediaLibraryInitialAlt("");
    setMediaLibraryMode("canvas");
  }, []);
  const closeMediaLibrary = useCallback(() => {
    mediaTarget.current = null;
    setMediaLibraryInitialPath(null);
    setMediaLibraryInitialAlt("");
    setMediaLibraryMode(null);
  }, []);
  useEffect(() => () => { mediaTarget.current = null; }, []);

  // The role changed while the page is open (kept in a ref: only the change itself runs it).
  const roleChangedRef = useRef<() => void>(() => {});
  roleChangedRef.current = () => {
    const open = openFileRef.current;
    // A change refused a moment before the role arrived said the sentence that now stands by itself, or is over.
    const unlessNotice = (text: string | null) => text === READ_ONLY_NOTICE ? null : text;
    setOperationNotice(unlessNotice);
    setCopyProblem(unlessNotice);
    if (!readOnly) {
      // Edits refused before are still in the editor; the next change or leaving the note saves them.
      if (saveProblem === READ_ONLY_NOTICE) {
        saveProblemRef.current = null;
        setSaveProblem(null);
      }
      return;
    }
    // What was about to write is closed.
    setNewDocumentFolder(null);
    setInlineInput(null);
    setConfirmDelete(null);
    setCreateLinkTarget(null);
    setLinkUrlDialog(null);
    setPicker(null);
    setCtxMenu(null);
    closeStockPicker();
    if (mediaTarget.current) closeMediaLibrary();
    // Unsaved text is kept to be copied. A PDF's changes are in its file already.
    if (open && (textEditorOpenRef.current || panelFlushRef.current) && (isDirtyRef.current || autoSaveTimerRef.current)) {
      protectUnsavedFile(open, READ_ONLY_NOTICE);
    }
  };
  useEffect(() => { roleChangedRef.current(); }, [readOnly]);

  const listMediaAssets = useCallback((signal: AbortSignal) => listDocsMediaAssets(adapter, folderPath, signal), [adapter, folderPath]);
  const importMediaAssets = useCallback(async () => {
    const selected = await openDialog({
      multiple: true,
      filters: [{ name: "Images", extensions: [...IMAGE_EXTENSIONS] }],
    });
    const paths = (Array.isArray(selected) ? selected : selected ? [String(selected)] : []).filter(isImagePath);
    if (!paths.length) return false;
    const copied = await copyImagesToMedia(paths);
    if (copied.length !== paths.length) throw new Error("Some selected images could not be added. Refresh to see which files were copied.");
    return true;
  }, [copyImagesToMedia]);

  const insertMediaAsset = useCallback(async (asset: DocsMediaAsset, alt: string) => {
    const target = mediaTarget.current;
    if (!target) return;
    const isCurrent = () => mediaTarget.current === target &&
      (target.kind === "markdown" ? target.target.isCurrent() : target.path === openFileRef.current);
    if (!isCurrent()) throw new Error("The original document is no longer open.");
    const siblings = await adapter.listEntries({ path: pathDirname(asset.path), basePath: folderPath, depth: 1 });
    if (!siblings.some(({ id, type }) => id === asset.path && type === "file")) {
      throw new Error("This image moved or was removed. Refresh the media library.");
    }
    let shared = asset;
    if (!isDocsMediaPath(asset.relativePath) && !browserMode) {
      const [path] = await copyImagesToMedia([asset.path]);
      if (!path) throw new Error("The image could not be copied to the media library.");
      shared = { ...asset, path, relativePath: docsRelativePath(path, folderPath), name: pathBasename(path) };
    }
    if (!isCurrent()) throw new Error("The original document is no longer open.");
    const inserted = target.kind === "canvas"
      ? await target.insert(shared)
      : target.replace
        ? (() => {
            const editor = editorRef.current;
            const url = convertFileSrc(shared.path);
            if (!editor || !url) return false;
            editor.insertImageAt({ from: target.replace.from, to: target.replace.to }, url, alt || target.replace.alt);
            return true;
          })()
        : target.target.editor?.insertImage(convertFileSrc(shared.path), alt);
    if (!inserted) throw new Error("Could not insert the image in the document.");
    if (mediaTarget.current === target) closeMediaLibrary();
  }, [adapter, browserMode, closeMediaLibrary, copyImagesToMedia, folderPath]);

  // Delete a tree entry (after the user confirms in the ConfirmDialog).
  const performDelete = useCallback(
    async (node: FileNode) => {
      try {
        await deleteDocsEntryAndNotify({
          deleteEntry,
          path: node.id,
          basePath: folderPath,
          resourceId,
          sync,
          adapter,
          onDeleted: () => {
            contentCache.remove(node.id);
            setSelectedFile((previous) => previous.filter((path) => !containsDocsPath(node.id, path)));
            const open = openFileRef.current;
            if (open && containsDocsPath(node.id, open)) {
              if (isDirtyRef.current || autoSaveTimerRef.current) {
                protectUnsavedFile(open, "This document moved to the Trash. Your open edits are still here.");
              } else {
                closeOpenFile(open);
              }
            }
            refreshParent(pathDirname(node.id));
          },
        });
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        setOperationNotice(isReadOnlyRefusal(error) ? reason : `Could not move "${node.name}" to the Trash. ${reason}`);
        refreshParent(pathDirname(node.id));
      }
    },
    [
      adapter,
      closeOpenFile,
      contentCache,
      deleteEntry,
      folderPath,
      openFileRef,
      protectUnsavedFile,
      refreshParent,
      resourceId,
      setSelectedFile,
      sync,
    ],
  );

  // Context menu items (shared by the in-page menu and the host sidebar menu)
  // New file / New folder inside a folder: the folder's context menu and its "+" button.
  const buildFolderAddMenuItems = useCallback(
    (node: FileNode): ContextMenuItem[] => {
      if (readOnly) return [];
      const expand = () => {
        if (!expandedFolders.includes(node.id)) {
          setExpandedFolders((prev) => [...prev, node.id]);
          loadChildren(node.id);
        }
      };
      return [
        {
          label: "New file",
          icon: FilePlus,
          onAction: () => {
            expand();
            setNewDocumentFolder(node.id);
          },
        },
        {
          label: "New folder",
          icon: FolderPlus,
          onAction: () => {
            expand();
            setInlineInput({ parentPath: node.id, type: "folder" });
          },
        },
      ];
    },
    [readOnly, expandedFolders, loadChildren],
  );

  // What an agent is handed: the same request for "Copy context" and for dragging the row.
  const contextPlace = useMemo(
    () => (resourceId ? { resourceId, projectId, folderPath } : null),
    [resourceId, projectId, folderPath],
  );
  const copyRpidMenuItem = useCallback(
    (nodes: FileNode[]): ContextMenuItem => ({
      label: "Copy context",
      icon: CopyContextIcon,
      disabled: !contextPlace,
      onAction: () => {
        if (!contextPlace) return;
        void copyContext(ctx.sdk, itemsContext(contextPlace, nodes.map(({ id, type }) => ({ path: id, type })))).then(
          (rpid) => showToast({ title: rpid ? `Copied ${rpid}` : "Copied without an rpid", severity: "success" }),
          (error: unknown) => showToast({ title: "Could not copy the rpid", message: String(error), severity: "error" }),
        );
      },
    }),
    [contextPlace, ctx.sdk, showToast],
  );

  const pasteInto = useCallback(async (destination: string) => {
    try {
      const paths = await readFilesFromClipboard();
      if (paths.length === 0) return;
      await copyFiles(paths, destination, folderPath);
      reloadFolder(destination);
    } catch (error) {
      console.error("[docs] paste failed:", error);
      setOperationNotice(failureNotice("Could not paste", error));
    }
  }, [copyFiles, folderPath, readFilesFromClipboard, reloadFolder]);

  const buildNodeMenuItems = useCallback(
    (node: FileNode): ContextMenuItem[] => {
      if (isPhantomNode(node)) return []; // in-flight upload row — no context menu
      if (treeMoveInFlight.current) return [];
      const selection = selectedFile.includes(node.id)
        ? selectedFile.flatMap((id) => {
          const item = findNodeById(data, id);
          return item && !isPhantomNode(item) ? [item] : [];
        })
        : [];
      if (selection.length > 1) {
        const paths = selection.map(({ id }) => id);
        const roots = selectedRoots(paths);
        const items: ContextMenuItem[] = [
          copyRpidMenuItem(selection),
          { label: "", separator: true, onAction: () => {} },
          { label: "Copy files", icon: Copy, onAction: () => copyFilesToClipboard(roots) },
          { label: "Copy paths", icon: Clipboard, onAction: () => navigator.clipboard.writeText(paths.join("\n")) },
        ];
        if (!readOnly) {
          items.push(
            { label: "", separator: true, onAction: () => {} },
            { label: `Move ${selection.length} items to Trash`, icon: Trash2, danger: true, onAction: () => setConfirmDelete(selection) },
          );
        }
        if (onOpenInNewTab && selection.every(({ type }) => type === "file")) {
          items.splice(2, 0, {
            label: "Open in new tabs",
            icon: SquareArrowOutUpRight,
            onAction: () => {
              for (const item of selection) onOpenInNewTab(item.id, item.name, {
                openFilePath: item.id,
                selectedFile: [item.id],
                expandedFolders,
                navigatorWidth: navWidth,
                navigatorCollapsed: navCollapsed,
              });
            },
          });
        }
        return items;
      }
      const items: ContextMenuItem[] = [];

      items.push(copyRpidMenuItem([node]), { label: "", separator: true, onAction: () => {} });

      if (node.type === "file") {
        const relative = docsRelativePath(node.id, folderPath);
        const added = favorites.includes(relative);
        items.push({
          label: added ? "Remove from Favorites" : "Add to Favorites",
          icon: added ? StarOff : Star,
          onAction: () => {
            changeFavorites((paths) => added ? paths.filter((path) => path !== relative) : [...new Set([...paths, relative])]);
            if (!added) setFavoritesCollapsed(false);
          },
        });
      }

      if (node.type === "file" && onOpenInNewTab) {
        items.push({
          label: "Open in New Tab",
          icon: SquareArrowOutUpRight,
          onAction: () => onOpenInNewTab(node.id, node.name, {
            openFilePath: node.id,
            selectedFile: [node.id],
            expandedFolders,
            navigatorWidth: navWidth,
            navigatorCollapsed: navCollapsed,
          }),
        });
      }

      if (node.type === "folder") {
        const add = buildFolderAddMenuItems(node);
        if (add.length > 0) items.push(...add, { label: "", separator: true, onAction: () => {} });
        items.push(
          {
            label: "Refresh",
            icon: RefreshCw,
            onAction: () => reloadFolder(node.id),
          },
        );
      } else if (!readOnly) {
        const parentPath = pathDirname(node.id);
        items.push(
          {
            label: "New file",
            icon: FilePlus,
            onAction: () => setNewDocumentFolder(parentPath),
          },
          {
            label: "New folder",
            icon: FolderPlus,
            onAction: () => setInlineInput({ parentPath, type: "folder" }),
          },
        );
      }

      items.push(
        { label: "", separator: true, onAction: () => {} },
        {
          label: "Copy Path",
          icon: Copy,
          onAction: () => navigator.clipboard.writeText(node.id),
        },
      );

      if (node.type === "file") {
        items.push({
          label: "Copy Name",
          icon: Clipboard,
          onAction: () => navigator.clipboard.writeText(node.name),
        });
      }

      items.push(
        {
          label: "Reveal in Finder",
          icon: ExternalLink,
          onAction: () => revealItemInDir(node.id),
        },
        { label: "", separator: true, onAction: () => {} },
        {
          label: "Copy",
          icon: Copy,
          onAction: () => copyFilesToClipboard([node.id]),
        },
      );

      if (readOnly) return items;

      if (node.type === "folder") {
        items.push({
          label: "Paste",
          icon: ClipboardPaste,
          onAction: () => pasteInto(node.id),
        });
      }

      items.push(
        { label: "", separator: true, onAction: () => {} },
        {
          label: "Rename",
          icon: Pencil,
          onAction: () => {
            const parentPath = pathDirname(node.id);
            setInlineInput({
              parentPath,
              type: "rename",
              originalPath: node.id,
              originalName: node.name,
              isFolder: node.type === "folder",
            });
          },
        },
        {
          label: "Move to Trash",
          icon: Trash2,
          danger: true,
          onAction: () => setConfirmDelete([node]),
        },
      );

      return items;
    },
    [data, selectedFile, folderPath, expandedFolders, loadChildren, reloadFolder, onOpenInNewTab,
      navWidth, navCollapsed, copyRpidMenuItem, copyFilesToClipboard, pasteInto,
      favorites, changeFavorites, setFavoritesCollapsed, buildFolderAddMenuItems, readOnly],
  );

  // Context menu handler
  const handleContextMenu = useCallback(
    (node: FileNode, event: React.MouseEvent) => {
      event.stopPropagation();
      if (isPhantomNode(node)) return; // in-flight upload row — no context menu
      if (treeMoveInFlight.current) return;
      const selection = selectedFile.includes(node.id)
        ? selectedFile.flatMap((id) => {
          const item = findNodeById(data, id);
          return item && !isPhantomNode(item) ? [item] : [];
        })
        : [];
      if (selection.length <= 1 && !selectedFile.includes(node.id)) setSelectedFile([node.id]);
      const items = buildNodeMenuItems(node);
      if (items.length === 0) return;
      setCtxMenu({ x: event.clientX, y: event.clientY, items });
    },
    [data, selectedFile, setSelectedFile, buildNodeMenuItems],
  );

  // Empty-space context menu items (shared by the in-page menu and the host sidebar menu)
  const buildEmptyMenuItems = useCallback(
    (): ContextMenuItem[] => {
      const parentPath = folderPath;
      const syncItems = buildStatusMenuItems();
      const refresh: ContextMenuItem = { label: "Refresh", icon: RefreshCw, onAction: () => reloadFolder(parentPath) };
      const reveal: ContextMenuItem = { label: "Reveal in Finder", icon: ExternalLink, onAction: () => revealItemInDir(parentPath) };
      if (readOnly) return [refresh, { label: "", separator: true, onAction: () => {} }, reveal];
      return [
        {
          label: "New file",
          icon: FilePlus,
          onAction: () => setNewDocumentFolder(parentPath),
        },
        {
          label: "New folder",
          icon: FolderPlus,
          onAction: () => setInlineInput({ parentPath, type: "folder" }),
        },
        { label: "", separator: true, onAction: () => {} },
        refresh,
        { label: "", separator: true, onAction: () => {} },
        {
          label: "Paste",
          icon: ClipboardPaste,
          onAction: () => pasteInto(parentPath),
        },
        { label: "", separator: true, onAction: () => {} },
        reveal,
        // Sync stays quiet in the sidebar (no status line while healthy), so its controls,
        // including "Repair sync from this device", stay reachable here.
        ...(syncItems.length > 0
          ? [
            { label: "", separator: true, onAction: () => {} },
            { label: "Sync", icon: Cloud, onAction: () => {}, children: syncItems },
          ]
          : []),
      ];
    },
    [readOnly, folderPath, reloadFolder, pasteInto, buildStatusMenuItems],
  );

  // Empty-space context menu handler
  const handleEmptyContextMenu = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation();
      const items = buildEmptyMenuItems();
      setCtxMenu({ x: e.clientX, y: e.clientY, items });
    },
    [buildEmptyMenuItems],
  );

  const openExternalLink = useCallback((rawUrl: string) => {
    // What is not a web or mail address (javascript:, data:, ...) is not opened.
    const url = normalizeLinkUrl(rawUrl);
    if (!url) return;
    const openExternally = () => {
      const opener = ctx.sdk?.openExternal;
      if (opener) {
        void opener(url).catch(() => {
          window.open(url, "_blank", "noopener,noreferrer");
        });
        return;
      }
      window.open(url, "_blank", "noopener,noreferrer");
    };
    if (/^https?:\/\//i.test(url)) {
      const openTool = ctx.sdk?.workspaces?.openAppletTool;
      if (openTool) {
        void openTool({
          appletId: "@rightplace/browser",
          ...(projectId ? { projectId } : {}),
          seed: { url },
        }).catch(() => openExternally());
        return;
      }
    }
    openExternally();
  }, [ctx.sdk, projectId]);

  // ── Editor right-click context menu ─────────────────────────────
  const handleEditorContextMenu = useCallback(
    (e: MouseEvent) => {
      const ed = editorRef.current;
      const view = ed?.view;
      if (!ed || !view) return;
      const paneItems = (): ContextMenuItem[] => ctxPaneId ? [
        { label: "", separator: true, onAction: () => {} },
        { label: "Split Right", shortcut: "⌘D", onAction: () => { splitPane(ctxPaneId, "right", "/", { title: "New Tab" }); } },
        { label: "Split Down", shortcut: "⌘⇧D", onAction: () => { splitPane(ctxPaneId, "bottom", "/", { title: "New Tab" }); } },
        { label: "", separator: true, onAction: () => {} },
        { label: "Close Tab", shortcut: "⌘W", onAction: () => { if (ctxTabId) closeTab(ctxTabId, ctxPaneId); } },
        { label: "Close Pane", shortcut: "⌘K W", danger: true, onAction: () => { closePane(ctxPaneId); } },
      ] : [];
      // The edit applies only to the text the menu was opened on.
      const doc = view.state.doc;
      const unchanged = () => editorRef.current === ed && ed.view === view && view.state.doc === doc && !view.state.readOnly;

      // ── Table cell context menu (the rendered table; rows and columns are Markdown text) ──
      const cell = (e.target as HTMLElement).closest?.<HTMLElement>("[data-rp-table-row]");
      const tableEl = cell?.closest<HTMLElement>("[data-rp-table-from]");
      if (cell && tableEl && !view.state.readOnly) {
        e.preventDefault();
        const from = Number(tableEl.dataset.rpTableFrom);
        const to = Number(tableEl.dataset.rpTableTo);
        const row = Number(cell.dataset.rpTableRow);
        const col = Number(cell.dataset.rpTableCol);
        const op = (o: TableOp) => () => { if (unchanged()) applyTableOp(view, from, to, o, row, col); };
        const tableItems: ContextMenuItem[] = [
          { label: "Add Row Above", onAction: op("rowAbove") },
          { label: "Add Row Below", onAction: op("rowBelow") },
          { label: "", separator: true, onAction: () => {} },
          { label: "Add Column Left", onAction: op("colLeft") },
          { label: "Add Column Right", onAction: op("colRight") },
          { label: "", separator: true, onAction: () => {} },
          { label: "Delete Row", danger: true, onAction: op("deleteRow") },
          { label: "Delete Column", danger: true, onAction: op("deleteCol") },
          { label: "", separator: true, onAction: () => {} },
          { label: "Delete Table", danger: true, onAction: op("deleteTable") },
          ...paneItems(),
        ];
        setCtxMenu({ x: e.clientX, y: e.clientY, items: tableItems });
        return;
      }

      const items: ContextMenuItem[] = [];

      // A wiki link under the pointer: "Remove link" keeps its shown text.
      const wikiLinkEl = (e.target as HTMLElement).closest?.("[data-wiki-link]");
      if (wikiLinkEl && !view.state.readOnly) {
        const pos = view.posAtDOM(wikiLinkEl, 0);
        const line = view.state.doc.lineAt(pos);
        const WIKI = /\[\[([^\]\n|#]*)(#[^\]\n|]*)?(?:\|([^\]\n]*))?\]\]/g;
        for (let m; (m = WIKI.exec(line.text));) {
          const start = line.from + m.index;
          const end = start + m[0].length;
          if (pos < start || pos > end) continue;
          const displayText = m[3] || m[1];
          items.push({
            label: "Remove link",
            danger: true,
            onAction: () => {
              if (!unchanged()) return;
              view.dispatch({ changes: { from: start, to: end, insert: displayText }, userEvent: "delete.link" });
              view.focus();
            },
          });
          items.push({ label: "", separator: true, onAction: () => {} });
          break;
        }
      }

      const { from, to } = view.state.selection.main;
      const hasSelection = from !== to;
      const selectedText = hasSelection ? view.state.sliceDoc(from, to) : "";

      if (hasSelection && !wikiLinkEl && selectedText.trim() && !view.state.readOnly) {
        const source = openFileRef.current;
        items.push({
          label: "Link to URL",
          onAction: () => {
            const existing = linkAt(view.state, from);
            const editing = existing !== null && from >= existing.textFrom && to <= existing.textTo;
            setLinkUrlDialog({
              text: selectedText,
              initialUrl: editing ? existing.url : "",
              apply: (url) => {
                if (!unchanged() || openFileRef.current !== source) return;
                insertUrlLink(view, from, to, url);
              },
            });
          },
        });
        if (projectId && openRel) {
          const show = (anchor: HTMLElement) => setPicker(prev => prev?.anchor === anchor ? prev : {
            anchor,
            search: query => adapter.listNotes({ projectId, folderPath, linkSource: openRel, query }),
            choose: target => {
              setPicker(null);
              setCtxMenu(null);
              if (!unchanged() || openFileRef.current !== source) return;
              ed.insertWikiLink(from, to, target, selectedText.replace(/\s+/g, " ").trim());
            },
          });
          items.push({
            label: "Link to doc", onAction: () => {},
            customContent: <button type="button" className="flex w-full items-center justify-between text-left"
              aria-haspopup="listbox" onMouseEnter={e => show(e.currentTarget)}
              onMouseDown={e => e.preventDefault()} onClick={e => show(e.currentTarget)}>
              Link to doc <span aria-hidden="true">›</span>
            </button>,
          });
        }
        items.push({ label: "", separator: true, onAction: () => {} });
      }

      // Always handle context menu ourselves (don't bubble to PaneContent)
      e.preventDefault();

      if (hasSelection) {
        if (!view.state.readOnly) {
          items.push({ label: "Cut", shortcut: "\u2318X", onAction: () => { view.focus(); document.execCommand("cut"); } });
        }
        items.push(
          { label: "Copy", shortcut: "\u2318C", onAction: () => { view.focus(); document.execCommand("copy"); } },
        );
      }
      if (view.state.readOnly) {
        // A note that takes no typing takes no Cmd+A either, and a selection by hand reaches only what is drawn.
        items.push({ label: "Copy all", onAction: () => navigator.clipboard.writeText(readNoteText()) });
      } else {
        // The editor holds Markdown text, so a paste is always the clipboard's text.
        items.push({
          label: "Paste",
          shortcut: "\u2318V",
          onAction: async () => {
            const stillOpen = openFileRef.capture();
            const { selection } = view.state;
            try {
              const hostClipboard = browserMode ? undefined : ctx.sdk?.clipboard;
              const text = hostClipboard ? await hostClipboard.read() : await navigator.clipboard.readText();
              if (!text || !stillOpen() || editorRef.current !== ed || !view.state.selection.eq(selection)) return;
              view.focus();
              view.dispatch(view.state.replaceSelection(text), { userEvent: "input.paste", scrollIntoView: true });
            } catch {
              if (stillOpen()) setOperationNotice("Could not read text from the clipboard.");
            }
          },
        });
      }

      items.push(...paneItems());
      setCtxMenu({ x: e.clientX, y: e.clientY, items });
    },
    [browserMode, ctx.sdk?.clipboard, adapter, folderPath, projectId, openRel, ctxPaneId, ctxTabId, openFileRef, splitPane, closeTab, closePane, readNoteText],
  );

  // ── Upload (files and folders) ──────────────────────────────────
  // One Upload: the system picker with files AND folders (Core's
  // `filesAndDirectories` picker; on macOS one panel takes both, on Windows
  // and Linux there is no such system dialog and it is the file picker, with
  // folders brought in by drag and drop). The document and image extension
  // filter limits files only. Each chosen item is copied by Core
  // (copyFiles → localFiles.copyInto, a folder with everything in it; a name
  // already in the folder gets a new one), then given its portable name. A
  // phantom tree row shows copy progress until it finishes.

  // Phantom-row lifecycle helpers.
  const beginPhantom = useCallback((name: string, total: number): string => {
    const id = `${PHANTOM_ID_PREFIX}${uploadCounterRef.current++}`;
    setUploads((prev) => [...prev, { id, name, total, copied: 0 }]);
    return id;
  }, []);
  const bumpPhantom = useCallback((id: string, copied: number, error?: string) => {
    setUploads((prev) => prev.map((u) => (u.id === id ? { ...u, copied, error } : u)));
  }, []);
  const endPhantom = useCallback((id: string) => {
    // Brief settle so the completed bar is visible before it disappears.
    window.setTimeout(() => setUploads((prev) => prev.filter((u) => u.id !== id)), 600);
  }, []);

  const handleUpload = useCallback(async () => {
    let selected: string | string[] | null;
    try {
      selected = await openDialog({
        multiple: true,
        filesAndDirectories: true,
        // ONE combined filter — a filter per kind would restrict mixed
        // selection to a single active filter on Windows; combined lets
        // docs + images be picked together on every platform.
        filters: [
          { name: "Documents & Images", extensions: [...UPLOAD_EXTENSIONS, ...IMAGE_EXTENSIONS] },
        ],
      });
    } catch (e) {
      console.error("[docs] upload dialog failed:", e);
      setOperationNotice(failureNotice("Could not upload", e));
      return;
    }
    if (!selected) return;
    const paths = Array.isArray(selected) ? selected : [selected];
    if (paths.length === 0) return;

    const topName = paths.length === 1 ? pathBasename(paths[0]) : `${paths.length} items`;
    const id = beginPhantom(topName, paths.length);
    const created: string[] = [];
    let copied = 0;
    let firstError: string | undefined;
    for (const p of paths) {
      try {
        const out = await copyFiles([p], folderPath, folderPath);
        if (out?.[0]) created.push(out[0]);
      } catch (e) {
        console.error("[docs] upload copy failed:", p, e);
        setOperationNotice(failureNotice(`Could not upload ${pathBasename(p)}`, e));
        if (!firstError) firstError = e instanceof Error ? e.message : String(e);
      }
      copied += 1;
      bumpPhantom(id, copied, firstError);
    }

    await reloadFolder(folderPath);
    // Prefer the document in a mixed selection. An image-only upload opens its first preview.
    const firstDoc = created.find((p) => {
      const n = pathBasename(p);
      return !!sourceFileLanguage(n) || isHtmlPath(n) || isPdfPath(n) || isDocxPath(n) || isCanvasPath(n) || isCsvPath(n) || isDbmlPath(n) || isExcelPath(n) || /\.(md|markdown)$/i.test(n);
    });
    const first = firstDoc ?? created.find(isImagePath);
    if (first) openFileByPath(first);
    // Open (expand) the uploaded folders; don't select any file inside them.
    const createdNames = new Set(created.map((p) => pathBasename(p)));
    if (createdNames.size > 0) {
      try {
        const folders = await adapter.listEntries({ path: folderPath, basePath: folderPath, depth: 1, foldersOnly: true }, CALLER_PRESENTS_ERROR);
        const folderIds = folders
          .filter((entry) => entry.type === "folder" && createdNames.has(entry.name))
          .map((entry) => `${folderPath}/${entry.name}`);
        if (folderIds.length > 0) {
          setExpandedFolders((prev) => [...prev, ...folderIds.filter((folderId) => !prev.includes(folderId))]);
          for (const folderId of folderIds) loadChildren(folderId);
        }
      } catch (e) {
        console.error("[docs] upload folder listing failed:", e);
      }
    }
    endPhantom(id);
  }, [adapter, beginPhantom, bumpPhantom, endPhantom, copyFiles, folderPath, reloadFolder, openFileByPath, setExpandedFolders, loadChildren]);

  // ── Callbacks for FileNavigator inline create / rename ──────────
  const handleCreateFile = async (name: string, kind: DocumentKind, saveLayout: boolean) => {
    if (!newDocumentFolder) throw new Error("Choose a folder first.");
    if (!(await leaveOpenDocument())) throw new Error("The open document has edits that are not saved.");
    const path = pathJoin(newDocumentFolder, name.normalize("NFC"));
    await runTrackedFileOperation(async () => {
      await adapter.createDocument({ path, basePath: folderPath, kind });
      // "Keep formatting": the new sheet gets its layout file at once.
      if (saveLayout) await adapter.runSheetCommand({ path, basePath: folderPath, command: "docs_csv_turn_on_formatting" });
    });
    refreshParent(newDocumentFolder);
    await openFileByPath(path, { focusNewMarkdown: kind === "Markdown" });
    if (resourceId) {
      sync.markLocalSave();
      void adapter.notifyResourceContentChanged({ resourceId }).catch(console.error);
    }
  };

  const handleCreate = useCallback(async (name: string) => {
    if (inlineInput?.type !== "folder") return;
    const trimmed = name.trim().normalize("NFC");
    if (trimmed) {
      // The same rule and wording as the other name inputs (lib/file-name.ts); the input stays open to fix it.
      const problem = checkEntryName(trimmed, "folder");
      if (problem) {
        setCopyProblem(nameProblemMessage(problem, "name"));
        return;
      }
      try {
        await runTrackedFileOperation(() => createFolder(pathJoin(inlineInput.parentPath, trimmed), folderPath));
        refreshParent(inlineInput.parentPath);
      } catch (error) {
        console.error("Create folder failed:", error);
        setCopyProblem(error instanceof Error ? error.message : String(error));
        return;
      }
    }
    setInlineInput(null);
  }, [inlineInput, createFolder, folderPath, runTrackedFileOperation, refreshParent]);

  // One rename for the tree's inline input and the note's inline title (the title IS the file name).
  // `keepInput` is true for a refusal before anything was renamed (the input stays open to fix it).
  const performRename = useCallback(
    async (
      id: string,
      originalName: string,
      isFolder: boolean,
      newName: string,
      wording: "tree" | "title" = "tree",
    ): Promise<{ ok: true } | { ok: false; message: string; keepInput: boolean }> => {
      let trimmed: string;
      try {
        // The input shows the name without a hidden extension; the rule adds
        // it back (lib/docs-nav.ts renamedEntryName).
        trimmed = renamedEntryName(originalName, newName, isFolder ? "folder" : "file");
      } catch (error) {
        return { ok: false, message: error instanceof Error ? error.message : String(error), keepInput: true };
      }
      const siblings = (pathDirname(id) === folderPath ? data : findNodeById(data, pathDirname(id))?.children ?? []).map((node) => node.name);
      // Same name on macOS and Windows: compare after Unicode NFC and case folding (lib/file-name.ts).
      if (collisionKey(trimmed) !== collisionKey(pathBasename(id)) && siblings.some((name) => collisionKey(name) === collisionKey(trimmed))) {
        const shown = displayName(trimmed, isFolder ? "folder" : "file");
        return {
          ok: false,
          message: wording === "title" ? `A note named "${shown}" already exists.` : `An item named ${shown} already exists.`,
          keepInput: true,
        };
      }
      const openBefore = openFileRef.current;
      const openAffected = Boolean(openBefore && containsDocsPath(id, openBefore));
      if (!isFolder && openBefore === id && isDirtyRef.current) {
        return { ok: false, message: "Save the current edits before renaming this file.", keepInput: true };
      }
      if (isFolder && openAffected && openBefore && saveProblemRef.current === openBefore) {
        return { ok: false, message: "Resolve the current save error before renaming this folder.", keepInput: true };
      }
      const parentPath = pathDirname(id);
      const newPath = pathJoin(parentPath, trimmed);
      // The whole path must stay under the Windows limit on every OS (lib/file-name.ts).
      if (newPath !== id && pathTooLong(newPath)) {
        return { ok: false, message: nameProblemMessage({ code: "too_long" }, wording === "title" ? "title" : "name"), keepInput: true };
      }
      let hadPendingMarkdownAutoSave = false;
      try {
        if (newPath !== id) {
          if (openAffected && openBefore) {
            // Stop any pending autosave against the old path before renaming on disk so
            // it cannot write into (or recreate) the old folder while the rename runs.
            if (autoSaveTimerRef.current) {
              clearTimeout(autoSaveTimerRef.current);
              autoSaveTimerRef.current = null;
              hadPendingMarkdownAutoSave = true;
            }
            if (!browserMode) await guardedWriter.settled(openBefore);
            if (isCanvasPath(openBefore)) await canvasFlushRef.current?.();
          }
          await runTrackedFileOperation(() => renameEntry(id, newPath, folderPath));
          const moves = [{ from: id, to: newPath }];
          const relocate = (path: string) => movedDocsPath(path, moves);
          relocateFavorites(moves);
          setSelectedFile((previous) => [...new Set(previous.map(relocate))]);
          const nextExpanded = [...new Set(expandedFoldersRef.current.map(relocate))];
          setExpandedFolders(nextExpanded);

          if (isCsvPath(id) && isCsvPath(newPath)) {
            if (openBefore === id) sheetRenamedFromRef.current = { from: id, to: newPath };
            // A CSV that is not open: its unsaved edits from an earlier session follow it now.
            else await adapter.runSheetCommand({ path: newPath, basePath: folderPath, command: "docs_csv_follow_rename", args: { from: id } }).catch(console.error);
          }
          if ((isCsvPath(id) || isCanvasPath(id)) && ctx.sdk?.viewState) {
            const kind = isCsvPath(id) ? "csv" : "canvas";
            const old = await ctx.sdk.viewState.get(`${kind}:view:${id}`).catch(() => null);
            if (old) await ctx.sdk.viewState.set(`${kind}:view:${newPath}`, old).catch(console.error);
            // The widths remembered for a sheet without formatting follow the file.
            if (kind === "csv") {
              const widths = await ctx.sdk.viewState.get(colWidthsKey(id)).catch(() => null);
              if (widths) await ctx.sdk.viewState.set(colWidthsKey(newPath), widths).catch(console.error);
            }
          }
          contentCache.relocatePrefix(id, newPath);
          if (openAffected && openBefore) {
            const nextOpen = relocate(openBefore);
            const nextName = pathBasename(nextOpen);
            const nextExt = nextName.split(".").pop()?.toLowerCase() ?? "";
            if (isFolder && isCsvPath(openBefore) && isCsvPath(nextOpen)) {
              sheetRenamedFromRef.current = { from: openBefore, to: nextOpen };
            }
            if (isFolder && (isCsvPath(openBefore) || isCanvasPath(openBefore)) && ctx.sdk?.viewState) {
              const kind = isCsvPath(openBefore) ? "csv" : "canvas";
              const old = await ctx.sdk.viewState.get(`${kind}:view:${openBefore}`).catch(() => null);
              if (old) await ctx.sdk.viewState.set(`${kind}:view:${nextOpen}`, old).catch(console.error);
              if (kind === "csv") {
                const widths = await ctx.sdk.viewState.get(colWidthsKey(openBefore)).catch(() => null);
                if (widths) await ctx.sdk.viewState.set(colWidthsKey(nextOpen), widths).catch(console.error);
              }
            }
            guardedWriter.move(openBefore, nextOpen);
            followedToRef.current = nextOpen;
            openFileRef.current = nextOpen;
            if (lastOpenIdRef.current?.path === openBefore) {
              lastOpenIdRef.current = { ...lastOpenIdRef.current, path: nextOpen };
            }
            setWarningEntry((entry) => entry?.path === openBefore ? { ...entry, path: nextOpen } : entry);
            setReviewSourceFile((path) => path === openBefore ? nextOpen : path);
            setOpenFileName(nextName);
            setPersistedOpenFilePath(nextOpen);
            setFileError(null);
            const prevNode = findNodeById(data, openBefore);
            setSelectedFileInfo({
              id: nextOpen,
              name: nextName,
              ext: nextExt,
              type: "file",
              size: prevNode?.size ?? null,
              modifiedAt: prevNode?.modifiedAt ?? null,
              fileUrl: convertFileSrc(nextOpen),
            });
            onFileOpen?.(nextName, nextExt);
            // If unsaved Markdown edits were buffered when a parent folder was renamed, save them
            // now to the relocated path so editing continues without stale-path errors.
            if (isFolder && /\.md$/i.test(nextOpen) && (isDirtyRef.current || hadPendingMarkdownAutoSave)) {
              const pendingText = textToSave(guardRef.current);
              if (pendingText !== null) {
                void runTrackedFileOperation(() => saveOpenTextRef.current(nextOpen, pendingText)).then(() => {
                  if (openFileRef.current !== nextOpen) return;
                  savedMarkdownRef.current = pendingText;
                  reportSubviewDirty(settleSave(pendingText));
                  if (resourceId) {
                    sync.markLocalSave();
                    adapter.notifyResourceContentChanged({ resourceId }).catch(() => {});
                  }
                }).catch(() => {});
              }
            }
          }
          await reloadExpanded(parentPath, nextExpanded);
          if (resourceId) {
            sync.markLocalSave();
            void adapter.notifyResourceContentChanged({ resourceId }).catch(console.error);
          }
        } else {
          refreshParent(parentPath);
        }
        return { ok: true };
      } catch (e) {
        console.error("Rename failed:", e);
        return { ok: false, message: String(e), keepInput: false };
      }
    },
    [folderPath, data, ctx.sdk, contentCache, refreshParent, reloadExpanded, relocateFavorites, setPersistedOpenFilePath,
      setExpandedFolders, setSelectedFile, setSelectedFileInfo, onFileOpen, guardedWriter, browserMode,
      runTrackedFileOperation, renameEntry, adapter, reportSubviewDirty, settleSave, resourceId, sync],
  );

  const handleRename = useCallback(
    async (id: string, newName: string) => {
      if (!inlineInput) return;
      if (!newName.trim()) { setInlineInput(null); return; }
      const result = await performRename(id, inlineInput.originalName ?? pathBasename(id), !!inlineInput.isFolder, newName);
      if (!result.ok) {
        setCopyProblem(result.message);
        if (result.keepInput) return;
      }
      setInlineInput(null);
    },
    [inlineInput, performRename],
  );

  // The inline title above a note: save the note, then rename the file (editing the title IS renaming).
  const handleTitleCommit = useCallback(
    async (id: string, title: string): Promise<TitleCommitResult> => {
      if (openFileRef.current !== id) return { ok: false, message: "This note is no longer open." };
      if (browserMode && saveProblemRef.current) return { ok: false, message: "Save the current edits before renaming this file." };
      if (autoSaveTimerRef.current) {
        clearTimeout(autoSaveTimerRef.current);
        autoSaveTimerRef.current = null;
      }
      const pending = textToSave(guardRef.current);
      if (pending !== null) {
        try {
          await runTrackedFileOperation(() => saveOpenTextRef.current(id, pending));
        } catch {
          return { ok: false, message: "The note could not be saved, so it was not renamed." };
        }
        if (openFileRef.current === id) {
          savedMarkdownRef.current = pending;
          if (browserMode) clearSavedDraft(id, pending);
          reportSubviewDirty(settleSave(pending));
        }
      }
      const result = await performRename(id, pathBasename(id), false, title, "title");
      return result.ok ? { ok: true } : { ok: false, message: result.message };
    },
    [browserMode, folderPath, runTrackedFileOperation, writeFileContent, clearSavedDraft, reportSubviewDirty, settleSave, performRename],
  );

  const handleInlineCancel = useCallback(() => setInlineInput(null), []);

  // Search result click: open file at the given line
  const handleSearchResultClick = useCallback(
    async (filePath: string, _lineNumber?: number) => {
      if (!(await leaveOpenDocument(filePath))) return;
      setFileError(null);
      openFileRef.current = filePath;
      const filename = pathBasename(filePath);
      const ext = filename.split(".").pop()?.toLowerCase() ?? "";
      setOpenFileName(filename);
      setSelectedFile([filePath]);
      setPersistedOpenFilePath(filePath);
      onFileOpen?.(filename, ext);
      if (editorRef.current) {
        loadFileIntoEditor(filePath);
      } else {
        pendingLoadRef.current = opensInMarkdownEditor(filePath) ? filePath : null;
      }
    },
    [setPersistedOpenFilePath, setSelectedFile, onFileOpen, loadFileIntoEditor, leaveOpenDocument],
  );

  const navSearch = useDocsSidebarSearch({
    folderPath,
    fileTreeRevision,
    listEntries: searchFileEntries,
    onResultClick: handleSearchResultClick,
    selectedPath: persistedOpenFilePath,
    inputRef: fileSearchInput,
  });
  const openFavorite = async (path: string) => {
    const absolute = pathJoin(folderPath, path);
    try {
      const entries = await searchFileEntries({ path: pathDirname(absolute), basePath: folderPath, depth: 1 });
      const entry = entries.find((item) => docsRelativePath(item.id, folderPath) === path);
      if (entry) await handleSearchResultClick(entry.id);
      else setOperationNotice("Could not find the favorite file.");
    } catch {
      setOperationNotice("Could not open the favorite file.");
    }
  };

  // ── Hook target ────────────────────────────────────────────────────────────
  // Register this panel as a frontend handler for the 7 docs-scoped hooks.
  // handlersRef is initialised once and mutated in place so the React Compiler
  // never sees a new object reference and never re-runs the registration effect.
  const DOCS_HOOKS = [
    "docs.selectDoc",
    "docs.getOpenedFile",
    "docs.moveCursor",
    "docs.searchOpened",
    "docs.getSelection",
    "docs.setSelection",
    "docs.insertAtSelection",
  ] as const;

  const handlersRef = useRef<Record<string, (params: any) => Promise<unknown>>>({
    "docs.selectDoc": async ({ path }: { path: string }) => {
      await openFileByPath(path);
      return { openedPath: path };
    },

    "docs.getOpenedFile": async () => {
      const content = editorRef.current?.getMarkdown() ?? "";
      const cursor = editorRef.current?.getCursor() ?? 0;
      return {
        path: openFileRef.current,
        content,
        isDirty: isDirtyRef.current,
        cursor,
      };
    },

    "docs.moveCursor": async ({ offset }: { offset: number }) => {
      editorRef.current?.setCursor(offset);
      return { cursor: editorRef.current?.getCursor() ?? offset };
    },

    "docs.searchOpened": async ({
      query,
      regex,
      caseSensitive,
    }: {
      query: string;
      regex?: boolean;
      caseSensitive?: boolean;
    }) => {
      const matches =
        editorRef.current?.searchInDoc(query, { regex, caseSensitive }) ?? [];
      return { matches };
    },

    "docs.getSelection": async () => {
      return editorRef.current?.getSelection() ?? { from: 0, to: 0, text: "" };
    },

    "docs.setSelection": async ({ from, to }: { from: number; to: number }) => {
      editorRef.current?.setSelection(from, to);
      const sel = editorRef.current?.getSelection() ?? { from, to, text: "" };
      return { from: sel.from, to: sel.to };
    },

    "docs.insertAtSelection": async ({ text }: { text: string }) => {
      if (isReadOnly()) throw new ReadOnlyError();
      editorRef.current?.replaceSelection(text);
      const cursor = editorRef.current?.getCursor() ?? 0;
      if (resourceId) {
        logResourceActivity(resourceId, "Docs", "inserted text at selection", {
          message: `Inserted ${text.length} chars`,
          severity: "info",
          origin: "docs.insertAtSelection",
        });
      }
      return { cursor };
    },
  });

  useMethodTarget({
    resourceId: resourceId ?? "",
    paneId: ctxPaneId ?? undefined,
    handlersRef,
    methods: DOCS_HOOKS as unknown as string[],
  });
  // ── End hook target ─────────────────────────────────────────────────────────

  const hasFile = !!openFileRef.current;
  // HTML files render in the View/Edit HtmlEditorPanel; PDFs in the PdfDocPanel
  // (viewer + edit toolbar, folded in from the standalone PDF applet); CSVs in
  // the CsvDocPanel (editable SmartTable grid); markdown in Tiptap.
  const openIsImage = isImagePath(openFileName ?? openFileRef.current ?? "");
  const openIsHtml = isHtmlPath(openFileName ?? openFileRef.current ?? "");
  const sourceLanguage = sourceFileLanguage(openFileName ?? openFileRef.current ?? "");
  const openIsPdf = isPdfPath(openFileName ?? openFileRef.current ?? "");
  const openIsDocx = isDocxPath(openFileName ?? openFileRef.current ?? "");
  const openIsCanvas = isCanvasPath(openFileName ?? openFileRef.current ?? "");
  const openIsCsv = isCsvPath(openFileName ?? openFileRef.current ?? "");
  const openIsDbml = isDbmlPath(openFileName ?? openFileRef.current ?? "");
  const openIsExcel = isExcelPath(openFileName ?? openFileRef.current ?? "");
  const openPath = openFileRef.current;
  const markdownName = openPath ? pathBasename(openPath) : "";
  const openIsMarkdown = docsKind(markdownName, "file") === "markdown";

  const hasTextEditor = hasFile && !openIsImage && !sourceLanguage && !openIsHtml && !openIsPdf && !openIsDocx && !openIsCanvas && !openIsCsv && !openIsDbml && !openIsExcel;
  textEditorOpenRef.current = hasTextEditor;
  liveMarkdown.host.current = {
    prefix: () => frontmatterRef.current,
    setPrefix: (prefix) => { frontmatterRef.current = prefix; },
    text: () => (editorRef.current?.view ? readNoteText() : null),
    canWrite: () => !readOnly,
    write: async (path, text) => {
      if (renameWaitRef.current?.path === path || typeChangedRef.current === path) return "failed";
      try {
        await runTrackedFileOperation(() => guardedWriter.write(path, text));
      } catch (error) {
        if (error instanceof FileChangedError) return "changed";
        presentSaveRefusal(path, error);
        return "failed";
      }
      if (openFileRef.current === path) {
        savedMarkdownRef.current = text;
        settleSave(text);
        reportSubviewDirty(sharedNotes.needsSave(path));
      }
      if (resourceId) {
        sync.markLocalSave();
        void adapter.notifyResourceContentChanged({ resourceId }).catch(() => {});
      }
      return "written";
    },
    readAgain: (path) => { void readDiskText(path); },
    onState: (path) => {
      if (openFileRef.current !== path) return;
      if (sharedNotes.managed(path)) {
        if (autoSaveTimerRef.current) clearTimeout(autoSaveTimerRef.current);
        autoSaveTimerRef.current = null;
        reportSubviewDirty(sharedNotes.needsSave(path));
      } else if (isReadOnly()) {
        // Alone again, and the file is what counts: the others may have left before they took in its last change.
        const behind = readNoteText() !== savedMarkdownRef.current;
        if (behind && !isDirtyRef.current && !saveProblemRef.current) void loadFileIntoEditor(path);
      } else {
        // Alone again: what is not in the file yet is saved the ordinary way.
        handleEditorChange(readNoteText(), "text");
      }
    },
    onHeld: (path) => {
      contentCache.remove(path);
      if (openFileRef.current !== path) return;
      guardRef.current = { ...guardRef.current, pending: null };
      reportSubviewDirty(false);
    },
    reload: (path) => { if (openFileRef.current === path) void loadFileIntoEditor(path); },
  };
  liveMarkdown.useFile(
    ctx,
    hasTextEditor && openPath ? docsRelativePath(openPath, folderPath) : null,
    hasTextEditor && !browserMode ? openPath : null,
    !readOnly,
  );
  // HTML, DBML and Canvas are keyed by the open session, not the path: a followed rename keeps them
  // mounted (they read the current path from a ref), so their unsaved edits and unmount flush go to
  // the new path and a renamed canvas is not loaded again.
  if (panelSessionRef.current.path !== openFileRef.current) {
    const followed = followedToRef.current !== null && followedToRef.current === openFileRef.current;
    panelSessionRef.current = { path: openFileRef.current, key: followed ? panelSessionRef.current.key : panelSessionRef.current.key + 1 };
    followedToRef.current = null;
    // A hold for a document renamed to another type ends when another file is open.
    if (typeChangedRef.current !== openFileRef.current) typeChangedRef.current = null;
  }
  const panelSessionKey = `session-${panelSessionRef.current.key}`;

  // Prepend phantom (in-flight upload) rows to the tree data. They render
  // greyed-out + disabled with a progress bar via `renderTreeNode`, and are
  // removed once their copy finishes.
  const displayData = useMemo<FileNode[]>(() => {
    if (uploads.length === 0) return data;
    const phantoms: FileNode[] = uploads.map((u) => ({
      // type "file" (not "folder") so FileNavigator renders no expand chevron —
      // expanding would call loadChildren() on this fake path and pop the global
      // error toast. The FolderUp icon (via resolveIcon) conveys "folder upload".
      id: u.id,
      name: u.name,
      type: "file",
      metadata: { phantom: true, ...u },
    }));
    return [...phantoms, ...data];
  }, [uploads, data]);

  // The "+" on a folder row: open the folder and ask for the new file there, as the folder's
  // context menu "New file" does.
  const addToFolder = useCallback((folderId: string) => {
    if (!expandedFolders.includes(folderId)) {
      setExpandedFolders((prev) => [...prev, folderId]);
      loadChildren(folderId);
    }
    setNewDocumentFolder(folderId);
  }, [expandedFolders, setExpandedFolders, loadChildren]);

  // Custom label renderer: phantom rows show a progress bar; real rows keep
  // the default truncated label.
  const renderTreeNode = useCallback(
    ({ node }: { node: FileNode }) => {
      if (isPhantomNode(node)) {
        const meta = node.metadata as unknown as UploadPhantom;
        const pct = meta.total > 0 ? Math.round((meta.copied / meta.total) * 100) : 0;
        return (
          <div className="comp-docs-upload-phantom flex min-w-0 flex-1 items-center gap-2 opacity-70 pointer-events-none">
            <span className="comp-docs-upload-phantom__label truncate text-sm" style={docsSidebarItemStyle}>{node.name}</span>
            <div className="comp-docs-upload-phantom__progress ml-auto flex shrink-0 items-center gap-1.5">
              <div className="comp-docs-upload-phantom__track h-1 w-16 overflow-hidden rounded-full bg-foreground/10">
                <div
                  className="comp-docs-upload-phantom__fill h-full rounded-full bg-primary transition-[width] duration-300"
                  style={{ width: `${pct}%` }}
                />
              </div>
              <span className="comp-docs-upload-phantom__count tabular-nums opacity-70">
                {meta.copied}/{meta.total}
              </span>
            </div>
          </div>
        );
      }
      const path = docsRelativePath(node.id, folderPath);
      const badge = folderSync && folderSyncView
        ? fileBadge(path, node.type === "folder", folderSyncView.on, folderSync.files) : null;
      return (
        <span
          className="comp-docs-nav__row flex min-w-0 flex-1 items-center gap-1.5"
          title={node.name}
          data-rp-id={node.id}
          data-rp-type={node.type === "folder" ? "docs.folder" : "docs.file"}
          data-rp-label={node.name}
          data-rp-source={resourceId ?? undefined}
        >
          {inlineInput?.type === "rename" && inlineInput.originalPath === node.id ? (
            // Docs draws the rename input itself (name without the hidden
            // extension); see components/DocsRenameInput.tsx.
            <DocsRenameInput initial={displayName(node.name, node.type)}
              onConfirm={(name) => void handleRename(node.id, name)} onCancel={handleInlineCancel} />
          ) : (
            <span className="comp-docs-nav__name comp-tree-node__label min-w-0 flex-1 truncate text-sm" style={docsSidebarItemStyle}>
              {displayName(node.name, node.type)}
            </span>
          )}
          {node.type === "folder" && !readOnly && !(inlineInput?.type === "rename" && inlineInput.originalPath === node.id) && (
            <button
              type="button"
              className="comp-docs-nav__add ml-auto"
              title="New file"
              aria-label={`New file in ${node.name}`}
              onClick={(event) => {
                event.stopPropagation();
                addToFolder(node.id);
              }}
              onPointerDown={(event) => event.stopPropagation()}
              onDoubleClick={(event) => event.stopPropagation()}
            >
              <Plus size={12} />
            </button>
          )}
          {badge && (
            <span className="comp-docs-nav__badge-slot ml-auto flex shrink-0 items-center justify-end" data-rp-path={path}>
              <DocsSyncBadge badge={badge} />
            </span>
          )}
        </span>
      );
    },
    [readOnly, folderPath, resourceId, inlineInput, handleRename, handleInlineCancel, folderSync, folderSyncView, addToFolder],
  );

  // Build creating / renamingId props for FileNavigator
  const navigatorCreating = inlineInput && inlineInput.type !== "rename"
    ? { parentId: inlineInput.parentPath, type: inlineInput.type as "file" | "folder" }
    : null;
  // Docs renders the rename input in its own row (renderTreeNode), so the
  // navigator's built-in input stays off.
  const navigatorRenamingId = null;

  const sidebarModelInput = useMemo<BuildDocsSidebarModelInput>(() => ({
    folderPath,
    favorites,
    favoritesCollapsed,
    tree: displayData,
    uploads,
    selectedFile,
    expandedFolders,
    loadingIds,
    search: { query: navSearch.query, results: navSearch.results },
    sync: folderSync && folderSyncView ? { on: folderSyncView.on, files: folderSync.files } : null,
    status: sidebarSyncStatus,
    asideFiles: aside?.files,
    operationNotice,
    copyProblem,
    inlineInput,
    contextPlace,
    readOnly,
  }), [readOnly, folderPath, contextPlace, favorites, favoritesCollapsed, displayData, uploads, selectedFile, expandedFolders, loadingIds,
    navSearch.query, navSearch.results, folderSync, folderSyncView, sidebarSyncStatus, aside, operationNotice, copyProblem, inlineInput]);

  const sidebarHandlers: DocsSidebarHandlers = {
    handleFileSelect: (ids, node, modified) => { void handleFileSelect(ids, node, modified); },
    handleSearchResultClick: (entry) => { void handleSearchResultClick(entry.id); },
    handleExpandedChange,
    loadChildren: (id) => { void loadChildren(id); },
    handleToolbar: (id) => {
      if (id === "newFile") setNewDocumentFolder(folderPath);
      else if (id === "newFolder") {
        navSearch.clear();
        setInlineInput({ parentPath: folderPath, type: "folder" });
      } else if (id === "upload") void handleUpload();
      else if (id === "mediaLibrary") openMediaLibrary();
    },
    buildNodeMenuItems,
    buildAddMenuItems: buildFolderAddMenuItems,
    buildEmptyMenuItems,
    buildStatusMenuItems,
    openAside,
    setFavoritesCollapsed: (collapsed) => setFavoritesCollapsed(collapsed),
    handleTreeDrop: (targetId, ids) => { void handleTreeDrop(targetId, ids); },
    handleRename: (id, name) => { void handleRename(id, name); },
    handleCreate: (name) => { void handleCreate(name); },
    handleInlineCancel,
    setSearchQuery: (query) => navSearch.setQuery(query),
  };

  const { hostSidebar } = useHostSidebar({ ctx, modelInput: sidebarModelInput, handlers: sidebarHandlers });

  // The buttons that only change how a note is shown: they end the editing toolbar, and are all of a Viewer's.
  const noteViewButtons = (
    <>
      <button
        onClick={openMdFind}
        className="comp-docs-search-toggle flex items-center justify-center w-7 h-7 rounded opacity-70 hover:opacity-100 hover:bg-foreground/[0.06]"
        title="Search in document (⌘F)"
      >
        <Search size={14} />
      </button>
      <button
        onClick={() => setShowGraph(!showGraph)}
        aria-pressed={showGraph}
        className="comp-docs-graph-toggle flex items-center justify-center w-7 h-7 rounded opacity-70 hover:opacity-100 hover:bg-foreground/[0.06]"
        title="Graph"
        aria-label="Graph"
      >
        <Network size={14} />
      </button>
      <button
        onClick={() => {
          setReviewSourceFile(null);
          setShowSource(!showSource);
        }}
        className={`comp-docs-source-toggle flex items-center justify-center w-7 h-7 rounded hover:opacity-100 hover:bg-foreground/[0.06] ${showSource ? "opacity-100 bg-foreground/[0.08]" : "opacity-70"}`}
        title="Show Markdown marks"
        aria-pressed={showSource}
      >
        <Code2 size={14} />
      </button>
    </>
  );
  // Edits that a lowered role kept from being saved: their banner says the quiet line's sentence itself.
  const editsRefused = saveProblem === READ_ONLY_NOTICE;

  return (
    <div
      ref={docsRootRef}
      className={`comp-docs-editor relative flex h-full w-full bg-background${dataDropOver ? " comp-docs-editor--data-drop-over" : ""}`}
      data-applet-visibility={appletVisibility}
      style={{
        "--rp-doc-line-width": contentWidthValue(contentWidth),
        "--rp-doc-text-size": `${markdownTextSize}%`,
        "--file-navigator-row-min-height": docsSidebarRowStyle.minHeight,
        "--file-navigator-row-padding-block": `${docsSidebarRowStyle.paddingBlock}px`,
      } as React.CSSProperties}
    >
      {isDragOver && <div className="absolute inset-0 z-50 border-2 border-primary/40 pointer-events-none" />}
      {dataDropOver && <div className="comp-docs-editor__data-drop absolute inset-0 z-50 border-2 border-primary pointer-events-none" />}
      {rootFetchError && (
        <div className="comp-docs-root-error absolute inset-0 z-30 flex flex-col items-center justify-center bg-background/90 gap-2 px-6 pointer-events-none">
          <p className="font-medium opacity-90">Failed to load files</p>
          <p className="opacity-70 text-center break-all">{rootFetchError.message}</p>
        </div>
      )}
      {folderSync && folderSyncView?.screen === "massDelete" && folderSync.status.massDelete && (
        <DocsMassDelete
          hold={folderSync.status.massDelete}
          sharedWithOthers={folderSync.status.sharedWithOthers}
          busy={folderSync.busy}
          onResolve={folderSync.resolveMassDelete}
        />
      )}
      {folderSync && folderSyncView?.screen === "rootUnavailable" && <DocsRootUnavailable />}
      {folderSync && folderSyncView?.screen === "folderTaken" && (
        <DocsFolderTaken
          resourceKey={resourceId ?? folderPath}
          folderName={pathBasename(folderPath) ?? ""}
          canAdopt={folderSync.canAdopt}
          busy={folderSync.busy}
          loadOccupancy={folderSync.folderOccupancy}
          onMerge={folderSync.requestMerge}
          onDecline={folderSync.canDecline ? folderSync.declineAdopt : undefined}
        />
      )}
      {folderSync && folderSyncView?.screen === "folderStopped" && folderSyncView.stopped && <DocsFolderStopped stopped={folderSyncView.stopped} />}
      {/* File tree */}
      {!hostSidebar && (<FileNavigator
        data={displayData}
        selected={selectedFile}
        multiSelect
        appearance="sidebar"
        // Nested rows step in by 10px (owner 2026-12-10: the default 16px read as too much padding).
        indentSize={10}
        // A collapsed folder shows its contents beside it on hover, as the RightPlace sidebar does.
        folderFlyout
        onLoadChildren={loadChildren}
        onSelect={handleFileSelect}
        expanded={expandedFolders}
        onExpand={handleExpandedChange}
        loadingIds={loadingIds}
        renderNode={renderTreeNode}
        resolveIcon={(node) => docsItemIcon(node.name, node.type, { phantom: isPhantomNode(node) }).icon}
        resolveIconClassName={(node) => docsItemIcon(node.name, node.type, { phantom: isPhantomNode(node) }).className}
        onContextMenu={handleContextMenu}
        onEmptyContextMenu={handleEmptyContextMenu}
        onDragOutStart={handleDragOut}
        internalDrag={!readOnly}
        onDrop={readOnly ? undefined : handleTreeDrop}
        dropTargetRef={readOnly ? undefined : dropTargetRef}
        creating={navigatorCreating}
        onCreate={handleCreate}
        onCreateCancel={handleInlineCancel}
        renamingId={navigatorRenamingId}
        onRename={handleRename}
        onRenameCancel={handleInlineCancel}
        resizable
        resizeEdge="right"
        width={navWidth}
        onResize={setNavWidth}
        collapsible
        collapsed={navCollapsed}
        onCollapsedChange={setNavCollapsed}
        collapseToggleSide="start"
        lockFlyout={!!ctxMenu || !!inlineInput || !!newDocumentFolder}
        headerLeading={folderSync && <DocsSyncControl sync={folderSync} files={folderSync.files} />}
        headerActions={
          <div className="comp-docs-nav__actions flex items-center gap-0.5">
            {!readOnly && (
              <>
                <button type="button" className={"comp-docs-nav__action " + sidebarNavigation.action} aria-label="New file" title="New file"
                  onClick={() => setNewDocumentFolder(folderPath)}>
                  <FilePlus size={16} />
                </button>
                <button type="button" className={"comp-docs-nav__action " + sidebarNavigation.action} aria-label="New folder" title="New folder"
                  onClick={() => {
                    navSearch.clear();
                    setInlineInput({ parentPath: folderPath, type: "folder" });
                  }}>
                  <FolderPlus size={16} />
                </button>
                <button type="button" className={"comp-docs-nav__action " + sidebarNavigation.action} aria-label="Upload" title="Upload"
                  onClick={() => void handleUpload()}>
                  <Upload size={16} />
                </button>
              </>
            )}
            <button type="button" className={"comp-docs-nav__action " + sidebarNavigation.action} aria-label="Media library" title="Media library"
              onClick={openMediaLibrary}>
              <Images size={16} />
            </button>
          </div>
        }
        panelContent={{
          toolbar: navSearch.toolbar,
          alternateBody: navSearch.alternateBody,
          beforeTree: (
            <>
              {aside && <DocsAsideLine files={aside.files} onOpen={openAside} />}
              <button type="button" className={"comp-docs-nav__section comp-docs-nav__section--toggle nav-section-title w-full hover:bg-foreground/5 " + sidebarNavigation.row}
                style={docsSidebarRowStyle}
                aria-expanded={!favoritesCollapsed} onClick={() => setFavoritesCollapsed(!favoritesCollapsed)}>
                <span className="mr-auto">Favorites</span>
                {favorites.length > 0 && <span className="comp-docs-nav__favorite-count tabular-nums">{favorites.length}</span>}
                <ChevronRight className={"comp-docs-nav__disclosure shrink-0" + (favoritesCollapsed ? "" : " rotate-90")} size={12} aria-hidden />
              </button>
              {!favoritesCollapsed && (
                <div className="comp-docs-nav__favorites">
                  {favorites.length === 0 && <p className={"comp-docs-nav__empty text-sm text-muted-foreground " + sidebarNavigation.row}>Add favorites from a file’s menu.</p>}
                  {favorites.map((path) => (
                    <div className="comp-docs-nav__favorite flex items-center gap-0.5" key={path}
                      onContextMenu={(event) => {
                        event.preventDefault();
                        event.stopPropagation();
                        const fullPath = pathJoin(folderPath, path);
                        const fileName = pathBasename(path);
                        const items: ContextMenuItem[] = [];
                        if (onOpenInNewTab) {
                          items.push({
                            label: "Open in New Tab",
                            icon: SquareArrowOutUpRight,
                            onAction: () => onOpenInNewTab(fullPath, fileName, {
                              openFilePath: fullPath,
                              selectedFile: [fullPath],
                              expandedFolders,
                              navigatorWidth: navWidth,
                              navigatorCollapsed: navCollapsed,
                            }),
                          });
                        }
                        items.push({
                          label: "Remove from Favorites",
                          icon: StarOff,
                          onAction: () => changeFavorites((paths) => paths.filter((item) => item !== path)),
                        });
                        setCtxMenu({ x: event.clientX, y: event.clientY, items });
                      }}>
                      <button type="button" className={"comp-docs-nav__shortcut min-w-0 flex-1 text-left hover:bg-foreground/5 aria-[current=true]:bg-foreground/10 " + sidebarNavigation.row}
                        style={docsSidebarRowStyle}
                        title={path}
                        aria-current={persistedOpenFilePath && docsRelativePath(persistedOpenFilePath, folderPath) === path ? "true" : undefined}
                        onClick={() => void openFavorite(path)}>
                        <span className="comp-docs-nav__shortcut-indent w-4 shrink-0" aria-hidden />
                        <Star className="comp-docs-nav__favorite-icon shrink-0 text-muted-foreground" size={16} />
                        <span className="truncate text-sm" style={docsSidebarItemStyle}>{displayName(pathBasename(path), "file")}</span>
                      </button>
                      <button type="button" className={"comp-docs-nav__favorite-remove " + sidebarNavigation.action}
                        aria-label={"Remove " + pathBasename(path) + " from Favorites"}
                        onClick={() => changeFavorites((paths) => paths.filter((item) => item !== path))}>
                        <X size={14} />
                      </button>
                    </div>
                  ))}
                </div>
              )}
              <div className={"comp-docs-nav__section comp-docs-nav__section--files nav-section-title mt-1 " + sidebarNavigation.row}
                style={docsSidebarRowStyle}>
                <span className="mr-auto">Files</span>
                {expandedFolders.length > 0 && (
                  <button type="button" className={"comp-docs-nav__action " + sidebarNavigation.action} title="Collapse all folders"
                    style={{ justifyContent: "flex-end" }}
                    aria-label="Collapse all folders" onClick={() => handleExpandedChange([])}>
                    <ChevronRight size={12} aria-hidden />
                  </button>
                )}
              </div>
            </>
          ),
        }}
        fitParent
        className="comp-docs-nav shrink-0"
      />)}

      {/* Editor area */}
      <div className="comp-docs-editor__workspace relative flex min-w-0 flex-1 flex-col overflow-hidden" inert={treeMovePending}>
        {hasTextEditor && (
          <div
            key={readOnly ? "read" : "write"}
            ref={readOnly ? undefined : setToolbarContainer}
            className={`comp-docs-editor__toolbar shrink-0 empty:hidden ${isFileLoaded ? "" : "invisible"}`}
          >
            {readOnly && (
              <div className="comp-docs-editor__read-toolbar flex items-center justify-end px-1" style={{ height: "var(--toolbar-height)" }}>
                {noteViewButtons}
              </div>
            )}
          </div>
        )}
        {/* Floats over the editor so showing it never moves the text. */}
        {browserMode && draftSaving && !draftStorageUnavailable && (
          <div
            className="comp-docs-draft-saving pointer-events-none absolute bottom-3 right-4 z-10 rounded-md border border-border bg-background px-3 py-1.5 text-foreground/70 shadow-sm"
            role="status"
          >
            Saving a recovery copy in this browser…
          </div>
        )}
        <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
          <div className="comp-docs-editor__content relative flex min-w-0 flex-1 flex-col overflow-hidden" style={editorBackgroundStyle}>
            {!editsRefused && <ReadOnlyLine />}
            {operationNotice && (
              <div role="status" className="comp-docs-operation-notice flex items-center gap-2 border-b border-header-border px-2 py-1">
                <span className="flex-1">{operationNotice}</span>
                <button type="button" aria-label="Dismiss file operation message" onClick={() => setOperationNotice(null)}>×</button>
              </div>
            )}
            {imageNotice ? (
              <div role="status" className="comp-docs-editor__image-status flex items-center gap-2 border-b border-header-border px-2 py-1 text-destructive">
                <span className="comp-docs-editor__image-status-message flex-1">{imageNotice}</span>
                <button type="button" aria-label="Dismiss image message" className="comp-docs-editor__image-status-dismiss" onClick={() => setImageNotice(null)}>×</button>
              </div>
            ) : null}
            {browserMode && draftStorageUnavailable && (
              <div className="comp-docs-draft-warning border-b border-border px-3 py-2" role="alert">
                This browser could not keep a recovery copy. Keep this page open until your save is confirmed.
              </div>
            )}
            {browserMode && recoverableDrafts.filter((draft) => draft.path === openFileRef.current).map((draft) => (
              <div key={draft.id} className="comp-docs-draft-recovery flex items-center gap-3 border-b border-border px-3 py-2" role="status">
                <span className="comp-docs-draft-recovery__message flex-1">
                  A recovery copy from {new Date(draft.updatedAt).toLocaleString()} is available in this browser. Compare it with the current file.
                </span>
                <Button size="sm" variant="outline" onClick={() => {
                  if (!navigator.clipboard) {
                    setCopyProblem("Clipboard is unavailable. Keep this page open and try again.");
                    return;
                  }
                  void navigator.clipboard.writeText(draft.content).then(
                    () => setCopyProblem("The recovery copy was copied. Compare it with the current file before pasting."),
                    () => setCopyProblem("The recovery copy could not be copied. Keep this page open and try again."),
                  );
                }}>Copy recovered edits</Button>
              </div>
            ))}
            {(saveProblem || copyProblem || (recoveryPath !== null && recoveryPath === openFileRef.current)) && (
              <div className="comp-docs-save-problem flex items-center gap-3 border-b border-border px-3 py-2" role={(copyProblem ?? saveProblem) === READ_ONLY_NOTICE ? "status" : "alert"}>
                <span className="comp-docs-save-problem__message flex-1">{copyProblem ?? saveProblem ?? "A previous save needs to be checked."}</span>
                {browserMode && (saveProblem || (recoveryPath !== null && recoveryPath === openFileRef.current)) && (
                  <Button size="sm" variant="outline" onClick={() => {
                    if (openFileRef.current) window.dispatchEvent(new CustomEvent("rp:docs-check-save", { detail: { path: openFileRef.current } }));
                  }}>Check last save</Button>
                )}
                {saveProblem && (
                  <Button size="sm" variant="outline" onClick={() => {
                    const text = editorRef.current ? readNoteText() : undefined;
                    if (text === undefined || !navigator.clipboard) {
                      setCopyProblem("Select and copy your edits before leaving this page.");
                      return;
                    }
                    void navigator.clipboard.writeText(text).then(
                      () => setCopyProblem("Your edits were copied. Compare them with the file before reopening."),
                      () => setCopyProblem("Select and copy your edits before leaving this page."),
                    );
                  }}>Copy my edits</Button>
                )}
              </div>
            )}
            {openFileRef.current && sourceLanguage && (
              <SourceFilePanel
                key={openFileRef.current}
                filePath={openFileRef.current}
                folderPath={folderPath}
                language={sourceLanguage}
                readFile={readFileContent}
              />
            )}
            {hasFile && openIsImage && openFileRef.current && (
              <DocsImagePreview key={openFileRef.current} path={openFileRef.current} />
            )}
            {hasFile && openIsHtml && (
              <PreparedHtmlEditorPanel
                key={panelSessionKey}
                ctx={ctx}
                findNonce={panelFindNonce}
                filePath={openFileRef.current as string}
                folderPath={folderPath}
                onOpenFile={openFileByPath}
                onUnavailable={handleUnavailableFile}
                holdSaves={saveProblem !== null && saveProblemRef.current === openFileRef.current}
                readFile={readOpenPanelText}
                writeFile={writeOpenPanelText}
                registerFlush={browserMode ? undefined : registerPanelFlush}
                onDirtyChange={reportSubviewDirty}
                onSaved={() => {
                  if (resourceId) {
                    sync.markLocalSave();
                    adapter.notifyResourceContentChanged({ resourceId }).catch(() => {});
                  }
                }}
              />
            )}
            {hasFile && openIsPdf && (
              <PreparedPdfDocPanel
                key={openFileRef.current ?? "pdf"}
                ctx={ctx}
                findNonce={panelFindNonce}
                path={openFileRef.current as string}
                basePath={folderPath}
                diskRevision={diskRevision}
                onDirtyChange={reportSubviewDirty}
                onFolderChanged={() => reloadFolder(folderPath)}
                onSaved={() => {
                  if (resourceId) {
                    sync.markLocalSave();
                    adapter.notifyResourceContentChanged({ resourceId }).catch(() => {});
                  }
                }}
              />
            )}
            {hasFile && openIsDocx && (
              <PreparedDocxDocPanel
                key={openFileRef.current ?? "docx"}
                ctx={ctx}
                findNonce={panelFindNonce}
                path={openFileRef.current as string}
                basePath={folderPath}
                diskRevision={diskRevision}
                onDirtyChange={reportSubviewDirty}
                onFolderChanged={() => reloadFolder(folderPath)}
                onOpenFile={(p) => { void openFileByPath(p); }}
                onOpenLink={openExternalLink}
                onSaved={() => {
                  if (resourceId) {
                    sync.markLocalSave();
                    adapter.notifyResourceContentChanged({ resourceId }).catch(() => {});
                  }
                }}
              />
            )}
            {hasFile && openIsCanvas && (
              <DocsCanvasHost key={panelSessionKey} ctx={ctx} adapter={adapter}
                filePath={openFileRef.current as string} folderPath={folderPath}
                onImportImages={copyImagesToMedia}
                onOpenMediaLibrary={openCanvasMediaLibrary}
                registerFlush={registerCanvasFlush}
                onSaved={() => {
                  sync.markLocalSave();
                  if (resourceId) void adapter.notifyResourceContentChanged({ resourceId }).catch(console.error);
                }} />
            )}
            {hasFile && openIsCsv && (
              <DocsSheetHost
                key={openFileRef.current ?? "csv"}
                ctx={ctx}
                adapter={adapter}
                filePath={openFileRef.current as string}
                renamedFrom={sheetRenamedFromRef.current?.to === openFileRef.current ? sheetRenamedFromRef.current.from : undefined}
                folderPath={folderPath}
                onUnavailable={handleUnavailableFile}
                onSaved={() => {
                  if (resourceId) {
                    sync.markLocalSave();
                    adapter.notifyResourceContentChanged({ resourceId }).catch(() => {});
                  }
                }}
              />
            )}
            {hasFile && openIsDbml && (
              <PreparedDbmlDocPanel
                key={panelSessionKey}
                ctx={ctx}
                filePath={openFileRef.current as string}
                folderPath={folderPath}
                onUnavailable={handleUnavailableFile}
                readFile={readOpenPanelText}
                writeFile={writeOpenPanelText}
                registerFlush={browserMode ? undefined : registerPanelFlush}
                onDirtyChange={reportSubviewDirty}
                onSaved={() => {
                  if (resourceId) {
                    sync.markLocalSave();
                    adapter.notifyResourceContentChanged({ resourceId }).catch(() => {});
                  }
                }}
              />
            )}
            {hasFile && openIsExcel && (
              <PreparedExcelDocPanel
                key={openFileRef.current ?? "excel"}
                ctx={ctx}
                findNonce={panelFindNonce}
                path={openFileRef.current as string}
                basePath={folderPath}
              />
            )}
            {hasTextEditor && (
              <div className="contents"
                onPointerOver={showGraph ? event => setHoveredWikiLink((event.target as Element).closest<HTMLElement>("[data-wiki-link]")) : undefined}
                onPointerLeave={showGraph ? () => setHoveredWikiLink(null) : undefined}>
              <LiveMarkdownEditor
                ref={editorRef}
                readOnly={readOnly}
                toolbarContainer={readOnly ? unusedToolbar : toolbarContainer}
                scrollHeader={openPath && openIsMarkdown ? (
                  <DocsInlineTitle
                    key={openPath}
                    title={displayName(markdownName, "file")}
                    ref={inlineTitleRef}
                    onCommit={(title) => handleTitleCommit(openPath, title)}
                    onMoveToBody={() => editorRef.current?.focusAt(0)}
                  />
                ) : undefined}
                stateId={
                  persistedOpenFilePath
                    ? `docs:${folderPath}:${persistedOpenFilePath}`
                    : undefined
                }
                sourceMode={showSource}
                onChange={(body) => handleEditorChange(frontmatterRef.current + body, "text")}
                onImageDrop={readOnly ? undefined : handleImageDrop}
                onHtmlImageDrop={() => { htmlDropHandledAtRef.current = Date.now(); }}
                onImageReplace={openImageMediaLibrary}
                onImagePaste={readOnly ? undefined : handleImagePaste}
                onImageInsert={handleImageInsert}
                captureImageInsertionGuard={captureImageInsertionGuard}
                resolveImageSrc={(src) => resolveImageSrc(src, folderPath, isForeign())}
                unresolveImageSrc={(src) => unresolveImageSrc(src, folderPath)}
                onStatsChange={(stats) => {
                  setWordCount(stats.wordCount);
                  setCharCount(stats.charCount);
                }}
                onContextMenu={handleEditorContextMenu}
                onOpenLink={openExternalLink}
                getSlashCommandItems={getSlashCommandItems}
                onWikiLinkClick={handleWikiLinkClick}
                resolveWikiLink={resolveWikiLink}
                getLinkTargets={getLinkTargets}
                onCreateLinkTarget={(target: string) => { void createLinkedNote(target); }}
                onTagClick={handleTagClick}
                onHeadingsChange={setDocHeadings}
                onArrowUpAtTop={() => {
                  if (!inlineTitleRef.current) return false;
                  inlineTitleRef.current.focus();
                  return true;
                }}
                toolbarExtra={
                  <div className="shrink-0 flex items-center gap-0.5">
                    <button
                      type="button"
                      onClick={openStockPicker}
                      className="comp-docs-stock-toggle flex items-center justify-center w-7 h-7 rounded opacity-70 hover:opacity-100 hover:bg-foreground/[0.06]"
                      title="Stock images"
                      aria-label="Stock images"
                    >
                      <ImagePlus size={14} aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      onClick={openMarkdownMediaLibrary}
                      className="comp-docs-media-toggle flex items-center justify-center w-7 h-7 rounded opacity-70 hover:opacity-100 hover:bg-foreground/[0.06]"
                      title="Media library"
                      aria-label="Media library"
                    >
                      <Images size={14} aria-hidden="true" />
                    </button>
                    {noteViewButtons}
                  </div>
                }
                className={isFileLoaded ? "min-h-0 flex-1" : "min-h-0 flex-1 invisible"}
              />
              </div>
            )}
            {hasTextEditor && mdFind.open && (
              <DocFindPopup
                className="absolute right-3 top-2 z-20"
                query={mdFind.query}
                onQueryChange={(q) => {
                  setMdFind((f) => ({ ...f, query: q }));
                  editorRef.current?.search.set(q, mdFind.replace, mdFind.caseSensitive);
                  readMdMatches();
                }}
                matches={mdMatches}
                onNext={() => {
                  editorRef.current?.search.next();
                  readMdMatches();
                }}
                onPrev={() => {
                  editorRef.current?.search.prev();
                  readMdMatches();
                }}
                {...(readOnly ? {} : {
                  replaceValue: mdFind.replace,
                  onReplaceValueChange: (v: string) => {
                    setMdFind((f) => ({ ...f, replace: v }));
                  },
                  onReplaceOne: () => {
                    editorRef.current?.search.replaceOne(mdFind.replace);
                    readMdMatches();
                  },
                  onReplaceAll: () => {
                    editorRef.current?.search.replaceAll(mdFind.replace);
                    readMdMatches();
                  },
                })}
                caseSensitive={mdFind.caseSensitive}
                onCaseSensitiveChange={(v) => {
                  setMdFind((f) => ({ ...f, caseSensitive: v }));
                  editorRef.current?.search.set(mdFind.query, mdFind.replace, v);
                  readMdMatches();
                }}
                focusNonce={mdFind.focusNonce}
                onClose={closeMdFind}
                placeholder="Find in document"
              />
            )}

            {/* File-not-found error */}
            {fileError && (!hasFile || !isFileLoaded) && (
              <div className="flex-1 flex flex-col items-center justify-center gap-2 text-sm">
                <FileX size={32} className="opacity-30" />
                {fileTooLarge === openFileRef.current ? (
                  <span className="comp-docs-file-too-large opacity-70 text-center px-4">
                    This file is too large to open in Docs.<br />
                    Docs opens files up to {DOCS_TEXT_LIMIT_BYTES / (1024 * 1024)} MB.<br />
                    <span className="font-medium break-all">{fileError}</span>
                  </span>
                ) : (
                  <span className="opacity-70 text-center px-4">
                    Unable to read file<br />
                    <span className="font-medium break-all">{fileError}</span>
                  </span>
                )}
                <button
                  className="mt-1 text-xs opacity-70 hover:opacity-80 underline underline-offset-2"
                  onClick={() => setFileError(null)}
                >
                  Dismiss
                </button>
              </div>
            )}

            {/* Empty state */}
            {!hasFile && !fileError && (
              data.length === 0 && !loadingIds.has(folderPath) ? (
                <div className="comp-docs-nav-empty flex-1 flex flex-col items-center justify-center gap-3">
                  <span className="comp-docs-nav-empty__text opacity-70">No files yet</span>
                  {!readOnly && (
                    <Button variant="outline" onClick={() => setNewDocumentFolder(folderPath)}>
                      <FilePlus size={14} /> New file
                    </Button>
                  )}
                </div>
              ) : (
                <div className="comp-docs-nav-empty flex-1 flex items-center justify-center opacity-70">
                  Select a file
                </div>
              )
            )}
          </div>

          {/* The graph column shares the space below the format toolbar. */}
          {showGraph && (
            <DocsGraphView
              key={resourceId ?? folderPath}
              ctx={ctx} adapter={adapter} folderPath={folderPath} projectId={projectId}
              currentNote={openRel} revision={linksRev} onLink={readOnly ? undefined : linkNotes}
              preview={async id => {
                const path = pathJoin(folderPath, ...id.split("/"));
                if (path === openFileRef.current) return textToSave(guardRef.current) ?? savedMarkdownRef.current;
                return (await adapter.readFile({ path, basePath: folderPath })).content;
              }}
              hoveredNoteLink={hoveredWikiLink?.isConnected && hoveredWikiLink.dataset.wikiLink
                ? resolveWikiLink(hoveredWikiLink.dataset.wikiLink)?.path ?? null : null}
              mode={graphMode} onModeChange={setGraphMode}
              width={graphWidth} onWidthChange={setGraphWidth}
              onOpenNote={(rel) => { void openFileByPath(pathJoin(folderPath, ...rel.split("/"))).catch(console.error); }}
              onClose={() => setShowGraph(false)}
            />
          )}
        </div>
      </div>

      <PaneFooterPortal
        label={openFileName ? `${openFileName}${isDirty ? " *" : ""}` : null}
        right={
          <>
            {wordCount != null && (
              <>
                <span>{wordCount} word{wordCount !== 1 ? "s" : ""}</span>
                <span>{charCount} char{charCount !== 1 ? "s" : ""}</span>
              </>
            )}
            {!readOnly && <span className="docs-footer__autosave text-green-400">Auto Save On</span>}
            <span>Markdown</span>
          </>
        }
      />

      {/* Prompt Templates for the whole library (header button). One item goes to an agent
          through "Copy context" in its menu. */}
      {hasAppletPrompts && (
        <PromptTemplatesModal
          open={promptOpen}
          onClose={() => setPromptOpen(false)}
          title="Docs library"
          templates={appletPromptTemplates ?? []}
          builtins={promptBuiltins}
          availableSkills={promptSkills}
          availableTools={promptTools}
          context={appletPromptContext}
          storageKey="docs:applet"
        />
      )}

      {newDocumentFolder && <NewDocumentDialog
        existingNames={(newDocumentFolder === folderPath ? data : findNodeById(data, newDocumentFolder)?.children ?? []).map((node) => node.name)}
        onClose={() => setNewDocumentFolder(null)}
        onCreate={handleCreateFile}
      />}

      {/* Context menu */}
      {picker && <DocLinkPicker request={picker} dismiss={dismissPicker} />}
      {linkUrlDialog && (
        <LinkUrlDialog
          text={linkUrlDialog.text}
          initialUrl={linkUrlDialog.initialUrl}
          onClose={() => setLinkUrlDialog(null)}
          onConfirm={(url) => {
            const dialog = linkUrlDialog;
            setLinkUrlDialog(null);
            dialog.apply(url);
          }}
        />
      )}
      <ContextMenu state={ctxMenu} onClose={() => setCtxMenu(null)} />

      {mediaLibraryMode && (
        <DocsMediaLibrary
          listAssets={listMediaAssets}
          previewUrl={convertFileSrc}
          initialSelectedPath={mediaLibraryInitialPath}
          initialAltText={mediaLibraryInitialAlt}
          replaceImage={mediaTarget.current?.kind === "markdown" && Boolean(mediaTarget.current.replace)}
          onImport={browserMode || readOnly ? undefined : importMediaAssets}
          onInsert={mediaLibraryMode === "manage" ? undefined : insertMediaAsset}
          describeImage={mediaLibraryMode === "markdown"}
          onReveal={browserMode ? undefined : revealItemInDir}
          onClose={closeMediaLibrary}
        />
      )}

      {/* Stock image picker (Stock Images) */}
      <Modal open={stockPickerOpen} onClose={closeStockPicker} maxWidth={880}>
        <Modal.Header>Insert stock image</Modal.Header>
        <Modal.Body className="comp-docs-editor__stock-picker" style={{ height: "60vh" }}>
          <StockImagesPicker callMethod={callStockImages} onPick={handleStockPick} importingId={stockImportId} resourceId={resourceId} />
        </Modal.Body>
      </Modal>

      {/* Leaving a document whose edits could not be saved (design 6.7) */}
      <Modal open={leavePrompt !== null} onClose={() => leavePrompt?.resolve(false)} size="sm"
        aria-label="Discard my edits and open?" className="comp-docs-leave-prompt">
        <Modal.Header>Discard my edits and open?</Modal.Header>
        <Modal.Footer className="comp-docs-leave-prompt__actions">
          <Button className="comp-docs-leave-prompt__stay flex-1" size="lg" variant="outline" autoFocus
            onClick={() => leavePrompt?.resolve(false)}>Stay</Button>
          <Button className="comp-docs-leave-prompt__discard flex-1" size="lg" variant="destructive"
            onClick={() => leavePrompt?.resolve(true)}>Discard</Button>
        </Modal.Footer>
      </Modal>

      {/* A link to a note that does not exist yet */}
      {createLinkTarget !== null && (
        <ConfirmDialog
          open
          title="Create note?"
          description={`"${createLinkTarget}" doesn't exist yet.`}
          confirmLabel="Create note"
          onConfirm={() => {
            const target = createLinkTarget;
            setCreateLinkTarget(null);
            void createLinkedNote(target).then((path) => {
              if (path) return openFileByPath(path, { focusNewMarkdown: true });
            }).catch(() => {});
          }}
          onCancel={() => setCreateLinkTarget(null)}
        />
      )}

      {/* Delete confirmation */}
      {confirmDelete && (
        <ConfirmDialog
          open
          title={confirmDelete.length > 1 ? `Move ${confirmDelete.length} items to the Trash?` : `Move "${confirmDelete[0].name}" to the Trash?`}
          description="You can restore items to their original folder from the system Trash."
          confirmLabel="Move to Trash"
          variant="danger"
          onConfirm={() => {
            const roots = new Set(selectedRoots(confirmDelete.map(({ id }) => id)));
            setConfirmDelete(null);
            void runTrackedFileOperation(async () => {
              const open = openFileRef.current;
              if (open && [...roots].some((path) => containsDocsPath(path, open))) {
                if (!(await leaveOpenDocument(undefined, { allowDiscard: false }))) {
                  setOperationNotice("Save the open document before moving it to the Trash.");
                  return;
                }
              }
              for (const node of confirmDelete) {
                if (roots.has(node.id)) await performDelete(node);
              }
            });
          }}
          onCancel={() => setConfirmDelete(null)}
        />
      )}
    </div>
  );
}
