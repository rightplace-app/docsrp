// The spreadsheet's side of a shared file: the selected cell or range, and the text being typed into
// a cell. SmartTable draws the others' marks; nothing of theirs is written into the sheet.

import { useEffect, useMemo, useRef } from "react";
import type { TableCellRef, TableEditPreview, TableInteraction, TablePeerEditPreview, TablePeerPresence } from "@rightplace/smart-table";
import type { LiveFile, LivePeer } from "./live-file.js";
import { EDIT_TEXT_BYTES, cleanText, cutText, type Cell, type SheetPart } from "./live-value.js";
import { useLivePeers } from "./use-live-file.js";

/** A finished entry stays visible to the others until their file has it: files go out at most every 20 s. */
export const ENTERED_MS = 25_000;
/** The table's own palette, in the order of `rp-collab-2` to `rp-collab-8`: the nearest colour of each. */
const TABLE_COLORS = [2, 4, 1, 3, 0, 5, 6];

const toCell = (ref: TableCellRef): Cell => ({ r: ref.rowKey, c: ref.columnId });
const toRef = (cell: Cell): TableCellRef => ({ rowKey: cell.r, columnId: cell.c });
const sameCell = (a: TableCellRef, b: TableCellRef) => a.rowKey === b.rowKey && a.columnId === b.columnId;

/** Who selected what. The pointer over the table is not sent: the cells say enough. */
export function selectionOf(state: TableInteraction): Pick<SheetPart, "cell" | "range"> {
  const range = state.selectionRange;
  return {
    cell: state.activeCell && toCell(state.activeCell),
    range: range && !sameCell(range.start, range.end) ? [toCell(range.start), toCell(range.end)] : null,
  };
}

export function editOf(edit: TableEditPreview): NonNullable<SheetPart["edit"]> {
  return { cell: toCell(edit), ...cutText(cleanText(edit.value == null ? "" : String(edit.value)), EDIT_TEXT_BYTES) };
}

export function peerMarks(peers: readonly LivePeer[]): { peerPresence: TablePeerPresence[]; peerEdits: TablePeerEditPreview[] } {
  const peerPresence: TablePeerPresence[] = [];
  const peerEdits: TablePeerEditPreview[] = [];
  for (const { id, name, picture, letter, color, value: { sheet } } of peers) {
    if (!sheet) continue;
    const who = { peerId: id, label: name, colorIndex: TABLE_COLORS[color] ?? 7, avatar: picture || letter ? { picture: picture ?? null, letter: letter ?? "" } : null };
    if (sheet.cell) {
      peerPresence.push({
        ...who,
        activeCell: toRef(sheet.cell),
        selectionRange: sheet.range && { start: toRef(sheet.range[0]), end: toRef(sheet.range[1]) },
        editingCell: null,
        cursor: null,
      });
    }
    if (sheet.edit) peerEdits.push({ ...who, ...toRef(sheet.edit.cell), value: sheet.edit.text, truncated: sheet.edit.cut });
  }
  return { peerPresence, peerEdits };
}

/** SmartTable's collaboration props, or none while the file is not seen together. */
export function useLiveSheet(live: LiveFile | null) {
  const peers = useLivePeers(live);
  const marks = useMemo(() => peerMarks(peers), [peers]);
  const part = useRef<SheetPart>({ cell: null, range: null, edit: null });
  const entered = useRef<ReturnType<typeof setTimeout> | null>(null);

  const send = useMemo(() => {
    if (!live) return null;
    const publish = (change: Partial<SheetPart>) => {
      part.current = { ...part.current, ...change };
      live.publish({ sheet: part.current });
    };
    return {
      onPresenceChange: (state: TableInteraction) => publish(selectionOf(state)),
      onEditPreview: (edit: TableEditPreview | null) => {
        if (entered.current) clearTimeout(entered.current);
        entered.current = edit?.phase === "submitted" ? setTimeout(() => publish({ edit: null }), ENTERED_MS) : null;
        publish({ edit: edit && editOf(edit) });
      },
    };
  }, [live]);
  useEffect(() => {
    // The table tells a selection once; another stream of the same view has not heard it.
    live?.publish({ sheet: part.current });
    return () => {
      if (entered.current) clearTimeout(entered.current);
      part.current = { ...part.current, edit: null };
    };
  }, [live]);

  return send ? { ...marks, ...send } : null;
}
