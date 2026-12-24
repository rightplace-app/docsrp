import { describe, expect, it, vi } from "vitest";
import { Pencil } from "lucide-react";
import type { SidebarAction, SidebarModel } from "@rightplace/applet-sdk/v2";
import type { FileNode } from "@rightplace/file-navigator";
import type { ContextMenuItem } from "@rightplace/ui";
import { EMPTY_FILE_STATES, type FileStatesView } from "../lib/docs-sync.js";
import {
  buildDocsSidebarModel,
  convertContextMenuItems,
  dispatchDocsSidebarAction,
  type BuildDocsSidebarModelInput,
  type DocsSidebarDispatchContext,
  type DocsSidebarHandlers,
} from "./use-host-sidebar.js";

const folderPath = "/project/docs";

function baseInput(overrides: Partial<BuildDocsSidebarModelInput> = {}): BuildDocsSidebarModelInput {
  return {
    folderPath,
    favorites: ["notes/Plan.md"],
    favoritesCollapsed: true,
    tree: [
      {
        id: `${folderPath}/notes`,
        name: "notes",
        type: "folder",
        children: [
          { id: `${folderPath}/notes/Plan.md`, name: "Plan.md", type: "file" },
          { id: `${folderPath}/notes/main.js`, name: "main.js", type: "file" },
        ],
      },
      { id: `${folderPath}/archive`, name: "archive", type: "folder" },
      { id: `${folderPath}/Report.pdf`, name: "Report.pdf", type: "file" },
      { id: "__rp_upload__:1", name: "upload.csv", type: "file" },
    ],
    uploads: [{ id: "__rp_upload__:1", name: "upload.csv", total: 4, copied: 3 }],
    selectedFile: [`${folderPath}/notes/Plan.md`],
    expandedFolders: [`${folderPath}/notes`],
    loadingIds: new Set([`${folderPath}/archive`]),
    search: { query: "", results: null },
    sync: null,
    status: { text: "Synced", tone: "muted", menu: true },
    operationNotice: null,
    copyProblem: null,
    inlineInput: null,
    ...overrides,
  };
}

function treeBlock(model: SidebarModel) {
  const block = model.body?.find((entry) => entry.type === "tree");
  if (!block || block.type !== "tree") throw new Error("tree block missing");
  return block;
}

describe("buildDocsSidebarModel", () => {
  it("gives folder rows a menu button only when the host draws it", () => {
    const folders = (itemMenu: boolean) => treeBlock(buildDocsSidebarModel(baseInput({ itemMenu }))).items;
    const withMenu = folders(true);
    expect(withMenu[0].actions).toEqual([{ id: "add", icon: "Plus", label: "New file or folder", menu: true }]);
    expect(withMenu[0].children?.[0].actions).toBeUndefined();
    expect(withMenu[2].actions).toBeUndefined();
    expect(folders(false)[0].actions).toBeUndefined();
  });

  it("offers nothing that adds, moves or renames where the folder can only be read", () => {
    const inlineInput = { type: "rename" as const, parentPath: folderPath, originalPath: `${folderPath}/Report.pdf` };
    const ids = (model: SidebarModel) => model.toolbar?.items?.map((item) => (item as { id: string }).id);
    const model = buildDocsSidebarModel(baseInput({ readOnly: true, itemMenu: true, inlineInput }));
    expect(ids(model)).toEqual(["mediaLibrary"]);
    expect(treeBlock(model).draggable).toBe(false);
    expect(treeBlock(model).items[0].actions).toBeUndefined();
    expect(model.editing).toBeNull();
    expect(ids(buildDocsSidebarModel(baseInput()))).toEqual(["newFile", "newFolder", "upload", "mediaLibrary"]);
  });

  it("says in one line how many files only this computer has, and says nothing without any", () => {
    const { body } = buildDocsSidebarModel(baseInput({ asideFiles: 3 }));
    expect(body[0]).toEqual({
      type: "section", id: "aside", label: "3 files only on this computer",
      actions: [{ type: "button", id: "open", icon: "FolderOpen", label: "Open folder" }],
      content: { type: "list", id: "aside-list", items: [] },
    });
    expect(body.slice(1)).toEqual(buildDocsSidebarModel(baseInput()).body);
  });

  it("maps tree items with icon names, tones, children and upload progress", () => {
    const model = buildDocsSidebarModel(baseInput());
    const tree = treeBlock(model);
    expect(tree).toMatchObject({
      id: "files",
      multiSelect: true,
      draggable: true,
      flyout: true,
      selected: [`${folderPath}/notes/Plan.md`],
      expanded: [`${folderPath}/notes`],
      loading: [`${folderPath}/archive`],
    });

    const [notes, unloaded, pdf, phantom] = tree.items;
    expect(notes).toMatchObject({ id: `${folderPath}/notes`, label: "notes", kind: "group", iconTone: "muted" });
    expect(notes.icon).toBeUndefined();
    expect(notes.children).toEqual([
      expect.objectContaining({ id: `${folderPath}/notes/Plan.md`, label: "Plan", kind: "leaf", icon: "FileText", iconTone: "muted" }),
      expect.objectContaining({ id: `${folderPath}/notes/main.js`, label: "main.js", kind: "leaf", icon: "Braces", iconTone: "amber" }),
    ]);

    // Unloaded folder keeps children undefined.
    expect(unloaded).toMatchObject({ id: `${folderPath}/archive`, label: "archive", kind: "group", iconTone: "muted" });
    expect(unloaded.children).toBeUndefined();

    expect(pdf).toMatchObject({ label: "Report.pdf", icon: "FileTypeCorner", iconTone: "red" });
    expect(phantom).toMatchObject({ label: "upload.csv", kind: "leaf", icon: "FolderUp", badges: [{ text: "75%" }] });
  });

  it("gives every file and folder row its rpid request where the host can drag it", () => {
    const contextPlace = { resourceId: "R1", projectId: "P1", folderPath };
    expect(treeBlock(buildDocsSidebarModel(baseInput({ contextPlace }))).items[0].context).toBeUndefined();

    const model = buildDocsSidebarModel(baseInput({ contextPlace, itemContext: true }));
    const [notes, , pdf, phantom] = treeBlock(model).items;
    expect(notes.context).toMatchObject({ kind: "docs.folder", title: "notes" });
    expect(notes.children?.[0].context).toMatchObject({ kind: "docs.file", title: "Plan.md" });
    expect(pdf.context).toMatchObject({ kind: "docs.file", title: "Report.pdf" });
    expect(phantom.context).toBeUndefined();

    // A row of a selection hands over the whole selection; any other row only itself.
    const ids = [`${folderPath}/notes/Plan.md`, `${folderPath}/Report.pdf`];
    const [folder, , report] = treeBlock(buildDocsSidebarModel(baseInput({ contextPlace, itemContext: true, selectedFile: ids }))).items;
    expect(report.context).toMatchObject({ kind: "docs.items" });
    expect(folder.children?.[0].context).toEqual(report.context);
    expect(folder.children?.[1].context).toMatchObject({ kind: "docs.file", title: "main.js" });
  });

  it("builds the favorites section, toolbar, status, notice and editing", () => {
    const model = buildDocsSidebarModel(baseInput({
      favoritesCollapsed: false,
      favorites: ["notes/Plan.md", "Budget.csv"],
      operationNotice: "Moved 1 file.",
      inlineInput: { type: "rename", parentPath: `${folderPath}/notes`, originalPath: `${folderPath}/notes/Plan.md` },
    }));

    const section = model.body?.[0];
    expect(section).toMatchObject({
      type: "section", id: "favorites", label: "Favorites", collapsible: true, collapsed: false, count: 2,
      emptyText: "Add favorites from a file’s menu.",
    });
    if (section?.type === "section") {
      expect(section.content).toMatchObject({ type: "list", id: "favorites-list" });
      if (section.content.type === "list") {
        expect(section.content.items[0]).toMatchObject({
          id: `${folderPath}/notes/Plan.md`, label: "Plan", icon: "FileText", iconTone: "muted",
        });
        expect(section.content.items[1]).toMatchObject({ id: `${folderPath}/Budget.csv`, label: "Budget", icon: "Table2", iconTone: "green" });
      }
    }
    expect(model.toolbar?.items?.map((item) => item.type === "button" ? [item.id, item.icon, item.label] : null)).toEqual([
      ["newFile", "FilePlus", "New file"],
      ["newFolder", "FolderPlus", "New folder"],
      ["upload", "Upload", "Upload"],
      ["mediaLibrary", "Images", "Media library"],
    ]);
    expect(model.status).toEqual({ text: "Synced", tone: "muted", menu: true });
    expect(model.notice).toEqual({ text: "Moved 1 file.", tone: "default" });
    expect(model.editing).toEqual({ blockId: "files", kind: "rename", id: `${folderPath}/notes/Plan.md` });
  });

  it("maps search results as a list and builds create/search/notice/sync badges", () => {
    const files: FileStatesView = {
      ...EMPTY_FILE_STATES,
      complete: true,
      files: new Map([
        ["notes/Plan.md", { fileId: "a", path: "notes/Plan.md", state: "pending" }],
      ]),
    };
    const model = buildDocsSidebarModel(baseInput({
      search: { query: "plan", results: [{ id: `${folderPath}/notes/Plan.md`, name: "Plan.md", relative: "notes/Plan.md", directory: "notes" }] },
      copyProblem: "A title is required.",
      inlineInput: { type: "folder", parentPath: folderPath },
      sync: { on: true, files },
    }));
    expect(model.toolbar?.search).toEqual({
      placeholder: "Search files",
      query: "plan",
      results: [
        expect.objectContaining({
          id: `${folderPath}/notes/Plan.md`, label: "Plan.md", description: "notes", icon: "FileText", iconTone: "muted",
        }),
      ],
    });
    expect(model.notice).toEqual({ text: "A title is required.", tone: "attention" });
    expect(model.editing).toEqual({ blockId: "files", kind: "create", parentId: "", itemKind: "group" });
    const tree = treeBlock(model);
    const notes = tree.items.find((item) => item.id === `${folderPath}/notes`);
    // A pending file shows no text; it is marked `syncing` and Core decides when to draw the wave.
    expect(notes?.children?.[0].badges).toBeUndefined();
    expect(notes?.children?.[0].syncing).toBe(true);
  });

  it("keeps a folder's item id as the create parent and uses the root key for the resource root", () => {
    const nested = buildDocsSidebarModel(baseInput({
      inlineInput: { type: "file", parentPath: `${folderPath}/notes` },
    }));
    expect(nested.editing).toEqual({
      blockId: "files", kind: "create", parentId: `${folderPath}/notes`, itemKind: "leaf",
    });
    const root = buildDocsSidebarModel(baseInput({
      inlineInput: { type: "file", parentPath: folderPath },
    }));
    expect(root.editing).toEqual({ blockId: "files", kind: "create", parentId: "", itemKind: "leaf" });
  });
});

function makeHandlers() {
  const handlers = {
    handleFileSelect: vi.fn(),
    handleSearchResultClick: vi.fn(),
    handleExpandedChange: vi.fn(),
    loadChildren: vi.fn(),
    handleToolbar: vi.fn(),
    buildNodeMenuItems: vi.fn<DocsSidebarHandlers["buildNodeMenuItems"]>(),
    buildAddMenuItems: vi.fn<DocsSidebarHandlers["buildAddMenuItems"]>(() => [
      { label: "New file", onAction: vi.fn() },
      { label: "New folder", onAction: vi.fn() },
    ]),
    buildEmptyMenuItems: vi.fn<DocsSidebarHandlers["buildEmptyMenuItems"]>(() => [
      { label: "New file", onAction: vi.fn() },
    ]),
    buildStatusMenuItems: vi.fn<DocsSidebarHandlers["buildStatusMenuItems"]>(() => [
      { label: "Sync this folder", checked: true, onAction: vi.fn() },
    ]),
    openAside: vi.fn(),
    setFavoritesCollapsed: vi.fn(),
    handleTreeDrop: vi.fn(),
    handleRename: vi.fn(),
    handleCreate: vi.fn(),
    handleInlineCancel: vi.fn(),
    setSearchQuery: vi.fn(),
  };
  return handlers;
}

function dispatchContext(overrides: Partial<DocsSidebarDispatchContext> = {}) {
  const handlers = makeHandlers();
  const openSidebarMenu = vi.fn(async () => {});
  const data: FileNode[] = [
    { id: `${folderPath}/notes`, name: "notes", type: "folder" },
    { id: `${folderPath}/notes/Plan.md`, name: "Plan.md", type: "file" },
  ];
  const searchResults = [{ id: `${folderPath}/notes/Plan.md`, name: "Plan.md", relative: "notes/Plan.md", directory: "notes" }];
  const menuCallbacks = new Map<string, Map<string, () => void>>();
  return {
    handlers,
    openSidebarMenu,
    menuCallbacks,
    context: { data, searchResults, handlers, menuCallbacks, openSidebarMenu } as DocsSidebarDispatchContext,
  };
}

describe("dispatchDocsSidebarAction", () => {
  it("routes select for files, favorites and search to the existing handlers", () => {
    const { handlers, context } = dispatchContext();
    dispatchDocsSidebarAction({ type: "select", blockId: "files", id: `${folderPath}/notes/Plan.md`, ids: [`${folderPath}/notes/Plan.md`], modified: false }, context);
    expect(handlers.handleFileSelect).toHaveBeenCalledWith(
      [`${folderPath}/notes/Plan.md`],
      { id: `${folderPath}/notes/Plan.md`, name: "Plan.md", type: "file" },
      false,
    );

    dispatchDocsSidebarAction({ type: "select", blockId: "favorites-list", id: `${folderPath}/Missing.md`, ids: [`${folderPath}/Missing.md`], modified: false }, context);
    expect(handlers.handleFileSelect).toHaveBeenLastCalledWith(
      [`${folderPath}/Missing.md`],
      { id: `${folderPath}/Missing.md`, name: "Missing.md", type: "file" },
      false,
    );

    dispatchDocsSidebarAction({ type: "select", blockId: "search", id: `${folderPath}/notes/Plan.md`, ids: [`${folderPath}/notes/Plan.md`], modified: false }, context);
    expect(handlers.handleSearchResultClick).toHaveBeenCalledWith({
      id: `${folderPath}/notes/Plan.md`, name: "Plan.md", relative: "notes/Plan.md", directory: "notes",
    });
  });

  it("routes expand, loadChildren, toolbar, sectionToggle, drop, rename, create, editCancel and search", () => {
    const { handlers, context } = dispatchContext();
    dispatchDocsSidebarAction({ type: "expand", blockId: "files", expanded: ["a"] }, context);
    expect(handlers.handleExpandedChange).toHaveBeenCalledWith(["a"]);
    dispatchDocsSidebarAction({ type: "loadChildren", blockId: "files", id: "a" }, context);
    expect(handlers.loadChildren).toHaveBeenCalledWith("a");
    for (const id of ["newFile", "newFolder", "upload", "mediaLibrary"]) {
      dispatchDocsSidebarAction({ type: "toolbar", id }, context);
      expect(handlers.handleToolbar).toHaveBeenLastCalledWith(id);
    }
    dispatchDocsSidebarAction({ type: "sectionToggle", id: "favorites", collapsed: false }, context);
    expect(handlers.setFavoritesCollapsed).toHaveBeenCalledWith(false);
    dispatchDocsSidebarAction({ type: "drop", blockId: "files", targetId: "folder", ids: ["a"] }, context);
    expect(handlers.handleTreeDrop).toHaveBeenCalledWith("folder", ["a"]);
    dispatchDocsSidebarAction({ type: "rename", blockId: "files", id: "a", name: "b" }, context);
    expect(handlers.handleRename).toHaveBeenCalledWith("a", "b");
    dispatchDocsSidebarAction({ type: "create", blockId: "files", parentId: "", itemKind: "group", name: "New folder" }, context);
    expect(handlers.handleCreate).toHaveBeenCalledWith("New folder");
    dispatchDocsSidebarAction({ type: "editCancel" }, context);
    expect(handlers.handleInlineCancel).toHaveBeenCalledOnce();
    dispatchDocsSidebarAction({ type: "search", query: "plan" }, context);
    expect(handlers.setSearchQuery).toHaveBeenCalledWith("plan");
  });

  it("converts context menu items with path ids and displayName icons, drops customContent, and runs menuItem", () => {
    const rename = vi.fn();
    const child = vi.fn();
    const { handlers, context, openSidebarMenu } = dispatchContext();
    handlers.buildNodeMenuItems.mockReturnValue([
      { label: "Rename", icon: Pencil, onAction: rename },
      { label: "", separator: true, onAction: () => {} },
      { label: "Custom", customContent: "markup", onAction: () => {} },
      { label: "More", onAction: () => {}, children: [{ label: "Child", onAction: child }] },
    ]);
    dispatchDocsSidebarAction({ type: "contextMenu", token: "tok-1", blockId: "files", id: `${folderPath}/notes/Plan.md`, ids: [`${folderPath}/notes/Plan.md`] }, context);
    expect(handlers.buildNodeMenuItems).toHaveBeenCalledWith({ id: `${folderPath}/notes/Plan.md`, name: "Plan.md", type: "file" });
    expect(openSidebarMenu).toHaveBeenCalledOnce();
    const [token, items] = openSidebarMenu.mock.calls[0] as unknown as [string, Array<Record<string, unknown>>];
    expect(token).toBe("tok-1");
    expect(items).toEqual([
      expect.objectContaining({ id: "0", label: "Rename", icon: "Pencil" }),
      expect.objectContaining({ id: "1", separator: true }),
      expect.objectContaining({
        id: "3", label: "More",
        children: [expect.objectContaining({ id: "3.0", label: "Child" })],
      }),
    ]);
    expect(items).toHaveLength(3);
    dispatchDocsSidebarAction({ type: "menuItem", token: "tok-1", itemId: "0" }, context);
    expect(rename).toHaveBeenCalledOnce();
    expect(context.menuCallbacks.has("tok-1")).toBe(false);
    dispatchDocsSidebarAction({ type: "menuItem", token: "tok-1", itemId: "3.0" }, context);
    expect(child).not.toHaveBeenCalled();
  });

  it("answers a folder's add button with the New file and New folder menu and ignores a file", () => {
    const { handlers, context, openSidebarMenu } = dispatchContext();
    dispatchDocsSidebarAction({ type: "itemMenu", token: "tok-add", blockId: "files", id: `${folderPath}/notes`, actionId: "add" }, context);
    expect(handlers.buildAddMenuItems).toHaveBeenCalledWith({ id: `${folderPath}/notes`, name: "notes", type: "folder" });
    const calls = openSidebarMenu.mock.calls as unknown as [string, Array<Record<string, unknown>>][];
    expect(calls[0][1].map((item) => item.label)).toEqual(["New file", "New folder"]);

    dispatchDocsSidebarAction({ type: "itemMenu", token: "tok-file", blockId: "files", id: `${folderPath}/notes/Plan.md`, actionId: "add" }, context);
    expect(handlers.buildAddMenuItems).toHaveBeenCalledOnce();
    expect(calls[1][1]).toEqual([]);
  });

  it("opens the empty-area and status menus and ignores unknown actions", () => {
    const { handlers, context, openSidebarMenu } = dispatchContext();
    dispatchDocsSidebarAction({ type: "contextMenu", token: "tok-empty", blockId: "files", id: null, ids: [] }, context);
    expect(handlers.buildEmptyMenuItems).toHaveBeenCalledOnce();
    dispatchDocsSidebarAction({ type: "status", token: "tok-status" }, context);
    expect(handlers.buildStatusMenuItems).toHaveBeenCalledOnce();
    expect(openSidebarMenu).toHaveBeenCalledTimes(2);
    const statusItems = openSidebarMenu.mock.calls[1][1] as Array<Record<string, unknown>>;
    expect(statusItems).toEqual([expect.objectContaining({ id: "0", label: "Sync this folder", checked: true })]);

    const action = { type: "sectionAction", sectionId: "x", id: "y" } as SidebarAction;
    expect(() => dispatchDocsSidebarAction(action, context)).not.toThrow();
    expect(handlers.openAside).not.toHaveBeenCalled();
    dispatchDocsSidebarAction({ type: "sectionAction", sectionId: "aside", id: "open" }, context);
    expect(handlers.openAside).toHaveBeenCalledOnce();
  });

  it("keeps menu conversion one-to-one for booleans, shortcuts and separators", () => {
    const callbacks = new Map<string, () => void>();
    const items = convertContextMenuItems([
      { label: "Delete", danger: true, disabled: true, shortcut: "⌘⌫", onAction: () => {} },
      { label: "", separator: true, onAction: () => {} },
    ], callbacks);
    expect(items).toEqual([
      { id: "0", label: "Delete", danger: true, disabled: true, shortcut: "⌘⌫" },
      { id: "1", separator: true },
    ]);
    expect(callbacks.size).toBe(1);
  });
});
