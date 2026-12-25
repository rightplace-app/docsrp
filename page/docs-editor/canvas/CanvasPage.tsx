// Bundle port of the in-binary `ResourceCanvasPage`. The Excalidraw engine
// + per-page logic lives here; every host call routes through the canvas
// adapter (host-registered fs.* / notify.* / canvas.bootstrap hooks).

import { useState, useEffect, useLayoutEffect, useRef, useCallback, useMemo } from "react";
import { callMethod, getCurrentWebview, listen } from "../../host.js";
import { CanvasSurface } from "./engine/CanvasSurface";
import { referencedImages } from "./engine/document";
import { THEME, MainMenu, exportToBlob, exportToSvg } from "@excalidraw/excalidraw";
import "@excalidraw/excalidraw/index.css";
import { HelpCircle, Download, FileImage, ImagePlus, Images } from "lucide-react";
import { Button, Modal, Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@rightplace/ui";
import {
  StockImagesPicker,
  StockImageDetailModal,
  StockImagesAlphaBadge,
  STOCK_IMAGES_PICKER_MODAL,
  useDesignBundleAccess,
  type NormalizedImage,
} from "@rightplace/stock-images-picker";
import type { AppletCtx } from "@rightplace/applet-sdk/v2";
import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import type { AppState, BinaryFiles, BinaryFileData } from "@excalidraw/excalidraw/types";

import type { CanvasDataSource } from "./adapter/types.js";
import type { FileMeta, SavedSceneV1, CanvasDocument, CanvasPage, PageAppState } from "./components/canvas-types.js";
import CanvasPageDropdown from "./components/CanvasPageDropdown.js";
import { useResourceSync } from "../lib/use-resource-sync.js";
import { useAppletViewState } from "./lib/use-applet-view-state.js";
import { useIsLight } from "./lib/use-is-light.js";
import { fetchStockImageToTemp } from "./lib/stock-import.js";
import { newCanvasImage } from "./lib/asset-paths.js";
import { isImagePath, type DocsMediaAsset } from "../lib/docs-media.js";
import { pathDirname } from "../lib/path-utils.js";
import { SerialImportQueue } from "./lib/serial-import-queue.js";
import { READ_ONLY_NOTICE, isReadOnly, isReadOnlyRefusal, useReadOnly } from "../lib/read-only.js";
import { useLiveCanvas } from "../live/canvas-live.js";
import { useLiveFile } from "../live/use-live-file.js";

interface Props {
  ctx: AppletCtx;
  adapter: CanvasDataSource;
  relativePath: string;
  onOpenMediaLibrary: (insert: (asset: DocsMediaAsset) => Promise<boolean>) => void;
  /**
   * Receives a function that writes the pending edits now and waits for every save in flight, so a
   * rename can move the package only after the scene on disk is current (null on unmount).
   */
  registerFlush?: (flush: (() => Promise<void>) | null) => void;
}

interface QueuedStockImage {
  id: string;
  image: NormalizedImage;
}

function generatePageId(): string {
  return crypto.randomUUID();
}

function migrateV1toV2(v1: SavedSceneV1): CanvasDocument {
  return {
    version: 2,
    pages: [
      {
        id: generatePageId(),
        name: "Page 1",
        order: 0,
        elements: v1.elements ?? [],
        appState: {
          viewBackgroundColor: v1.appState?.viewBackgroundColor,
        },
      },
    ],
    fileMetas: v1.fileMetas ?? [],
  };
}

function parseCanvasJson(raw: string): CanvasDocument {
  const parsed = JSON.parse(raw);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Invalid canvas document");
  }
  if (Object.keys(parsed).length === 0) return { version: 2, pages: [], fileMetas: [] };
  if (parsed.fileMetas !== undefined && !Array.isArray(parsed.fileMetas)) {
    throw new Error("Invalid canvas file metadata");
  }
  if (parsed.version === 2 && Array.isArray(parsed.pages) && parsed.pages.every(
    (page: CanvasPage) => page && typeof page.id === "string" && Array.isArray(page.elements),
  )) return { ...parsed, fileMetas: parsed.fileMetas ?? [] };
  if ((parsed.version === undefined || parsed.version === 1) &&
      (Array.isArray(parsed.elements) || (parsed.elements === undefined && (parsed.appState || parsed.fileMetas)))) {
    return migrateV1toV2(parsed as SavedSceneV1);
  }
  throw new Error("Unsupported canvas document format");
}

const CANVAS_FILENAME = "canvas.json";
const SAVE_DEBOUNCE_MS = 1500;
const SAVE_FAILED = "Your changes could not be saved.";
// A closing view can still be writing when another view opens the same file.
const pendingSaves = new Map<string, Promise<void>>();

async function sceneDigest(content: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(content));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function sceneRevision(elements: readonly ExcalidrawElement[], background: string): string {
  const versions = elements.filter((element) => !element.isDeleted)
    .map(({ id, version, versionNonce }) => [id, version, versionNonce]);
  return JSON.stringify([background, versions]);
}

function mimeFromExt(ext: string): string {
  const map: Record<string, string> = {
    png: "image/png",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    gif: "image/gif",
    webp: "image/webp",
    bmp: "image/bmp",
    avif: "image/avif",
    ico: "image/x-icon",
    svg: "image/svg+xml",
  };
  return map[ext.toLowerCase()] ?? "image/png";
}

const MAX_IMAGE_WIDTH = 600;

function getImageDimensions(dataUrl: string): Promise<{ width: number; height: number }> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      let { naturalWidth: w, naturalHeight: h } = img;
      if (w > MAX_IMAGE_WIDTH) {
        const scale = MAX_IMAGE_WIDTH / w;
        w = MAX_IMAGE_WIDTH;
        h = Math.round(h * scale);
      }
      resolve({ width: w, height: h });
    };
    img.onerror = () => resolve({ width: 300, height: 300 });
    img.src = dataUrl;
  });
}

const SHORTCUT_SECTIONS = [
  {
    title: "Tools",
    shortcuts: [
      { keys: ["V"], label: "Selection" },
      { keys: ["H"], label: "Hand (pan)" },
      { keys: ["R"], label: "Rectangle" },
      { keys: ["D"], label: "Diamond" },
      { keys: ["O"], label: "Ellipse" },
      { keys: ["A"], label: "Arrow" },
      { keys: ["L"], label: "Line" },
      { keys: ["P"], label: "Pencil (free draw)" },
      { keys: ["T"], label: "Text" },
      { keys: ["E"], label: "Eraser" },
    ],
  },
  {
    title: "Actions",
    shortcuts: [
      { keys: ["⌘", "C"], label: "Copy" },
      { keys: ["⌘", "V"], label: "Paste" },
      { keys: ["⌘", "X"], label: "Cut" },
      { keys: ["⌘", "D"], label: "Duplicate" },
      { keys: ["⌘", "Z"], label: "Undo" },
      { keys: ["⌘", "⇧", "Z"], label: "Redo" },
      { keys: ["⌘", "A"], label: "Select all" },
      { keys: ["Del"], label: "Delete selected" },
    ],
  },
  {
    title: "View",
    shortcuts: [
      { keys: ["⌘", "+"], label: "Zoom in" },
      { keys: ["⌘", "-"], label: "Zoom out" },
      { keys: ["⌘", "0"], label: "Reset zoom" },
      { keys: ["⌘", "⇧", "F"], label: "Zoom to fit" },
      { keys: ["⌘", "'"], label: "Toggle grid" },
      { keys: ["Alt", "Z"], label: "Zen mode" },
    ],
  },
  {
    title: "Elements",
    shortcuts: [
      { keys: ["⌘", "G"], label: "Group" },
      { keys: ["⌘", "⇧", "G"], label: "Ungroup" },
      { keys: ["⌘", "]"], label: "Bring forward" },
      { keys: ["⌘", "["], label: "Send backward" },
      { keys: ["⌘", "L"], label: "Lock/unlock" },
    ],
  },
];

function CanvasHelpModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const readOnly = useReadOnly();
  return (
    <Modal open={open} onClose={onClose} maxWidth={520}>
      <Modal.Header>
        <div className="flex items-center gap-2.5">
          <HelpCircle size={18} />
          <h2 className="font-semibold tracking-tight">Canvas Shortcuts</h2>
        </div>
      </Modal.Header>
      <Modal.Body>
        <div className="comp-canvas-help space-y-5 px-1 py-2">
          {SHORTCUT_SECTIONS.filter(({ title }) => !readOnly || title === "View").map((section) => (
            <div key={section.title}>
              <h3 className="font-medium mb-2 opacity-70">{section.title}</h3>
              <div className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5">
                {section.shortcuts.map((s) => (
                  <div key={s.label} className="contents">
                    <div className="flex gap-1 justify-end">
                      {s.keys.map((k) => (
                        <kbd
                          key={k}
                          className="inline-flex items-center justify-center min-w-[24px] h-[22px] px-1.5 rounded bg-muted/50 border border-border/50"
                        >
                          {k}
                        </kbd>
                      ))}
                    </div>
                    <span className="opacity-80">{s.label}</span>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      </Modal.Body>
    </Modal>
  );
}

function dataUrlToBytes(dataUrl: string): Uint8Array {
  const base64 = dataUrl.split(",")[1];
  if (!base64) return new Uint8Array(0);
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export default function CanvasPage({ ctx, adapter, relativePath, onOpenMediaLibrary, registerFlush }: Props) {
  const resourceId = ctx.resourceId;
  const folderPath = ctx.resourceFolderPath ?? null;
  const isLight = useIsLight();
  // Excalidraw's own view mode: pages, zoom and export stay, its editing tools go.
  const readOnly = useReadOnly();
  const [doc, setDoc] = useState<CanvasDocument | null>(null);
  const [canvasViewState, setCanvasViewState] = useAppletViewState(
    ctx,
    folderPath,
    "canvas",
    { activePageId: null as string | null },
  );
  const activePageId = canvasViewState.activePageId;
  const setActivePageId = useCallback(
    (id: string | null) => setCanvasViewState({ activePageId: id }),
    [setCanvasViewState],
  );
  const [files, setFiles] = useState<BinaryFiles>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [imagesMissing, setImagesMissing] = useState(false);
  const [resourceDeleted, setResourceDeleted] = useState(false);
  const [sceneName, setSceneName] = useState(CANVAS_FILENAME);
  const [conflictScenes, setConflictScenes] = useState<string[]>([]);
  const savedSceneRef = useRef<{ name: string; sha256: string } | null>(null);
  const reloadAfterSaveRef = useRef(false);

  const [helpOpen, setHelpOpen] = useState(false);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const folderPathRef = useRef<string | null>(null);
  const latestSceneRef = useRef<{
    elements: readonly ExcalidrawElement[];
    appState: AppState;
    files: BinaryFiles;
  } | null>(null);
  const sceneRevisionRef = useRef<string | null>(null);
  const readyImageIdsRef = useRef(new Set<string>());
  const savedImageMetas = useRef(new Map<string, FileMeta>());
  const docRef = useRef<CanvasDocument | null>(null);
  const activePageIdRef = useRef<string | null>(null);
  const switchingRef = useRef(false);
  const syncLoadRef = useRef(false);
  const lastEffectDocRef = useRef<CanvasDocument | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const loadedRef = useRef(false);
  const editRevision = useRef(0);
  const lastSavedAt = useRef<string | null>(null);
  const userDirtyRef = useRef(false);
  const loadGenRef = useRef(0);
  const resourceDeletedRef = useRef(false);
  const excalidrawApiRef = useRef<ExcalidrawImperativeAPI | null>(null);
  const canvasContainerRef = useRef<HTMLDivElement>(null);
  // The others who have this canvas open: their pointers and selections.
  const liveCanvas = useLiveCanvas(useLiveFile(ctx, relativePath), excalidrawApiRef, activePageId, canvasContainerRef);

  // The package path follows a rename of the open canvas without a reload: every read and write
  // takes the current path from this ref, and a new path alone never starts a load.
  folderPathRef.current = folderPath;

  useEffect(() => { docRef.current = doc; }, [doc]);
  useEffect(() => { activePageIdRef.current = activePageId; }, [activePageId]);

  useLayoutEffect(() => {
    switchingRef.current = true;
  }, []);

  const loadCanvas = useCallback(async () => {
    const folderPath = folderPathRef.current;
    if (!folderPath || resourceDeletedRef.current) {
      switchingRef.current = false;
      return;
    }

    if (userDirtyRef.current) return;
    loadedRef.current = false;
    switchingRef.current = true;
    const gen = ++loadGenRef.current;

    try {
      await pendingSaves.get(folderPath);
      const [scene, copies] = await Promise.allSettled([
        adapter.loadDocument({ path: `${folderPath}/${sceneName}`, basePath: folderPath }),
        adapter.listConflictScenes(),
      ]);
      if (resourceDeletedRef.current || loadGenRef.current !== gen) return;
      if (copies.status === "fulfilled") setConflictScenes(copies.value);
      if (scene.status === "rejected") throw scene.reason;
      const { content } = scene.value;

      const canvasDoc = parseCanvasJson(content);
      if (canvasDoc.pages.length === 0) {
        canvasDoc.pages.push({
          id: generatePageId(),
          name: "Page 1",
          order: 0,
          elements: [],
          appState: {},
        });
      }

      const [sha256, assets] = await Promise.all([
        sceneDigest(content),
        Promise.allSettled(canvasDoc.fileMetas.map(async (meta): Promise<BinaryFileData> => {
          const base64 = await adapter.loadImage(meta);
          return {
            ...meta,
            id: meta.id as BinaryFileData["id"],
            mimeType: meta.mimeType as BinaryFileData["mimeType"],
            dataURL: `data:${meta.mimeType};base64,${base64}` as BinaryFileData["dataURL"],
          };
        })),
      ]);
      if (resourceDeletedRef.current || loadGenRef.current !== gen) return;
      const missing = assets.some((asset) => asset.status === "rejected");
      setImagesMissing(missing);
      if (missing && docRef.current && savedSceneRef.current?.name === sceneName) {
        // The scene and images may arrive in different Mirror passes.
        // Keep the last complete scene visible until the images arrive.
        loadedRef.current = true;
        switchingRef.current = false;
        return;
      }
      const loadedFiles: BinaryFiles = {};
      for (const asset of assets) if (asset.status === "fulfilled") loadedFiles[asset.value.id] = asset.value;
      savedImageMetas.current = new Map(canvasDoc.fileMetas
        .filter((meta) => loadedFiles[meta.id])
        .map((meta) => [meta.id, meta]));
      savedSceneRef.current = { name: sceneName, sha256 };

      loadedRef.current = true;
      setError(null);
      syncLoadRef.current = true;
      docRef.current = canvasDoc;
      setDoc(canvasDoc);
      const restoredId = activePageIdRef.current;
      const validId =
        restoredId && canvasDoc.pages.some((p) => p.id === restoredId)
          ? restoredId
          : canvasDoc.pages[0]?.id ?? null;
      setActivePageId(validId);
      setFiles(loadedFiles);
      setLoading(false);

      if (validId) {
        const activePageData = canvasDoc.pages.find((p) => p.id === validId);
        if (activePageData) {
          const targetElements = [...activePageData.elements] as ExcalidrawElement[];
          const filesToAdd = Object.keys(loadedFiles).length > 0 ? Object.values(loadedFiles) : null;
          latestSceneRef.current = null;
          requestAnimationFrame(() => {
            if (loadGenRef.current !== gen) return;
            const api = excalidrawApiRef.current;
            if (!api) {
              switchingRef.current = false;
              return;
            }
            const background = activePageData.appState.viewBackgroundColor;
            api.updateScene({
              elements: targetElements,
              ...(background != null && { appState: { viewBackgroundColor: background } }),
            });
            if (filesToAdd) api.addFiles(filesToAdd);
            requestAnimationFrame(() => {
              requestAnimationFrame(() => {
                if (loadGenRef.current !== gen) return;
                switchingRef.current = false;
                if (!latestSceneRef.current && api) {
                  const elements = api.getSceneElements();
                  const appState = api.getAppState();
                  latestSceneRef.current = {
                    elements,
                    appState,
                    files: api.getFiles(),
                  };
                  sceneRevisionRef.current = sceneRevision(elements, appState.viewBackgroundColor);
                }
              });
            });
          });
        } else {
          switchingRef.current = false;
        }
      } else {
        switchingRef.current = false;
      }
    } catch (cause) {
      if (resourceDeletedRef.current || loadGenRef.current !== gen) return;
      // Renamed while it was being read: read it again at its new path instead of failing.
      if (folderPathRef.current !== folderPath) {
        void loadCanvasRef.current();
        return;
      }
      loadedRef.current = false;
      latestSceneRef.current = null;
      docRef.current = null;
      excalidrawApiRef.current = null;
      setDoc(null);
      setError("This canvas could not be opened. Your file has been preserved.");
      console.error("[canvas] failed to load canvas.json:", cause);
      setLoading(false);
    }
  }, [adapter, sceneName, setActivePageId]);

  // Load when the page opens, the data source changes or another scene is chosen; not when the
  // package was renamed (folderPath alone), so a rename keeps the open canvas as it is.
  const loadCanvasRef = useRef(loadCanvas);
  loadCanvasRef.current = loadCanvas;
  useEffect(() => {
    void loadCanvasRef.current();
  }, [adapter, sceneName]);


  const sync = useResourceSync(resourceId, {
    onMetaChange: () => {
      loadCanvas();
    },
    onContentChange: (change) => {
      if (change?.paths?.length) {
        const mediaPaths = new Set(docRef.current?.fileMetas.map(({ mediaPath }) => mediaPath));
        for (const { mediaPath } of savedImageMetas.current.values()) mediaPaths.add(mediaPath);
        if (!change.paths.some((path) => path.startsWith(`${relativePath}/`) || mediaPaths.has(path))) return;
      }
      if (userDirtyRef.current || saveTimerRef.current) {
        reloadAfterSaveRef.current = true;
        return;
      }
      loadCanvas();
    },
    onDelete: () => {
      resourceDeletedRef.current = true;
      loadGenRef.current += 1;
      userDirtyRef.current = false;
      switchingRef.current = false;
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      setResourceDeleted(true);
    },
  });

  // A followed rename is announced by Docs as a content change; it is our own move, not new content.
  const followedPathRef = useRef(folderPath);
  useEffect(() => {
    if (followedPathRef.current === folderPath) return;
    followedPathRef.current = folderPath;
    sync.markLocalSave();
  }, [folderPath, sync]);

  const flushSave = useCallback(async () => {
    saveTimerRef.current = null;
    if (!loadedRef.current || resourceDeletedRef.current || !userDirtyRef.current) return;
    if (isReadOnly()) {
      setSaveError(READ_ONLY_NOTICE);
      return;
    }

    const fp = folderPathRef.current;
    const currentDoc = docRef.current;
    const currentPageId = activePageIdRef.current;
    const scene = latestSceneRef.current;
    if (!fp || !currentDoc) return;

    const pages = currentDoc.pages.map((page) => {
      if (page.id === currentPageId && scene) {
        return {
          ...page,
          elements: scene.elements,
          appState: {
            scrollX: scene.appState.scrollX,
            scrollY: scene.appState.scrollY,
            zoom: scene.appState.zoom,
            viewBackgroundColor: scene.appState.viewBackgroundColor,
          } as PageAppState,
        };
      }
      return page;
    });

    const revision = editRevision.current;
    const save = async () => {
      if (!loadedRef.current || resourceDeletedRef.current) return;
      const fileMetas = new Map(currentDoc.fileMetas.map((meta) => [meta.id, meta]));
      for (const [id, meta] of savedImageMetas.current) fileMetas.set(id, meta);
      const referencedIds = referencedImages(pages);
      for (const id of referencedIds) {
        if (fileMetas.has(id)) continue;
        const file = scene?.files[id];
        if (!file?.dataURL) throw new Error("Canvas image data is unavailable");
        const meta = newCanvasImage({ id, mimeType: file.mimeType, created: file.created });
        const bytes = dataUrlToBytes(file.dataURL);
        await adapter.saveImage(meta, Array.from(bytes));
        savedImageMetas.current.set(id, meta);
        fileMetas.set(id, meta);
      }

      const canvasDoc: CanvasDocument = {
        version: 2,
        pages,
        fileMetas: Array.from(fileMetas.values()).filter((meta) => referencedIds.has(meta.id)),
      };

      if (!loadedRef.current || resourceDeletedRef.current) return;
      const baseline = savedSceneRef.current;
      if (!baseline) return;
      const path = `${fp}/${baseline.name}`;
      const content = JSON.stringify(canvasDoc);
      const sha256 = await sceneDigest(content);
      if (resourceDeletedRef.current) return;
      let savedName = baseline.name;
      try {
        await adapter.saveDocument({ path, basePath: fp, content, expectedSha256: baseline.sha256 });
      } catch (error) {
        if (!String((error as { message?: unknown })?.message ?? error).includes("File changed on disk")) throw error;
        savedName = await adapter.createConflictScene(content);
      }
      savedSceneRef.current = { name: savedName, sha256 };
      if (savedName !== baseline.name) {
        setConflictScenes((copies) => [...new Set([...copies, savedName])].sort());
        setSceneName(savedName);
      }
      lastSavedAt.current = new Date().toISOString();
      setSaveError(null);
      sync.markLocalSave();
      if (resourceId) adapter.announceContentChanged({ resourceId }).catch(() => {});
      if (revision !== editRevision.current) return;
      userDirtyRef.current = false;
      // Keep images even when the current version no longer uses them.
      // A conflict copy can still refer to the same package assets.
    };
    const pending = (pendingSaves.get(fp) ?? Promise.resolve()).then(save).catch((cause) => {
      setSaveError(isReadOnlyRefusal(cause) ? READ_ONLY_NOTICE : SAVE_FAILED);
      console.error("[canvas] failed to save canvas.json:", cause);
    });
    pendingSaves.set(fp, pending);
    await pending;
    if (pendingSaves.get(fp) === pending) pendingSaves.delete(fp);
    if (reloadAfterSaveRef.current && !userDirtyRef.current) {
      reloadAfterSaveRef.current = false;
      if (savedSceneRef.current?.name === sceneName) void loadCanvas();
    }
  }, [adapter, sync, resourceId, sceneName, loadCanvas]);

  // Drawing that a lowered role kept from being saved stays in view until the person lets it go.
  const showSavedCanvas = useCallback(() => {
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = null;
    userDirtyRef.current = false;
    reloadAfterSaveRef.current = false;
    setSaveError(null);
    void loadCanvas();
  }, [loadCanvas]);
  useEffect(() => {
    if (!readOnly) setSaveError((error) => error === READ_ONLY_NOTICE ? SAVE_FAILED : error);
  }, [readOnly]);

  const switchScene = useCallback(async (name: string) => {
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    if (userDirtyRef.current) await flushSave();
    if (!userDirtyRef.current) setSceneName(name);
  }, [flushSave]);

  const switchToPage = useCallback(
    (
      targetPageId: string,
      targetElements?: readonly ExcalidrawElement[],
      targetAppState?: PageAppState,
    ) => {
      const api = excalidrawApiRef.current;
      if (!api || targetPageId === activePageIdRef.current) return;

      const outgoingPageId = activePageIdRef.current;
      if (outgoingPageId) {
        const curElements = api.getSceneElements();
        const curAppState = api.getAppState();
        setDoc((prev) => {
          if (!prev) return prev;
          return {
            ...prev,
            pages: prev.pages.map((p) =>
              p.id === outgoingPageId
                ? {
                    ...p,
                    elements: curElements,
                    appState: {
                      scrollX: curAppState.scrollX,
                      scrollY: curAppState.scrollY,
                      zoom: curAppState.zoom,
                      viewBackgroundColor: curAppState.viewBackgroundColor,
                    },
                  }
                : p,
            ),
          };
        });
      }

      const pageInDoc = docRef.current?.pages.find((p) => p.id === targetPageId);
      const elements = targetElements ?? pageInDoc?.elements ?? [];
      const pageAppState = targetAppState ?? pageInDoc?.appState ?? {};

      switchingRef.current = true;
      latestSceneRef.current = null;
      api.updateScene({
        elements: [...elements] as ExcalidrawElement[],
        ...(pageAppState.viewBackgroundColor != null && {
          appState: { viewBackgroundColor: pageAppState.viewBackgroundColor },
        }),
      });
      if (pageAppState.scrollX != null && pageAppState.scrollY != null) {
        api.updateScene({
          appState: {
            scrollX: pageAppState.scrollX,
            scrollY: pageAppState.scrollY,
            zoom: (pageAppState.zoom ?? { value: 1 }) as AppState["zoom"],
          },
        });
      } else {
        api.scrollToContent();
      }
      api.history.clear();

      setActivePageId(targetPageId);

      const loadGeneration = loadGenRef.current;
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          if (loadGenRef.current !== loadGeneration || resourceDeletedRef.current) return;
          const elements = api.getSceneElements();
          const appState = api.getAppState();
          latestSceneRef.current = { elements, appState, files: api.getFiles() };
          sceneRevisionRef.current = sceneRevision(elements, appState.viewBackgroundColor);
          switchingRef.current = false;
        });
      });
    },
    [setActivePageId],
  );

  const addPage = useCallback(() => {
    const currentDoc = docRef.current;
    if (!currentDoc) return;

    const maxOrder = Math.max(...currentDoc.pages.map((p) => p.order), -1);
    const pageNum = currentDoc.pages.length + 1;
    const newPage: CanvasPage = {
      id: generatePageId(),
      name: `Page ${pageNum}`,
      order: maxOrder + 1,
      elements: [],
      appState: {},
    };
    setDoc((prev) => (prev ? { ...prev, pages: [...prev.pages, newPage] } : prev));
    switchToPage(newPage.id, [], {});
  }, [switchToPage]);

  const renamePage = useCallback((pageId: string, name: string) => {
    setDoc((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        pages: prev.pages.map((p) => (p.id === pageId ? { ...p, name } : p)),
      };
    });
  }, []);

  const deletePage = useCallback(
    (pageId: string) => {
      const currentDoc = docRef.current;
      if (!currentDoc || currentDoc.pages.length <= 1) return;

      const remaining = currentDoc.pages.filter((p) => p.id !== pageId);
      setDoc((prev) => (prev ? { ...prev, pages: remaining } : prev));

      if (pageId === activePageIdRef.current) {
        const sorted = [...remaining].sort((a, b) => a.order - b.order);
        switchToPage(sorted[0].id);
      }
    },
    [switchToPage],
  );

  const reorderPages = useCallback((reordered: CanvasPage[]) => {
    setDoc((prev) => {
      if (!prev) return prev;
      return { ...prev, pages: reordered };
    });
  }, []);

  const handleChange = useCallback(
    (elements: readonly ExcalidrawElement[], appState: AppState, files: BinaryFiles) => {
      if (!loadedRef.current || switchingRef.current) return;
      liveCanvas.onSelection(appState.selectedElementIds);

      const previous = latestSceneRef.current && sceneRevisionRef.current;
      const revision = sceneRevision(elements, appState.viewBackgroundColor);
      const readyImageIds = new Set(Object.keys(files));
      const newImageData = userDirtyRef.current && [...readyImageIds].some((id) => !readyImageIdsRef.current.has(id));
      readyImageIdsRef.current = readyImageIds;
      latestSceneRef.current = { elements, appState, files };
      sceneRevisionRef.current = revision;
      // Reloads and viewport changes must not echo a received scene back.
      if (!previous || (previous === revision && !newImageData) || isReadOnly()) return;

      userDirtyRef.current = true;
      editRevision.current++;
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
      saveTimerRef.current = setTimeout(flushSave, SAVE_DEBOUNCE_MS);
    },
    [flushSave, liveCanvas],
  );

  // Browser drag image URL ref. Set when child webview emits
  // `browser-image-drag` (data: or http URL).
  const browserDragUrlRef = useRef<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    let unlisten: (() => void) | undefined;
    listen<{ id: string; dataUrl?: string; url?: string }>("browser-image-drag", (event) => {
      if (cancelled) return;
      browserDragUrlRef.current = event.payload.dataUrl ?? event.payload.url ?? null;
      setTimeout(() => {
        browserDragUrlRef.current = null;
      }, 5000);
    })
      .then((fn) => {
        if (cancelled) fn();
        else unlisten = fn;
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, []);

  // ── Stock image insert (Stock Images picker) ─
  // Flow: .download (fires required provider tracking, returns direct URL)
  // → Stock Images' normalized fetchToTemp (stable image extension)
  // → the existing handleDropPaths insert pipeline.
  const [stockPickerOpen, setStockPickerOpen] = useState(false);
  const [stockDetailImage, setStockDetailImage] = useState<NormalizedImage | null>(null);
  const [stockImport, setStockImport] = useState<{ id: string; status: string } | null>(null);
  const [stockImportedIds, setStockImportedIds] = useState<Set<string>>(() => new Set());
  const [stockQueue, setStockQueue] = useState<QueuedStockImage[]>([]);
  const stockImportedIdsRef = useRef(new Set<string>());
  const stockQueueRef = useRef(new SerialImportQueue<QueuedStockImage>());
  const stockQueuedIds = useMemo(() => new Set(stockQueue.map((item) => item.id)), [stockQueue]);
  const hasDesignBundle = useDesignBundleAccess(ctx);
  useEffect(() => {
    if (hasDesignBundle) return;
    setStockPickerOpen(false);
    setStockDetailImage(null);
    setStockImportedIds(new Set());
    stockImportedIdsRef.current.clear();
    stockQueueRef.current.clearQueued();
    setStockQueue([]);
  }, [hasDesignBundle]);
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

  // Drop handler for both Finder paths and browser-image URLs.
  const handleDropPaths = useCallback(
    async (imagePaths: string[], position?: { x: number; y: number }, sharedAsset?: DocsMediaAsset): Promise<boolean> => {
      const api = excalidrawApiRef.current;
      const fp = folderPathRef.current;
      if (!loadedRef.current || !api || !fp || imagePaths.length === 0 || isReadOnly()) return false;

      try {
        const container = canvasContainerRef.current;
        const appState = api.getAppState();
        let sceneX = 0;
        let sceneY = 0;
        if (position && container) {
          const rect = container.getBoundingClientRect();
          const viewportX = position.x - rect.left;
          const viewportY = position.y - rect.top;
          sceneX = viewportX / appState.zoom.value - appState.scrollX;
          sceneY = viewportY / appState.zoom.value - appState.scrollY;
        }

        let offsetX = 0;
        const newElements: ExcalidrawElement[] = [];
        const newFiles: BinaryFileData[] = [];
        const newMetas: FileMeta[] = [];

        for (const imgPath of imagePaths.slice(0, 20)) {
          const sourceExt = imgPath.split(".").pop()?.toLowerCase() ?? "png";
          const mimeType = mimeFromExt(sourceExt);
          const fileId = crypto.randomUUID();
          const created = Date.now();
          const meta = sharedAsset
            ? { id: fileId, mimeType, created, mediaPath: sharedAsset.relativePath }
            : newCanvasImage({ id: fileId, mimeType, created });
          const base64 = sharedAsset
            ? await adapter.loadImage(meta)
            : await adapter.loadAssetBytes({ path: imgPath, basePath: pathDirname(imgPath) });
          const dataUrl = `data:${mimeType};base64,${base64}` as BinaryFileData["dataURL"];
          const { width, height } = await getImageDimensions(dataUrl);
          if (excalidrawApiRef.current !== api || resourceDeletedRef.current) return false;
          if (!sharedAsset) await adapter.saveImage(meta, Array.from(dataUrlToBytes(dataUrl)));

          newFiles.push({
            id: fileId as BinaryFileData["id"],
            mimeType: mimeType as BinaryFileData["mimeType"],
            dataURL: dataUrl,
            created,
          });
          newMetas.push(meta);

          newElements.push({
            type: "image",
            id: crypto.randomUUID(),
            x: sceneX + offsetX - width / 2,
            y: sceneY - height / 2,
            width,
            height,
            fileId: fileId as BinaryFileData["id"],
            status: "saved",
            scale: [1, 1],
            crop: null,
            strokeColor: "transparent",
            backgroundColor: "transparent",
            fillStyle: "solid",
            strokeWidth: 0,
            strokeStyle: "solid",
            roughness: 0,
            opacity: 100,
            angle: 0,
            seed: Math.floor(Math.random() * 2_000_000_000),
            version: 1,
            versionNonce: Math.floor(Math.random() * 2_000_000_000),
            index: null,
            isDeleted: false,
            groupIds: [],
            frameId: null,
            boundElements: null,
            updated: Date.now(),
            link: null,
            locked: false,
            roundness: null,
          } as unknown as ExcalidrawElement);

          offsetX += width + 20;
        }

        if (excalidrawApiRef.current !== api || resourceDeletedRef.current) return false;
        api.addFiles(newFiles);
        const existingElements = api.getSceneElements();
        const nextElements = [...existingElements, ...newElements];
        api.updateScene({ elements: nextElements });

        // Excalidraw normally reports this through onChange, but that callback
        // can arrive after the host begins unmounting the page (for example
        // when the user navigates away immediately after a stock-image
        // import). Keep the latest scene eagerly so the unmount flush cannot
        // serialize the pre-import scene and prune the newly written asset.
        latestSceneRef.current = {
          elements: nextElements,
          appState: api.getAppState(),
          files: api.getFiles(),
        };
        userDirtyRef.current = true;
        editRevision.current++;

        setDoc((prev) => {
          if (!prev) return prev;
          const next = { ...prev, fileMetas: [...prev.fileMetas, ...newMetas] };
          docRef.current = next;
          return next;
        });

        for (const meta of newMetas) {
          savedImageMetas.current.set(meta.id, meta);
        }
      } catch (e) {
        console.error("[canvas] image drop failed:", e);
        return false;
      }
      return true;
    },
    [adapter],
  );

  // Native webview drag-drop (Finder) + browser image drag (URL).
  useEffect(() => {
    if (!folderPath) return;
    let cancelled = false;
    let unlisten: (() => void) | undefined;

    getCurrentWebview()
      .onDragDropEvent(async (event) => {
        if (cancelled || isReadOnly()) return;
        if (event.payload.type !== "drop") return;

        const paths = event.payload.paths.filter(isImagePath);
        if (paths.length > 0) {
          await handleDropPaths(paths, event.payload.position);
          return;
        }

        const url = browserDragUrlRef.current;
        if (!url) return;
        browserDragUrlRef.current = null;

        try {
          const tempPath = await adapter.fetchRemoteToTemp({ url });
          if (!tempPath || !isImagePath(tempPath)) return;
          await handleDropPaths([tempPath], event.payload.position);
        } catch (e) {
          console.error("[canvas] browser image drop failed:", e);
        }
      })
      .then((fn) => {
        if (cancelled) fn();
        else unlisten = fn;
      })
      .catch(() => {});

    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [folderPath, handleDropPaths, adapter]);

  const processStockQueue = useCallback(async () => {
    const queue = stockQueueRef.current;
    await queue.drain(async ({ id: importId, image }) => {
      setStockQueue(queue.queuedItems());
      setStockImport({ id: importId, status: "Resolving image…" });
      try {
        const { url } = (await callStockImages("@wiredwp.com/stock-images.download", {
          provider: image.provider,
          id: image.id,
          url: image.full,
          downloadLocation: image.downloadLocation,
        })) as { url: string };
        setStockImport({ id: importId, status: "Downloading image…" });
        const tempPath = await fetchStockImageToTemp(callStockImages, url);
        setStockImport({ id: importId, status: "Adding to canvas…" });
        const inserted = await handleDropPaths([tempPath]);
        if (!inserted) throw new Error("Canvas is not ready to add the stock image");
        stockImportedIdsRef.current.add(importId);
        setStockImportedIds(new Set(stockImportedIdsRef.current));
      } catch (e) {
        console.error("[canvas] stock image insert failed:", e);
        setStockImport({ id: importId, status: "Insert failed — please try again" });
        await new Promise((resolve) => setTimeout(resolve, 1200));
      }
    });
    setStockImport(null);
  }, [callStockImages, handleDropPaths]);

  const handleStockPick = useCallback(
    (image: NormalizedImage) => {
      const importId = `${image.provider}:${image.id}`;
      const queue = stockQueueRef.current;
      if (stockImportedIdsRef.current.has(importId) || queue.hasPending(importId)) return;
      if (!queue.enqueue({ id: importId, image })) return;
      setStockQueue(queue.queuedItems());
      void processStockQueue();
    },
    [processStockQueue],
  );

  // Save doc to disk when it changes (rename, delete, reorder).
  useEffect(() => {
    if (!doc || !folderPathRef.current) return;
    if (doc === lastEffectDocRef.current) return;
    lastEffectDocRef.current = doc;
    if (syncLoadRef.current) {
      syncLoadRef.current = false;
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      return;
    }
    // Turning pages keeps the left page's place in the document too; that is no edit of a Viewer's.
    if (isReadOnly()) return;
    userDirtyRef.current = true;
    editRevision.current++;
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(flushSave, SAVE_DEBOUNCE_MS);
  }, [doc, flushSave]);

  const flushPending = useCallback(async () => {
    if (saveTimerRef.current && !resourceDeletedRef.current) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
      await flushSave();
    }
    const fp = folderPathRef.current;
    if (fp) await pendingSaves.get(fp);
  }, [flushSave]);
  const flushPendingRef = useRef(flushPending);
  flushPendingRef.current = flushPending;
  useEffect(() => {
    if (!registerFlush) return;
    registerFlush(() => flushPendingRef.current());
    return () => registerFlush(null);
  }, [registerFlush]);

  // Save on unmount if pending edits exist.
  useEffect(() => {
    return () => {
      if (saveTimerRef.current && !resourceDeletedRef.current) {
        clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
        flushSave();
      }
    };
  }, [flushSave]);

  const activePage = doc?.pages.find((p) => p.id === activePageId) ?? null;

  // ── Export (system save dialog) ────────────────────────────────
  const handleExport = useCallback(
    async (format: "png" | "svg") => {
      const api = excalidrawApiRef.current;
      if (!api) return;

      const elements = api.getSceneElements();
      const appState = api.getAppState();
      const filesObj = api.getFiles();
      if (!elements || elements.length === 0) {
        console.warn("[canvas] export: no elements on active page");
        return;
      }

      const pageName = activePage?.name?.trim() || "canvas";
      const slug = pageName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "canvas";
      const ext = format;
      const defaultName = `${slug}.${ext}`;

      // The export goes where the user chooses (the system Save dialog, backend saveBytesAs).
      const filters = [
        format === "png"
          ? { name: "PNG Image", extensions: ["png"] }
          : { name: "SVG Image", extensions: ["svg"] },
      ];
      try {
        let bytes: Uint8Array;
        if (format === "png") {
          const blob = await exportToBlob({
            elements: elements as any,
            appState: { ...appState, exportBackground: true } as any,
            files: filesObj,
            mimeType: "image/png",
          });
          bytes = new Uint8Array(await blob.arrayBuffer());
        } else {
          const svg = await exportToSvg({
            elements: elements as any,
            appState: { ...appState, exportBackground: true } as any,
            files: filesObj,
          });
          bytes = new TextEncoder().encode(new XMLSerializer().serializeToString(svg));
        }
        let binary = "";
        for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
        await callMethod("@rightplace/docs.saveBytesAs", { base64: btoa(binary), defaultFileName: defaultName, filters });
      } catch (e) {
        console.error(`[canvas] export ${format} failed:`, e);
      }
    },
    [activePage, adapter],
  );

  const initialData = useMemo(
    () =>
      activePage
        ? {
            elements: activePage.elements,
            appState: activePage.appState,
            files,
          }
        : undefined,
    [activePage, files],
  );

  if (resourceDeleted) return null;

  const versionPicker = (conflictScenes.length > 0 || sceneName !== CANVAS_FILENAME) && (
    <Select value={sceneName} onValueChange={(name) => void switchScene(name)}>
      <SelectTrigger aria-label="Canvas version" className="comp-canvas__version-trigger"><SelectValue /></SelectTrigger>
      <SelectContent className="comp-canvas__version-menu">
        <SelectItem value={CANVAS_FILENAME}>Current version</SelectItem>
        {conflictScenes.map((name, index) => <SelectItem key={name} value={name}>Conflict copy {index + 1}</SelectItem>)}
      </SelectContent>
    </Select>
  );

  const pageDropdown = doc && activePageId && (
    <CanvasPageDropdown
      pages={doc.pages}
      activePageId={activePageId}
      onSwitchPage={switchToPage}
      onAddPage={addPage}
      onRenamePage={renamePage}
      onDeletePage={deletePage}
      onReorderPages={reorderPages}
    />
  );

  if (error) {
    return (
      <div className="page-resource-canvas page-resource-canvas--error h-full bg-background flex flex-col items-center justify-center gap-2">
        <p role="alert" className="text-muted-foreground">{error}</p>
        <Button className="page-resource-canvas__retry-load" onClick={() => void loadCanvas()}>Try again</Button>
        {versionPicker}
      </div>
    );
  }

  if (loading) {
    return <div className="page-resource-canvas page-resource-canvas--loading h-full bg-background" />;
  }

  return (
    <div ref={canvasContainerRef} className="page-resource-canvas relative h-full w-full">
      <style>{`
        .page-resource-canvas .excalidraw .sidebar-trigger.default-sidebar-trigger,
        .page-resource-canvas .excalidraw .help-icon { display: none !important; }
        .page-resource-canvas .excalidraw .HelpDialog { display: none !important; }
        .page-resource-canvas .excalidraw .HintViewer { display: none !important; }
        .excalidraw [data-testid="toolbar-embeddable"] { display: none !important; }
        .excalidraw [data-testid="toolbar-embeddable"] ~ [data-testid="toolbar-embeddable"] { display: flex !important; }
        .page-resource-canvas .excalidraw .App-toolbar-container {
          transform: scale(0.82);
          transform-origin: center top;
        }
        .page-resource-canvas .excalidraw {
          --default-bg-color: var(--background);
          --island-bg-color: var(--card);
          --input-bg-color: var(--card);
          --input-border-color: var(--border);
          --input-hover-bg-color: var(--accent);
          --popup-bg-color: var(--popover);
          --popup-secondary-bg-color: var(--popover);
          --popup-text-color: var(--foreground);
          --color-surface-lowest: var(--background);
          --color-surface-low: var(--card);
          --color-surface-mid: var(--accent);
          --color-surface-high: var(--muted);
          --color-on-surface: var(--foreground);
          --color-border-outline: var(--border);
          --color-border-outline-variant: var(--border);
          --dialog-border-color: var(--border);
        }
      `}</style>
      {saveError && (
        <div role={saveError === READ_ONLY_NOTICE ? "status" : "alert"} className="page-resource-canvas__save-error absolute bottom-2 left-2 z-10 flex items-center gap-2 rounded bg-background p-2">
          {saveError}
          {saveError === READ_ONLY_NOTICE ? (
            <Button className="page-resource-canvas__show-saved" onClick={showSavedCanvas}>Show saved canvas</Button>
          ) : (
            <Button className="page-resource-canvas__retry-save" onClick={() => void flushSave()}>Retry save</Button>
          )}
        </div>
      )}
      {!saveError && imagesMissing && (
        <p role="status" className="page-resource-canvas__image-status absolute bottom-2 left-2 z-10 rounded bg-background p-2">
          Some canvas images are unavailable. <Button onClick={() => void loadCanvas()}>Reload images</Button>
        </p>
      )}
      <CanvasSurface
        initialData={initialData}
        theme={isLight ? THEME.LIGHT : THEME.DARK}
        viewModeEnabled={readOnly || undefined}
        onChange={handleChange}
        onPointerUpdate={liveCanvas.onPointerUpdate}
        excalidrawAPI={(api) => {
          excalidrawApiRef.current = api;
          liveCanvas.draw();
        }}
        renderTopRightUI={() =>
          doc && activePageId && !readOnly ? (
            <div className="comp-canvas__top-right flex items-center gap-1">
              {versionPicker}
              <button type="button"
                className="comp-canvas__media-library flex items-center justify-center w-8 h-8 rounded opacity-70 hover:opacity-100 hover:bg-foreground/[0.06]"
                title="Media library" aria-label="Media library"
                onClick={() => onOpenMediaLibrary((asset) => handleDropPaths([asset.path], undefined, asset))}>
                <Images size={16} />
              </button>
              {hasDesignBundle && (
                <button
                  type="button"
                  className="comp-canvas__stock-image-btn flex items-center justify-center w-8 h-8 rounded hover:bg-foreground/[0.06]"
                  data-rp-action="stock-images.open"
                  title="Insert stock image"
                  onClick={() => {
                    setStockImportedIds(new Set());
                    setStockPickerOpen(true);
                  }}
                >
                  <ImagePlus size={16} />
                </button>
              )}
              {pageDropdown}
            </div>
          ) : null
        }
      >
        <MainMenu>
          <MainMenu.Item icon={<Download size={16} />} onSelect={() => handleExport("png")}>
            Export as PNG…
          </MainMenu.Item>
          <MainMenu.Item icon={<FileImage size={16} />} onSelect={() => handleExport("svg")}>
            Export as SVG…
          </MainMenu.Item>
          <MainMenu.Separator />
          {!readOnly && <MainMenu.DefaultItems.ClearCanvas />}
          {!readOnly && <MainMenu.DefaultItems.ChangeCanvasBackground />}
          <MainMenu.DefaultItems.ToggleTheme />
          <MainMenu.Separator />
          <MainMenu.Item icon={<HelpCircle size={16} />} onSelect={() => setHelpOpen(true)}>
            Help
          </MainMenu.Item>
        </MainMenu>
      </CanvasSurface>
      {/* Drawn here for a Viewer, so that turning pages does not depend on what Excalidraw's view mode keeps. */}
      {readOnly && pageDropdown && (
        <div className="comp-canvas__top-right comp-canvas__top-right--read absolute right-4 top-4 z-10 flex items-center gap-1">
          {versionPicker}
          {pageDropdown}
        </div>
      )}
      <CanvasHelpModal open={helpOpen} onClose={() => setHelpOpen(false)} />
      {/* Stock image picker (Stock Images) */}
      <Modal
        open={hasDesignBundle && stockPickerOpen && !readOnly}
        onClose={() => {
          setStockPickerOpen(false);
          setStockDetailImage(null);
          setStockImportedIds(new Set());
          stockImportedIdsRef.current.clear();
          stockQueueRef.current.clearQueued();
          setStockQueue([]);
        }}
        maxWidth={STOCK_IMAGES_PICKER_MODAL.maxWidth}
        height={STOCK_IMAGES_PICKER_MODAL.height}
        className={`comp-canvas__stock-picker-modal ${STOCK_IMAGES_PICKER_MODAL.className}`}
      >
        <Modal.Header className="comp-canvas__stock-picker-header shrink-0">
          Insert stock image <StockImagesAlphaBadge />
        </Modal.Header>
        <Modal.Body
          className={`comp-canvas__stock-picker ${STOCK_IMAGES_PICKER_MODAL.bodyClassName}`}
        >
          <StockImagesPicker
            callMethod={callStockImages}
            onPick={handleStockPick}
            onPreview={setStockDetailImage}
            importingId={stockImport?.id}
            importStatus={stockImport?.status}
            queuedIds={stockQueuedIds}
            importedIds={stockImportedIds}
            resourceId={resourceId}
          />
        </Modal.Body>
      </Modal>
      <StockImageDetailModal
        image={hasDesignBundle && !readOnly ? stockDetailImage : null}
        resourceId={resourceId}
        confirmLabel="Add to canvas"
        onClose={() => setStockDetailImage(null)}
        onConfirm={async (image) => {
          setStockDetailImage(null);
          await handleStockPick(image);
        }}
      />
    </div>
  );
}
