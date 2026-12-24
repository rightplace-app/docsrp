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
import { isReadOnly, useReadOnly } from "../lib/read-only.js";
import { sha256BytesHex } from "../lib/guarded-write.js";
import { CHANGED_BY_OTHER_NOTICE } from "../lib/changed-by-other.js";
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
  /** Bumped by DocsEditorPanel when somebody else may have changed the file. */
  diskRevision?: number;
}

export default function PdfDocPanel({
  ctx,
  path,
  basePath,
  onDirtyChange,
  onFolderChanged,
  onSaved,
  findNonce,
  diskRevision,
}: Props) {
  const resourceId = (ctx as unknown as { resourceId?: string }).resourceId ?? "";
  const readOnly = useReadOnly();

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
  // SHA-256 of the file as this panel last read or wrote it: an undo writes only over those bytes.
  const diskShaRef = useRef<string | null>(null);
  // Somebody else changed the file under unsaved history: the next snapshot starts a new one.
  const outsideRef = useRef(false);
  const busyRef = useRef(false);
  const [notice, setNotice] = useState<string | null>(null);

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

  const readDisk = useCallback(async () => {
    const b64 = await readOpenB64();
    return b64 == null ? null : { b64, sha: await sha256BytesHex(b64ToBytes(b64)) };
  }, [readOpenB64]);

  // Drop the history: the file as it is now is the new "as opened".
  const startOver = useCallback((disk: { b64: string; sha: string }) => {
    diskShaRef.current = disk.sha;
    outsideRef.current = false;
    historyRef.current = [{ label: "Opened", b64: disk.b64, rotation: 0 }];
    historyIdxRef.current = 0;
    savedIdxRef.current = 0;
    rotationRef.current = 0;
    setRotation(0);
    syncUndoState();
  }, [syncUndoState]);

  // Before an edit of our own: an earlier snapshot must not take back what somebody else saved.
  const noticeOutsideChange = useCallback(async () => {
    const disk = await readDisk();
    if (!disk || !diskShaRef.current || disk.sha === diskShaRef.current) return;
    startOver(disk);
    setViewerRev((r) => r + 1);
  }, [readDisk, startOver]);

  const seenRevision = useRef(diskRevision);
  useEffect(() => {
    if (seenRevision.current === diskRevision) return;
    seenRevision.current = diskRevision;
    void (async () => {
      const disk = await readDisk();
      if (!disk || busyRef.current || !diskShaRef.current || disk.sha === diskShaRef.current) return;
      if (historyIdxRef.current !== savedIdxRef.current) {
        outsideRef.current = true;
        return;
      }
      startOver(disk);
      setViewerRev((r) => r + 1);
    })();
  }, [diskRevision, readDisk, startOver]);

  // Append a snapshot of the (already-mutated) open file, labelled `label`.
  // Drops any redo tail and caps depth. No-op if the baseline isn't seeded yet.
  const appendSnapshot = useCallback(
    async (label: string) => {
      const disk = await readDisk();
      if (!disk) return;
      if (outsideRef.current) {
        startOver(disk);
        return;
      }
      diskShaRef.current = disk.sha;
      const b64 = disk.b64;
      const arr = historyRef.current.slice(0, historyIdxRef.current + 1);
      arr.push({ label, b64, rotation: rotationRef.current });
      while (arr.length > MAX_HISTORY) arr.shift();
      historyRef.current = arr;
      historyIdxRef.current = arr.length - 1;
      syncUndoState();
    },
    [readDisk, startOver, syncUndoState],
  );

  // Write a snapshot's bytes back to the open file + restore its rotation
  // accumulator, then bump the viewer so it re-fetches. False: nothing was written.
  const restoreSnapshot = useCallback(
    async (entry: { b64: string; rotation: number }) => {
      const m = resolveMethods(ctx);
      const expected = diskShaRef.current;
      const data = b64ToBytes(entry.b64);
      const written = await sha256BytesHex(data);
      try {
        await m["@rightplace/docs.writeBinary"]({
          path,
          basePath,
          data: Array.from(data),
          ...(expected ? { expectedSha256: expected } : {}),
        });
      } catch (e) {
        const disk = await readDisk();
        if (!disk || disk.sha !== written) {
          if (disk && expected && disk.sha !== expected) {
            startOver(disk);
            setViewerRev((r) => r + 1);
            setNotice(CHANGED_BY_OTHER_NOTICE);
          } else {
            console.error("[docs/pdf] undo/redo restore failed:", e);
          }
          return false;
        }
      }
      diskShaRef.current = written;
      rotationRef.current = entry.rotation;
      setRotation(entry.rotation);
      setViewerRev((r) => r + 1);
      announce();
      return true;
    },
    [ctx, path, basePath, announce, readDisk, startOver],
  );

  // One restore at a time: a second one would expect the bytes the first is replacing.
  const restoreAt = useCallback(async (index: number) => {
    if (busyRef.current) return false;
    busyRef.current = true;
    try {
      return await restoreSnapshot(historyRef.current[index]);
    } finally {
      busyRef.current = false;
    }
  }, [restoreSnapshot]);

  const undo = useCallback(async () => {
    const index = historyIdxRef.current - 1;
    if (index < 0 || !(await restoreAt(index))) return;
    historyIdxRef.current = index;
    syncUndoState();
  }, [restoreAt, syncUndoState]);

  const redo = useCallback(async () => {
    const index = historyIdxRef.current + 1;
    if (index >= historyRef.current.length || !(await restoreAt(index))) return;
    historyIdxRef.current = index;
    syncUndoState();
  }, [restoreAt, syncUndoState]);

  // Save = checkpoint the current state as "saved" (write-through: the file
  // already holds these bytes, so this just moves the marker + clears dirty).
  const save = useCallback(() => {
    savedIdxRef.current = historyIdxRef.current;
    syncUndoState();
  }, [syncUndoState]);

  // A lowered role ends the editing: what was changed is in the file, and nothing can take it back.
  useEffect(() => {
    if (readOnly && historyIdxRef.current !== savedIdxRef.current) save();
  }, [readOnly, save]);

  // Discard = revert to the saved snapshot and drop the edits made since.
  const discard = useCallback(async () => {
    const savedIdx = savedIdxRef.current;
    if (historyIdxRef.current === savedIdx || !(await restoreAt(savedIdx))) return;
    historyRef.current = historyRef.current.slice(0, savedIdx + 1);
    historyIdxRef.current = savedIdx;
    syncUndoState();
  }, [restoreAt, syncUndoState]);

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
    setNotice(null);
    diskShaRef.current = null;
    outsideRef.current = false;
    if (!path.toLowerCase().endsWith(".pdf")) return;
    let cancelled = false;
    void (async () => {
      const disk = await readDisk();
      if (cancelled || !disk) return;
      startOver(disk);
    })();
    return () => {
      cancelled = true;
    };
  }, [path, readDisk, startOver]);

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
      if (!(e.metaKey || e.ctrlKey) || isReadOnly()) return;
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
      await noticeOutsideChange();
      busyRef.current = true;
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
      busyRef.current = false;
      announce();
    },
    [ctx, path, basePath, appendSnapshot, announce, noticeOutsideChange],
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
      if (inPlaceLabel[verb]) await noticeOutsideChange();
      busyRef.current = true;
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
      busyRef.current = false;
      onFolderChanged?.();
      announce();
    },
    [ctx, basePath, appendSnapshot, onFolderChanged, announce, noticeOutsideChange],
  );

  return (
    <div className="comp-docs-pdf relative flex h-full w-full min-w-0 bg-background">
      {notice && (
        <div role="status" className="comp-docs-pdf__notice absolute inset-x-0 bottom-0 z-20 flex items-center gap-2 border-t border-header-border bg-background px-2 py-1">
          <span className="flex-1">{notice}</span>
          <button type="button" aria-label="Dismiss message" onClick={() => setNotice(null)}>×</button>
        </div>
      )}
      <PdfViewer
        ctx={ctx}
        path={path}
        basePath={basePath}
        reloadToken={viewerRev}
        onRefresh={onFolderChanged}
        onRotate={readOnly ? undefined : rotateCurrent}
        onUtility={readOnly ? undefined : runUtility}
        onUndo={readOnly ? undefined : undo}
        onRedo={redo}
        canUndo={canUndo}
        canRedo={canRedo}
        dirty={dirty && !readOnly}
        onSave={save}
        onDiscard={discard}
        rotation={rotation}
        findNonce={findNonce}
      />
    </div>
  );
}
