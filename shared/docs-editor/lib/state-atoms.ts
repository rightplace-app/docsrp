// shared/docs-editor/lib/state-atoms.ts
//
// Module-scope jotai atoms for everything `DocsEditorPanel` persists.
// Wired into `defineAppletState` in `applets/docs/src/App.tsx` so the
// whole snapshot lives in ONE `applet_state` row keyed
// `docs:<resourceId>`. Cascade-deletes with the resource; 5s debounce on
// the persister.

import { atom } from "jotai";

import type { GraphCameraInfo } from "./types.js";

export const expandedFoldersAtom = atom<string[]>([]);
export const selectedFileAtom = atom<string[]>([]);
export const navigatorWidthAtom = atom<number>(220);
export const navigatorCollapsedAtom = atom<boolean>(false);
export const openFilePathAtom = atom<string | null>(null);
/** The open file's sync file id, with the path it belonged to: a rename made while
 *  RightPlace was closed is followed by it (lib/rename-follow.ts). */
export const openFileIdAtom = atom<{ path: string; id: string } | null>(null);
export const showSourceAtom = atom<boolean>(false);
export const graphModeAtom = atom<"global" | "target">("global");
export const graphWidthAtom = atom<number>(400);
export const showGraphAtom = atom<boolean>(false);
export const sourcePanelWidthAtom = atom<number>(400);
export const graphCameraAtom = atom<GraphCameraInfo | null>(null);
