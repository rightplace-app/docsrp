// PdfDocPanel — the PDF viewer + editor as mounted INSIDE the docs editor when
// a `.pdf` file is opened. It is the single-file counterpart of the standalone
// PDF applet's PdfWorkspacePanel: same undo/redo snapshot history, rotate,
// save/discard (write-through) and document-utility dispatch, but driven by one
// `path` prop instead of an internal file list (docs owns the file tree).
//
// Mounted keyed by path in DocsEditorPanel, so it remounts fresh per PDF — the
// baseline snapshot is seeded once on mount.

import { useCallback, useEffect, useRef, useState } from "react";
import type { AppletCtx } from "@rightplace/applet-sdk/v2";
import { useBridgedAtomEffect } from "@rightplace/applet-sdk/v2";
import PdfViewer from "./PdfViewer.js";
import { resolveMethods } from "./pdfMethods.js";
import {
  PDF_EDITED_KEY,
  PDF_FOLDER_CHANGED_KEY,
  type PdfEdited,
  type PdfFolderChanged,
} from "./lib/pdfWidgetBridge.js";

// Session-only undo/redo depth cap. Each entry holds a full PDF snapshot
// (base64), so the ceiling bounds memory for large documents.
const MAX_HISTORY = 20;

function b64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

interface Props {
  ctx: AppletCtx;
  /** Absolute path of the open PDF. */
  path: string;
  /** Docs folder root (basePath for all fs/pdf ops). */
  basePath: string;
  /** Bubble the unsaved-changes flag up to the docs editor (tab dirty dot). */
  onDirtyChange?: (dirty: boolean) => void;
  /** Reload the docs file tree — utilities that CREATE files (split / convert /
   *  merge → extracted.txt, page-N.jpg, merged.pdf) need the tree refreshed. */
  onFolderChanged?: () => void;
  /** Fired after the open doc's bytes change on disk (edit / undo / redo), so
   *  the host can emit resource-updated. */
  onSaved?: () => void;
  /** Bumped by DocsEditorPanel when ⌘F fires — forwarded to the viewer. */
  findNonce?: number;
}

export default function PdfDocPanel({
  ctx,
  path,
  basePath,
  onDirtyChange,
  onFolderChanged,
  onSaved,
  findNonce,
}: Props) {
  const resourceId = (ctx as unknown as { resourceId?: string }).resourceId ?? "";

  // ── Undo/redo (session-only snapshot history) ────────────────────────────
  // Each entry is a full-file snapshot + the rotation accumulator at that point
  // (rotate SETS an absolute /Rotate, so the accumulator travels with the
  // snapshot). Index 0 = the file as opened. In-place edits append; undo/redo
  // move the index and write the snapshot back to disk (write-through).
  const historyRef = useRef<{ label: string; b64: string; rotation: number }[]>([]);
  const historyIdxRef = useRef(-1);
  const rotationRef = useRef(0);
  const savedIdxRef = useRef(0);
  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [rotation, setRotation] = useState(0);
  const [viewerRev, setViewerRev] = useState(0);

  const syncUndoState = useCallback(() => {
    setCanUndo(historyIdxRef.current > 0);
    setCanRedo(historyIdxRef.current < historyRef.current.length - 1);
    const isDirty = historyIdxRef.current !== savedIdxRef.current;
    setDirty(isDirty);
    onDirtyChange?.(isDirty);
  }, [onDirtyChange]);

  const announce = useCallback(() => {
    const m = resolveMethods(ctx);
    void m["@rightplace/docs.resourceContentChanged"]({ resourceId }).catch(() => {});
    onSaved?.();
  }, [ctx, resourceId, onSaved]);

  // Read the open PDF's current bytes as base64 (snapshot source / undo write).
  // Silent: the mount-time baseline seed races file deletion — if the PDF is
  // deleted right after opening, this probe rejects and would pop a spurious
  // "Read File Base64 failed" toast the local catch can't stop. See pdfMethods.
  const readOpenB64 = useCallback(async (): Promise<string | null> => {
    const m = resolveMethods(ctx, { silent: true });
    try {
      return (await m["@rightplace/docs.readFileBase64"]({ path, basePath })) as string;
    } catch {
      return null;
    }
  }, [ctx, path, basePath]);

  // Append a snapshot of the (already-mutated) open file, labelled `label`.
  // Drops any redo tail and caps depth. No-op if the baseline isn't seeded yet.
  const appendSnapshot = useCallback(
    async (label: string) => {
      const b64 = await readOpenB64();
      if (b64 == null) return;
      const arr = historyRef.current.slice(0, historyIdxRef.current + 1);
      arr.push({ label, b64, rotation: rotationRef.current });
      while (arr.length > MAX_HISTORY) arr.shift();
      historyRef.current = arr;
      historyIdxRef.current = arr.length - 1;
      syncUndoState();
    },
    [readOpenB64, syncUndoState],
  );

  // Write a snapshot's bytes back to the open file + restore its rotation
  // accumulator, then bump the viewer so it re-fetches.
  const restoreSnapshot = useCallback(
    async (entry: { b64: string; rotation: number }) => {
      const m = resolveMethods(ctx);
      try {
        await m["@rightplace/docs.writeBinary"]({
          path,
          basePath,
          data: Array.from(b64ToBytes(entry.b64)),
        });
      } catch (e) {
        console.error("[docs/pdf] undo/redo restore failed:", e);
        return;
      }
      rotationRef.current = entry.rotation;
      setRotation(entry.rotation);
      setViewerRev((r) => r + 1);
      announce();
    },
    [ctx, path, basePath, announce],
  );

  const undo = useCallback(async () => {
    if (historyIdxRef.current <= 0) return;
    historyIdxRef.current -= 1;
    await restoreSnapshot(historyRef.current[historyIdxRef.current]);
    syncUndoState();
  }, [restoreSnapshot, syncUndoState]);

  const redo = useCallback(async () => {
    if (historyIdxRef.current >= historyRef.current.length - 1) return;
    historyIdxRef.current += 1;
    await restoreSnapshot(historyRef.current[historyIdxRef.current]);
    syncUndoState();
  }, [restoreSnapshot, syncUndoState]);

  // Save = checkpoint the current state as "saved" (write-through: the file
  // already holds these bytes, so this just moves the marker + clears dirty).
  const save = useCallback(() => {
    savedIdxRef.current = historyIdxRef.current;
    syncUndoState();
  }, [syncUndoState]);

  // Discard = revert to the saved snapshot and drop the edits made since.
  const discard = useCallback(async () => {
    const savedIdx = savedIdxRef.current;
    if (historyIdxRef.current === savedIdx) return;
    await restoreSnapshot(historyRef.current[savedIdx]);
    historyRef.current = historyRef.current.slice(0, savedIdx + 1);
    historyIdxRef.current = savedIdx;
    syncUndoState();
  }, [restoreSnapshot, syncUndoState]);

  // Seed the baseline (index 0 = file as opened) on mount so the first edit is
  // undoable. Keyed by path in the parent, so this runs once per open PDF.
  useEffect(() => {
    historyRef.current = [];
    historyIdxRef.current = -1;
    rotationRef.current = 0;
    savedIdxRef.current = 0;
    setRotation(0);
    setCanUndo(false);
    setCanRedo(false);
    setDirty(false);
    if (!path.toLowerCase().endsWith(".pdf")) return;
    let cancelled = false;
    void (async () => {
      const b64 = await readOpenB64();
      if (cancelled || b64 == null) return;
      historyRef.current = [{ label: "Opened", b64, rotation: 0 }];
      historyIdxRef.current = 0;
      syncUndoState();
    })();
    return () => {
      cancelled = true;
    };
  }, [path, readOpenB64, syncUndoState]);

  // The pages widget mutated the open doc in place (delete/reorder) → snapshot.
  useBridgedAtomEffect<PdfEdited | null>(PDF_EDITED_KEY, (msg) => {
    if (msg) void appendSnapshot(msg.label);
  });

  // The pages widget extracted pages into a NEW file → refresh the docs tree.
  useBridgedAtomEffect<PdfFolderChanged | null>(PDF_FOLDER_CHANGED_KEY, (msg) => {
    if (!msg) return;
    onFolderChanged?.();
    announce();
  });

  // ⌘Z / ⌘⇧Z undo/redo, ⌘S save (ignored while typing in a field).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey)) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
      const key = e.key.toLowerCase();
      if (key === "z") {
        e.preventDefault();
        if (e.shiftKey) void redo();
        else void undo();
      } else if (key === "s") {
        e.preventDefault();
        save();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [undo, redo, save]);

  // Rotate the whole document ±90°. Cumulative accumulator lives here (single
  // file owner) so undo/redo can restore it; rotatePages SETS the absolute
  // /Rotate, so we pass the new absolute target and snapshot it.
  const rotateCurrent = useCallback(
    async (delta: number) => {
      const next = (((rotationRef.current + delta) % 360) + 360) % 360;
      rotationRef.current = next;
      setRotation(next);
      const m = resolveMethods(ctx);
      try {
        await m["@rightplace/docs.rotatePages"]({
          inputPath: path,
          outputPath: path,
          pages: [],
          degrees: next,
          basePath,
        });
      } catch (e) {
        console.error("[docs/pdf] rotate failed:", e);
      }
      setViewerRev((r) => r + 1);
      await appendSnapshot("Rotate");
      announce();
    },
    [ctx, path, basePath, appendSnapshot, announce],
  );

  // Document-level utilities (header "PDF Utilities" dropdown / placement).
  // In-place ops mutate the open doc → they get an undo snapshot + viewer bump.
  // File-creating ops (split / convert / merge) don't touch the open doc; they
  // just add files, so we refresh the docs tree.
  const runUtility = useCallback(
    async (verb: string, params: Record<string, unknown>) => {
      const m = resolveMethods(ctx);
      const bp = basePath;
      const inputPath = (params.inputPath as string | undefined) ?? "";
      const inPlaceLabel: Record<string, string> = {
        addWatermark: "Add watermark",
        addPageNumbers: "Add page numbers",
        cropPages: "Crop",
        addText: "Add text",
        __addImage: "Add image",
      };
      let ok = true;
      try {
        if (verb === "__extractText") {
          const b64 = (await m["@rightplace/docs.readFileBase64"]({ path: inputPath, basePath: bp })) as string;
          const { extractText } = await import("./lib/convert.js");
          const pages = await extractText(b64ToBytes(b64), {});
          const text = pages.map((p) => `--- Page ${p.page} ---\n${p.text}`).join("\n\n");
          await m["@rightplace/docs.writeFile"]({ path: "extracted.txt", basePath: bp, content: text });
        } else if (verb === "__renderPages") {
          const b64 = (await m["@rightplace/docs.readFileBase64"]({ path: inputPath, basePath: bp })) as string;
          const { renderPagesToImages } = await import("./lib/convert.js");
          const imgs = await renderPagesToImages(b64ToBytes(b64), { format: "jpg" });
          for (const img of imgs) {
            const data = Array.from(b64ToBytes(img.dataUrl.split(",")[1] ?? ""));
            await m["@rightplace/docs.writeBinary"]({ path: `page-${img.page}.jpg`, basePath: bp, data });
          }
        } else if (verb === "__addImage") {
          // The image was picked from the OS file system; addImage reads it from
          // disk, so stage it to a temp file next to the PDF, stamp it, then
          // remove the temp file so the folder isn't littered.
          const imageBytes = (params.imageBytes as number[] | undefined) ?? [];
          const name = (params.imageName as string | undefined) ?? "image.png";
          const ext = name.toLowerCase().endsWith(".png") ? ".png" : ".jpg";
          const tmpName = `.__pdfimg-${Date.now()}${ext}`;
          await m["@rightplace/docs.writeBinary"]({ path: tmpName, basePath: bp, data: imageBytes });
          try {
            await m["@rightplace/docs.addImage"]({
              basePath: bp,
              inputPath,
              outputPath: inputPath,
              imagePath: tmpName,
              page: (params.page as number | undefined) ?? 0,
              x: (params.x as number | undefined) ?? 50,
              y: (params.y as number | undefined) ?? 50,
              scale: (params.scale as number | undefined) ?? 1,
            });
          } finally {
            await m["@rightplace/docs.delete"]({ path: tmpName, basePath: bp }).catch(() => {});
          }
        } else {
          await m[`@rightplace/docs.${verb}`]({ basePath: bp, ...params });
        }
      } catch (e) {
        ok = false;
        console.error("[docs/pdf] utility failed:", verb, e);
      }
      if (ok && inPlaceLabel[verb]) {
        await appendSnapshot(inPlaceLabel[verb]);
        // In-place ops mutate the OPEN doc — force the viewer to re-fetch.
        setViewerRev((r) => r + 1);
      }
      onFolderChanged?.();
      announce();
    },
    [ctx, basePath, appendSnapshot, onFolderChanged, announce],
  );

  return (
    <div className="comp-docs-pdf flex h-full w-full min-w-0 bg-background">
      <PdfViewer
        ctx={ctx}
        path={path}
        basePath={basePath}
        reloadToken={viewerRev}
        onRefresh={onFolderChanged}
        onRotate={rotateCurrent}
        onUtility={runUtility}
        onUndo={undo}
        onRedo={redo}
        canUndo={canUndo}
        canRedo={canRedo}
        dirty={dirty}
        onSave={save}
        onDiscard={discard}
        rotation={rotation}
        findNonce={findNonce}
      />
    </div>
  );
}
