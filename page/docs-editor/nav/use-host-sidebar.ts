// Publishes Docs' sidebar model to the host (`ctx.sdk.workspaces.setSidebar`) while
// this primary editor is mounted, and maps the host's sidebar actions back to the
// panel's existing handlers. The page keeps all file logic; this module only maps
// current state to the generic host model and routes actions to callbacks.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AppletCtx, SidebarAction, SidebarBlock, SidebarItem, SidebarMenuItem, SidebarModel, SidebarToolbarItem, SidebarTone } from "@rightplace/applet-sdk/v2";
import { findNodeById, type FileNode } from "@rightplace/file-navigator";
import type { ContextMenuItem } from "@rightplace/ui";
import type { DocsSidebarSearchResult } from "../components/DocsSidebarSearch.js";
import { docsItemIcon, docsRelativePath, displayName } from "../lib/docs-nav.js";
import { fileBadge, type FileBadge, type FileStatesView } from "../lib/docs-sync.js";
import { SYNC_STRINGS, asideText } from "../lib/sync-status-strings.js";
import { itemsContext, type ContextRequest, type DocsPlace } from "../lib/copy-context.js";
import { pathBasename, pathJoin } from "../lib/path-utils.js";

export interface DocsSidebarUpload {
  id: string;
  name: string;
  total: number;
  copied: number;
  error?: string;
}

export interface DocsSidebarInlineInput {
  type: "folder" | "file" | "rename";
  parentPath: string;
  originalPath?: string;
}

export interface DocsSidebarSyncStatus {
  text: string;
  tone?: "default" | "muted" | "attention";
  title?: string;
  menu?: boolean;
}

export interface BuildDocsSidebarModelInput {
  folderPath: string;
  favorites: string[];
  favoritesCollapsed: boolean;
  tree: FileNode[];
  uploads: DocsSidebarUpload[];
  selectedFile: string[];
  expandedFolders: string[];
  loadingIds: ReadonlySet<string>;
  search: { query: string; results: DocsSidebarSearchResult[] | null };
  sync: { on: boolean; files: FileStatesView } | null;
  status: DocsSidebarSyncStatus | null;
  /** How many files lie beside somebody else's Docs, only on this computer. */
  asideFiles?: number;
  operationNotice: string | null;
  copyProblem: string | null;
  inlineInput: DocsSidebarInlineInput | null;
  /** The host draws a row action that opens a menu (sidebarFeatures "itemActionMenu"). */
  itemMenu?: boolean;
  /** Where the items are, for the rpid of a row. Null: rows carry none. */
  contextPlace?: DocsPlace | null;
  /** The host lets a row be dragged onto a chat (sidebarFeatures "itemContext"). */
  itemContext?: boolean;
  /** The folder can only be read here: nothing that adds, moves or renames is offered. */
  readOnly?: boolean;
}

/** More selected rows than this are dragged one by one: every row carries the whole request. */
const MAX_DRAGGED_TOGETHER = 20;

/** The rpid request of a row, the same as its "Copy context": a row of a selection hands over all of it. */
function rowContexts(input: BuildDocsSidebarModelInput): (path: string, type: "file" | "folder") => { context?: ContextRequest } {
  const place = input.contextPlace;
  if (!place || !input.itemContext) return () => ({});
  const selected = input.selectedFile.length > 1 && input.selectedFile.length <= MAX_DRAGGED_TOGETHER
    ? input.selectedFile.flatMap((id) => {
      const node = findNodeById(input.tree, id);
      return node && !input.uploads.some((upload) => upload.id === id) ? [{ path: id, type: node.type }] : [];
    })
    : [];
  const together = selected.length > 1 ? itemsContext(place, selected) : null;
  return (path, type) => ({
    context: together && selected.some((item) => item.path === path) ? together : itemsContext(place, [{ path, type }]),
  });
}

export interface DocsSidebarHandlers {
  handleFileSelect(ids: string[], node: FileNode, modified: boolean): void;
  handleSearchResultClick(entry: DocsSidebarSearchResult): void;
  handleExpandedChange(expanded: string[]): void;
  loadChildren(id: string): void;
  handleToolbar(id: string): void;
  buildNodeMenuItems(node: FileNode): ContextMenuItem[];
  /** The menu of a folder row's "+" button: New file, New folder. */
  buildAddMenuItems(node: FileNode): ContextMenuItem[];
  buildEmptyMenuItems(): ContextMenuItem[];
  buildStatusMenuItems(): ContextMenuItem[];
  /** Shows the folder with the files that only this computer has. */
  openAside(): void;
  setFavoritesCollapsed(collapsed: boolean): void;
  handleTreeDrop(targetId: string, ids: string[]): void;
  handleRename(id: string, name: string): void;
  handleCreate(name: string): void;
  handleInlineCancel(): void;
  setSearchQuery(query: string): void;
}

export interface DocsSidebarDispatchContext {
  data: FileNode[];
  searchResults: DocsSidebarSearchResult[] | null;
  handlers: DocsSidebarHandlers;
  menuCallbacks: Map<string, Map<string, () => void>>;
  openSidebarMenu?: (token: string, items: SidebarMenuItem[]) => Promise<void> | void;
}

const ICON_TONE: Readonly<Record<string, SidebarTone>> = {
  "text-muted-foreground": "muted",
  "text-emerald-600": "green",
  "text-amber-600": "amber",
  "text-blue-500": "blue",
  "text-red-500": "red",
  "text-indigo-500": "indigo",
  "text-violet-500": "violet",
};

function toneForIconClass(className: string | undefined): SidebarTone | undefined {
  return className ? ICON_TONE[className] : undefined;
}

function iconFields(name: string, type: "file" | "folder", options?: { phantom?: boolean }): Partial<SidebarItem> {
  const { icon, className } = docsItemIcon(name, type, options);
  const iconName = icon?.displayName;
  const iconTone = toneForIconClass(className);
  return {
    ...(iconName ? { icon: iconName } : {}),
    ...(iconTone ? { iconTone } : {}),
  };
}

type SidebarBadge = NonNullable<SidebarItem["badges"]>[number];

function sidebarBadgeForFileBadge(badge: FileBadge): SidebarBadge | null {
  switch (badge) {
    case "deviceOnly":
      return { text: SYNC_STRINGS.tree.deviceOnly, tone: "muted", title: SYNC_STRINGS.tree.deviceOnlyTooltip };
    case "conflictCopy":
      return { text: SYNC_STRINGS.tree.conflictCopy, tone: "default", title: SYNC_STRINGS.tree.conflictCopy };
    case "conflict":
      return { text: "Sync conflict", tone: "amber", title: "Sync conflict" };
    // Sync stays quiet: a pending file is marked `syncing` (no text); Core draws a soft wave
    // behind it only once it has been syncing for 10 seconds (sidebarFeatures "itemSyncing").
    case "pending":
    default:
      return null;
  }
}

const ADD_ACTION_ID = "add";
const ASIDE_ID = "aside";

function mapTreeNode(
  node: FileNode,
  input: BuildDocsSidebarModelInput,
  uploadsById: Map<string, DocsSidebarUpload>,
  contextOf: ReturnType<typeof rowContexts>,
): SidebarItem {
  const upload = uploadsById.get(node.id);
  if (upload) {
    const percentage = upload.total > 0 ? Math.round((upload.copied / upload.total) * 100) : 0;
    return {
      id: node.id,
      label: node.name,
      kind: "leaf",
      ...iconFields(node.name, "file", { phantom: true }),
      badges: [{ text: `${percentage}%` }],
    };
  }
  const item: SidebarItem = {
    id: node.id,
    label: displayName(node.name, node.type),
    kind: node.type === "folder" ? "group" : "leaf",
    ...iconFields(node.name, node.type),
    ...contextOf(node.id, node.type),
  };
  if (node.type === "folder" && node.children !== undefined) {
    item.children = node.children.map((child) => mapTreeNode(child, input, uploadsById, contextOf));
  }
  if (node.type === "folder" && input.itemMenu && !input.readOnly) {
    item.actions = [{ id: ADD_ACTION_ID, icon: "Plus", label: "New file or folder", menu: true }];
  }
  if (input.sync) {
    const badge = fileBadge(
      docsRelativePath(node.id, input.folderPath),
      node.type === "folder",
      input.sync.on,
      input.sync.files,
    );
    const mapped = sidebarBadgeForFileBadge(badge);
    if (mapped) item.badges = [mapped];
    if (badge === "pending") item.syncing = true;
  }
  return item;
}

export function buildDocsSidebarModel(input: BuildDocsSidebarModelInput): SidebarModel {
  const uploadsById = new Map(input.uploads.map((upload) => [upload.id, upload]));
  const contextOf = rowContexts(input);
  const favoriteItems: SidebarItem[] = input.favorites.map((relative) => {
    const id = pathJoin(input.folderPath, relative);
    const name = pathBasename(id);
    return {
      id,
      label: displayName(name, "file"),
      ...iconFields(name, "file"),
      ...contextOf(id, "file"),
    };
  });
  const searchResults = input.search.results === null
    ? null
    : input.search.results.map((entry): SidebarItem => ({
      id: entry.id,
      label: entry.name,
      description: entry.directory,
      ...iconFields(entry.name, "file"),
      ...contextOf(entry.id, "file"),
    }));
  const adding: SidebarToolbarItem[] = [
    { type: "button", id: "newFile", icon: "FilePlus", label: "New file" },
    { type: "button", id: "newFolder", icon: "FolderPlus", label: "New folder" },
    { type: "button", id: "upload", icon: "Upload", label: "Upload" },
  ];
  const toolbarItems: SidebarToolbarItem[] = [
    ...(input.readOnly ? [] : adding),
    { type: "button", id: "mediaLibrary", icon: "Images", label: "Media library" },
  ];
  // One line: the section has a button and no rows of its own.
  const aside: SidebarBlock[] = input.asideFiles
    ? [{
      type: "section",
      id: ASIDE_ID,
      label: asideText(input.asideFiles),
      actions: [{ type: "button", id: "open", icon: "FolderOpen", label: SYNC_STRINGS.aside.open }],
      content: { type: "list", id: "aside-list", items: [] },
    }]
    : [];
  const noticeText = input.operationNotice ?? input.copyProblem;
  const editing = input.inlineInput && !input.readOnly
    ? input.inlineInput.type === "rename"
      ? input.inlineInput.originalPath
        ? { blockId: "files", kind: "rename" as const, id: input.inlineInput.originalPath }
        : null
      : {
        blockId: "files",
        kind: "create" as const,
        parentId: input.inlineInput.parentPath === input.folderPath ? "" : input.inlineInput.parentPath,
        itemKind: input.inlineInput.type === "folder" ? "group" as const : "leaf" as const,
      }
    : null;

  return {
    toolbar: {
      search: { placeholder: "Search files", query: input.search.query, results: searchResults },
      items: toolbarItems,
    },
    ...(input.status ? { status: input.status } : {}),
    ...(noticeText
      ? { notice: { text: noticeText, tone: input.operationNotice ? "default" as const : "attention" as const } }
      : {}),
    body: [
      ...aside,
      {
        type: "section",
        id: "favorites",
        label: "Favorites",
        collapsible: true,
        collapsed: input.favoritesCollapsed,
        count: input.favorites.length,
        emptyText: "Add favorites from a file’s menu.",
        content: { type: "list", id: "favorites-list", items: favoriteItems },
      },
      {
        type: "tree",
        id: "files",
        items: input.tree.map((node) => mapTreeNode(node, input, uploadsById, contextOf)),
        selected: input.selectedFile,
        expanded: input.expandedFolders,
        loading: [...input.loadingIds],
        multiSelect: true,
        draggable: !input.readOnly,
        flyout: true,
      },
    ],
    editing,
  };
}

export function convertContextMenuItems(
  items: ContextMenuItem[],
  callbacks: Map<string, () => void>,
  base = "",
): SidebarMenuItem[] {
  const converted: SidebarMenuItem[] = [];
  items.forEach((item, index) => {
    if (item.customContent) return;
    const id = base ? `${base}.${index}` : `${index}`;
    if (item.separator) {
      converted.push({ id, separator: true });
      return;
    }
    callbacks.set(id, item.onAction);
    const iconName = item.icon ? (item.icon as { displayName?: string }).displayName : undefined;
    const convertedItem: SidebarMenuItem = {
      id,
      label: item.label,
      ...(iconName ? { icon: iconName } : {}),
      ...(item.danger ? { danger: true } : {}),
      ...(item.disabled ? { disabled: true } : {}),
      ...(item.checked !== undefined ? { checked: item.checked } : {}),
      ...(item.shortcut ? { shortcut: item.shortcut } : {}),
    };
    if (item.children?.length) convertedItem.children = convertContextMenuItems(item.children, callbacks, id);
    converted.push(convertedItem);
  });
  return converted;
}

function presentMenu(
  token: string,
  items: ContextMenuItem[],
  context: DocsSidebarDispatchContext,
): void {
  const callbacks = new Map<string, () => void>();
  const sidebarItems = convertContextMenuItems(items, callbacks);
  context.menuCallbacks.set(token, callbacks);
  void Promise.resolve(context.openSidebarMenu?.(token, sidebarItems)).catch(() => {});
}

function syntheticFileNode(id: string): FileNode {
  return { id, name: pathBasename(id), type: "file" };
}

export function dispatchDocsSidebarAction(action: SidebarAction, context: DocsSidebarDispatchContext): void {
  const { handlers } = context;
  switch (action.type) {
    case "select": {
      if (action.blockId === "search") {
        const entry = context.searchResults?.find((result) => result.id === action.id);
        if (entry) handlers.handleSearchResultClick(entry);
        return;
      }
      if (action.blockId === "files" || action.blockId === "favorites-list") {
        const node = findNodeById(context.data, action.id)
          ?? (action.blockId === "favorites-list" ? syntheticFileNode(action.id) : undefined);
        if (node) handlers.handleFileSelect(action.ids, node, action.modified);
      }
      return;
    }
    case "expand":
      handlers.handleExpandedChange(action.expanded);
      return;
    case "loadChildren":
      handlers.loadChildren(action.id);
      return;
    case "toolbar":
      handlers.handleToolbar(action.id);
      return;
    case "toolbarMenu":
      return;
    case "status":
      presentMenu(action.token, handlers.buildStatusMenuItems(), context);
      return;
    case "contextMenu": {
      let items: ContextMenuItem[];
      if (action.id === null) {
        items = handlers.buildEmptyMenuItems();
      } else {
        const node = findNodeById(context.data, action.id)
          ?? (action.blockId === "favorites-list" || action.blockId === "search"
            ? syntheticFileNode(action.id)
            : undefined);
        items = node ? handlers.buildNodeMenuItems(node) : [];
      }
      presentMenu(action.token, items, context);
      return;
    }
    case "menuItem": {
      const callbacks = context.menuCallbacks.get(action.token);
      context.menuCallbacks.delete(action.token);
      callbacks?.get(action.itemId)?.();
      return;
    }
    case "itemMenu": {
      const node = action.actionId === ADD_ACTION_ID ? findNodeById(context.data, action.id) : undefined;
      presentMenu(action.token, node && node.type === "folder" ? handlers.buildAddMenuItems(node) : [], context);
      return;
    }
    case "sectionToggle":
      if (action.id === "favorites") handlers.setFavoritesCollapsed(action.collapsed);
      return;
    case "sectionAction":
      if (action.sectionId === ASIDE_ID) handlers.openAside();
      return;
    case "emptyAction":
      return;
    case "drop":
      handlers.handleTreeDrop(action.targetId, action.ids);
      return;
    case "rename":
      handlers.handleRename(action.id, action.name);
      return;
    case "create":
      handlers.handleCreate(action.name);
      return;
    case "editCancel":
      handlers.handleInlineCancel();
      return;
    case "search":
      handlers.setSearchQuery(action.query);
      return;
  }
}

export interface UseHostSidebarOptions {
  ctx: AppletCtx;
  modelInput: BuildDocsSidebarModelInput;
  handlers: DocsSidebarHandlers;
}

export function useHostSidebar({ ctx, modelInput, handlers }: UseHostSidebarOptions): { hostSidebar: boolean } {
  const workspaceApi = ctx?.sdk?.workspaces;
  const setSidebar = workspaceApi?.setSidebar;
  const onSidebarAction = workspaceApi?.onSidebarAction;
  const openSidebarMenu = workspaceApi?.openSidebarMenu;
  // Do not let the old in-page navigator flash while the first host sidebar
  // publish is in flight: a host with setSidebar is a host-sidebar host from
  // the first frame. Older hosts without setSidebar keep the in-page fallback.
  const [hostSidebar, setHostSidebar] = useState(() => typeof setSidebar === "function");
  const itemMenu = workspaceApi?.capabilities?.sidebarFeatures?.includes("itemActionMenu") === true;
  const itemContext = workspaceApi?.capabilities?.sidebarFeatures?.includes("itemContext") === true;
  const model = useMemo(() => buildDocsSidebarModel({ ...modelInput, itemMenu, itemContext }), [modelInput, itemMenu, itemContext]);
  const menuCallbacksRef = useRef(new Map<string, Map<string, () => void>>());
  const latest = useRef({ handlers, data: modelInput.tree, searchResults: modelInput.search.results, openSidebarMenu });
  latest.current = { handlers, data: modelInput.tree, searchResults: modelInput.search.results, openSidebarMenu };

  const handleAction = useCallback((action: SidebarAction) => {
    const current = latest.current;
    dispatchDocsSidebarAction(action, {
      data: current.data,
      searchResults: current.searchResults,
      handlers: current.handlers,
      menuCallbacks: menuCallbacksRef.current,
      openSidebarMenu: current.openSidebarMenu,
    });
  }, []);

  useEffect(() => {
    if (typeof onSidebarAction !== "function") return;
    const unsubscribe = onSidebarAction(handleAction);
    return typeof unsubscribe === "function" ? unsubscribe : undefined;
  }, [onSidebarAction, handleAction]);

  useEffect(() => {
    if (typeof setSidebar !== "function") {
      setHostSidebar(false);
      return;
    }
    setHostSidebar(true);
    const timer = window.setTimeout(() => {
      void Promise.resolve(setSidebar(model)).catch(() => {});
    }, 50);
    return () => window.clearTimeout(timer);
  }, [setSidebar, model]);

  useEffect(() => {
    if (typeof setSidebar !== "function") return;
    return () => {
      void Promise.resolve(setSidebar(null)).catch(() => {});
    };
  }, [setSidebar]);

  return { hostSidebar };
}
