import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import type { AppState } from "@excalidraw/excalidraw/types";

export interface FileMeta {
  id: string;
  mimeType: string;
  created: number;
  mediaPath?: string;
}

/** Per-page viewport state saved to disk */
export interface PageAppState {
  scrollX?: number;
  scrollY?: number;
  zoom?: AppState["zoom"];
  viewBackgroundColor?: string;
}

export interface CanvasPage {
  id: string;
  name: string;
  order: number;
  elements: readonly ExcalidrawElement[];
  appState: PageAppState;
}

/** V1 format (legacy single-scene) */
export interface SavedSceneV1 {
  elements?: readonly ExcalidrawElement[];
  appState?: Partial<AppState>;
  fileMetas?: FileMeta[];
}

/** V2 format (multi-page) */
export interface CanvasDocument {
  version: 2;
  pages: CanvasPage[];
  fileMetas: FileMeta[];
}
