// applets/spreadsheet/src/state/atoms.ts
//
// Module-scope jotai atoms persisted via `defineAppletState` (Pattern C).
// Per-resource doc snapshot keyed `spreadsheet:doc:<resourceId>` —
// remembers the active sheet, frozen row count, last border styling
// chosen in the toolbar, and the bulk-add row count. Cascade-deletes
// with the resource.

import { atom } from "jotai";
import { EMPTY_VIEW, type ViewConfig } from "../lib/viewConfig.js";

// ── Sheet selection ──────────────────────────────────────────────
export const activeSheetIdAtom = atom<string | null>(null);

// ── Frozen rows + bulk insert ────────────────────────────────────
export const frozenRowCountAtom = atom<number>(0);
export const bulkRowCountAtom = atom<number>(100);

// ── Toolbar border defaults ──────────────────────────────────────
export const borderStyleAtom = atom<"solid" | "dashed" | "dotted">("solid");
export const borderWidthAtom = atom<number>(0.5);
export const borderColorAtom = atom<string>("#000000");

// ── Per-sheet UI state (scroll + selection) ──────────────────────
/** Per-sheet vertical scroll offset (px), keyed by sheet id. */
export const scrollTopBySheetAtom = atom<Record<string, number>>({});
/** Per-sheet horizontal scroll offset (px), keyed by sheet id. */
export const scrollLeftBySheetAtom = atom<Record<string, number>>({});

export interface PersistedRange {
  minRow: number;
  maxRow: number;
  minCol: number;
  maxCol: number;
}
/** Per-sheet active cell range, keyed by sheet id. Coordinates are in
 *  display-column space (matches what SmartTable's `onCellRangeChange`
 *  emits and what `initialActiveRange` consumes). */
export const selectionBySheetAtom = atom<Record<string, PersistedRange>>({});

// ── Saved Views overlay (per sheet) ──────────────────────────────
/** Working view overlay applied to each sheet's grid, keyed by sheet id. */
export const viewConfigBySheetAtom = atom<Record<string, ViewConfig>>({});
/** Id of the saved view each sheet's overlay came from (null = Default),
 *  keyed by sheet id. */
export const activeViewIdBySheetAtom = atom<Record<string, string | null>>({});

/** Default overlay for a sheet with nothing applied yet. */
export function defaultViewConfig(): ViewConfig {
  return { ...EMPTY_VIEW };
}
