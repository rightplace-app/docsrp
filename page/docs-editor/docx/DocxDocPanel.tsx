// shared/docs-editor/docx/DocxDocPanel.tsx
//
// Container for .docx files in the docs applet. Mirrors PdfDocPanel: a
// write-through model over an in-memory byte-snapshot undo ring. Every
// mutation runs through the @rightplace/docs.docx* sidecar methods, which
// preserve everything the edit doesn't touch.
//
// Capabilities:
//   View            — docx-preview, read-only, faithful
//   Find & replace  — in-place text replace (undoable)
//   Convert to Markdown — mammoth -> .md copy; original untouched (overflow menu)

import { useCallback, useEffect, useRef, useState } from "react";
import { FileOutput, FileType, MoreHorizontal, Search, Undo2, ZoomIn, ZoomOut } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
} from "@rightplace/ui";
import type { AppletCtx } from "@rightplace/applet-sdk/v2";
import { resolveDocsMethods } from "./lib/docxMethods.js";
import { base64ToBytes, sniffMagic } from "./lib/docxBytes.js";
import DocxViewer from "./DocxViewer.js";
import DocxConvertReport, { type ConvertReport } from "./DocxConvertReport.js";
import DocFindPopup from "../components/DocFindPopup.js";
import {
  DocToolbar,
  DocToolbarButton,
  DocToolbarSeparator,
  DocToolbarSpacer,
  DocToolbarTitle,
} from "../components/DocToolbar.js";

const MAX_BYTES = 50 * 1024 * 1024;
const UNDO_MAX = 10;

interface ReplaceResult {
  replacements: number;
  skippedCrossRun: number;
  skippedLocked: number;
}

interface Props {
  ctx: AppletCtx;
  path: string;
  basePath: string;
  onDirtyChange?: (dirty: boolean) => void;
  onFolderChanged?: () => void;
  onSaved?: () => void;
  onOpenFile?: (path: string) => void;
  /** Bumped by DocsEditorPanel when ⌘F fires — opens the find popup. */
  findNonce?: number;
}

export default function DocxDocPanel({
  ctx,
  path,
  basePath,
  onDirtyChange,
  onFolderChanged,
  onSaved,
  onOpenFile,
  findNonce,
}: Props) {
  const [b64, setB64] = useState<string | null>(null);
  const [bytes, setBytes] = useState<Uint8Array | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [report, setReport] = useState<ConvertReport | null>(null);
  const [undoDepth, setUndoDepth] = useState(0);
  const undoRef = useRef<string[]>([]);

  // Find & replace popup. Docx replace is a whole-document sidecar op
  // (docxReplaceText) — there's no incremental match navigation, so the
  // popup shows find + replace + match-case + "All" with a result line.
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const [findReplace, setFindReplace] = useState("");
  const [findCase, setFindCase] = useState(false);
  const [findStatus, setFindStatus] = useState<string | null>(null);
  const [findFocusNonce, setFindFocusNonce] = useState(0);
  const openFind = useCallback(() => {
    setFindOpen(true);
    setFindStatus(null);
    setFindFocusNonce((n) => n + 1);
  }, []);
  const lastFindNonce = useRef(findNonce);
  useEffect(() => {
    if (findNonce !== undefined && findNonce !== lastFindNonce.current) {
      lastFindNonce.current = findNonce;
      openFind();
    }
  }, [findNonce, openFind]);

  const fileName = path.split(/[\\/]/).pop() ?? path;

  const reload = useCallback(async () => {
    setError(null);
    const m = resolveDocsMethods(ctx, { silent: true });
    try {
      const raw = (await m["@rightplace/docs.readFileBase64"]({ path, basePath })) as string;
      const buf = base64ToBytes(raw);

      const kind = sniffMagic(buf);
      if (kind === "cfb") {
        setError(
          "This is a legacy .doc or a password-protected document. Save it as .docx in Word or LibreOffice first.",
        );
        return;
      }
      if (kind !== "zip") {
        setError("This file is not a valid Word document (.docx).");
        return;
      }
      if (buf.length > MAX_BYTES) {
        setError("This document is too large to preview (over 50 MB).");
        return;
      }

      setB64(raw);
      setBytes(buf);
    } catch {
      setError("Could not read this file.");
    }
  }, [ctx, path, basePath]);

  useEffect(() => {
    void reload();
  }, [reload]);

  /** Snapshot current bytes, run a loud mutation, reload, notify the host. */
  const mutate = useCallback(
    async (fn: (m: ReturnType<typeof resolveDocsMethods>) => Promise<void>) => {
      if (b64) {
        undoRef.current.push(b64);
        if (undoRef.current.length > UNDO_MAX) undoRef.current.shift();
        setUndoDepth(undoRef.current.length);
      }
      setBusy(true);
      onDirtyChange?.(true);
      try {
        await fn(resolveDocsMethods(ctx));
        await reload();
        onSaved?.();
      } finally {
        setBusy(false);
        onDirtyChange?.(false);
      }
    },
    [b64, ctx, reload, onDirtyChange, onSaved],
  );

  const undo = useCallback(async () => {
    const prev = undoRef.current.pop();
    setUndoDepth(undoRef.current.length);
    if (!prev) return;
    setBusy(true);
    try {
      await resolveDocsMethods(ctx)["@rightplace/docs.writeBase64"]({
        path,
        basePath,
        base64: prev,
      });
      await reload();
      onSaved?.();
    } finally {
      setBusy(false);
    }
  }, [ctx, path, basePath, reload, onSaved]);

  const convert = useCallback(async () => {
    setBusy(true);
    try {
      const r = (await resolveDocsMethods(ctx)["@rightplace/docs.docxToMarkdown"]({
        path,
        basePath,
      })) as ConvertReport;
      onFolderChanged?.();
      setReport(r);
    } finally {
      setBusy(false);
    }
  }, [ctx, path, basePath, onFolderChanged]);

  return (
    <div className="comp-docs-docx-panel relative flex flex-col h-full min-h-0">
      <DocToolbar className="comp-docs-docx-panel__toolbar">
        <DocToolbarTitle
          icon={<FileType className="comp-docs-docx-panel__header-icon h-4 w-4 shrink-0 text-blue-600" />}
          name={fileName}
          fullPath={path}
        />

        <DocToolbarSpacer />

        <DocToolbarButton
          onClick={() => setZoom((z) => Math.max(0.5, Math.round((z - 0.1) * 10) / 10))}
          disabled={busy || !!error}
          title="Zoom out"
        >
          <ZoomOut size={14} />
        </DocToolbarButton>
        <button
          className="comp-docs-docx-panel__zoom-pct min-w-[3rem] h-7 rounded px-1 text-center tabular-nums opacity-70 hover:opacity-100 hover:bg-foreground/[0.06] disabled:pointer-events-none"
          title="Reset zoom"
          disabled={busy || !!error}
          onClick={() => setZoom(1)}
        >
          {Math.round(zoom * 100)}%
        </button>
        <DocToolbarButton
          onClick={() => setZoom((z) => Math.min(3, Math.round((z + 0.1) * 10) / 10))}
          disabled={busy || !!error}
          title="Zoom in"
        >
          <ZoomIn size={14} />
        </DocToolbarButton>

        <DocToolbarSeparator />

        <DocToolbarButton
          onClick={() => (findOpen ? setFindOpen(false) : openFind())}
          disabled={busy || !!error}
          active={findOpen}
          title="Find and replace (⌘F)"
        >
          <Search size={14} />
        </DocToolbarButton>
        <DocToolbarButton
          onClick={() => void undo()}
          disabled={busy || undoDepth === 0}
          title="Undo last change"
        >
          <Undo2 size={14} />
        </DocToolbarButton>

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            {/* Raw <button> (not DocToolbarButton) so Radix Slot can merge its
                ref + props onto a real DOM node; matches DocToolbarButton style. */}
            <button
              type="button"
              disabled={busy || !!error}
              title="More actions"
              className="comp-doc-toolbar__btn comp-docs-docx-panel__more flex items-center justify-center w-7 h-7 rounded shrink-0 opacity-70 hover:opacity-100 hover:bg-foreground/[0.06] data-[state=open]:opacity-100 data-[state=open]:bg-foreground/[0.08] disabled:opacity-70 disabled:pointer-events-none"
            >
              <MoreHorizontal size={14} />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem
              className="comp-docs-docx-panel__convert gap-2"
              disabled={busy || !!error}
              onSelect={() => void convert()}
            >
              <FileOutput size={14} />
              Convert to Markdown
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </DocToolbar>

      {error ? (
        <div className="comp-docs-docx-panel__error flex-1 flex items-center justify-center p-6 text-center opacity-70">
          {error}
        </div>
      ) : bytes ? (
        <DocxViewer
          bytes={bytes}
          zoom={zoom}
          onRenderError={(msg) => setError(`Could not render this document: ${msg}`)}
        />
      ) : (
        <div className="comp-docs-docx-panel__loading flex-1 flex items-center justify-center opacity-70">
          Loading…
        </div>
      )}

      {findOpen && (
        <DocFindPopup
          className="absolute right-2 top-[calc(var(--toolbar-height)+4px)] z-20"
          query={findQuery}
          onQueryChange={(q) => {
            setFindQuery(q);
            setFindStatus(null);
          }}
          replaceValue={findReplace}
          onReplaceValueChange={setFindReplace}
          onReplaceAll={async () => {
            let result: ReplaceResult = {
              replacements: 0,
              skippedCrossRun: 0,
              skippedLocked: 0,
            };
            await mutate(async (m) => {
              result = (await m["@rightplace/docs.docxReplaceText"]({
                path,
                basePath,
                find: findQuery,
                replace: findReplace,
                matchCase: findCase,
              })) as ReplaceResult;
            });
            const parts = [`${result.replacements} replaced`];
            if (result.skippedCrossRun > 0) parts.push(`${result.skippedCrossRun} skipped (mixed formatting)`);
            if (result.skippedLocked > 0) parts.push(`${result.skippedLocked} skipped (tracked changes)`);
            setFindStatus(`${parts.join(", ")}.`);
          }}
          caseSensitive={findCase}
          onCaseSensitiveChange={setFindCase}
          busy={busy}
          status={findStatus}
          focusNonce={findFocusNonce}
          onClose={() => setFindOpen(false)}
          placeholder="Find in document"
        />
      )}

      <DocxConvertReport
        report={report}
        onClose={() => setReport(null)}
        onOpenDoc={(p) => onOpenFile?.(p)}
      />
    </div>
  );
}
