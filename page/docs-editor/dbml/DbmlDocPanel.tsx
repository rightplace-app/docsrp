// DbmlDocPanel — mounted by DocsEditorPanel when a `.dbml` file is open. A
// header toolbar sits on top; below it a side-by-side split: an editable DBML
// source pane (Monaco) on the left (toggleable) and a live-rendered React Flow
// ER diagram on the right. Source edits re-parse (debounced) to update the
// diagram live, but saving to disk is MANUAL — the Save button in the header
// (or Cmd/Ctrl+S) writes the file; a pending in-flight flush on unmount guards
// against losing edits when the tab closes. Per-file view state — split ratio,
// editor visibility, node positions, diagram viewport — persists via
// ctx.sdk.viewState, keyed by path (like PDF/CSV/HTML).

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AppletCtx } from "@rightplace/applet-sdk/v2";
import { FindableCodeEditor } from "../find/FindableCodeEditor.js";
import type { ReactFlowInstance, Viewport } from "@xyflow/react";
import {
  Database,
  Maximize2,
  PanelLeftClose,
  PanelLeftOpen,
  Save,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { isDocsFileUnavailable } from "../lib/docs-file-unavailable.js";
import type { OpenPanelFlush } from "../lib/open-panel-flush.js";
import { isReadOnly, useReadOnly } from "../lib/read-only.js";
import DbmlDiagram from "./DbmlDiagram.js";
import { parseDbml, type DbmlSchema } from "./parseDbml.js";
import {
  DocToolbar,
  DocToolbarButton,
  DocToolbarSeparator,
  DocToolbarSpacer,
  DocToolbarTitle,
} from "../components/DocToolbar.js";

const PARSE_MS = 350;
const VIEW_SAVE_MS = 400;
const MIN_PCT = 20;
const MAX_PCT = 80;
const EMPTY_SCHEMA: DbmlSchema = { tables: [], relations: [] };
// App-global preference (not per-file): source-editor visibility. Persisted via
// ctx.sdk.appletState with no resource/pane/tab scope → one value for the whole
// docs applet. Zoom/pan live in the per-file view state (keyed by path) instead.
const EDITOR_VISIBLE_KEY = "dbml:editor-visible";

interface DbmlView {
  split?: number;
  positions?: Record<string, { x: number; y: number }>;
  viewport?: Viewport | null;
}

interface Props {
  ctx: AppletCtx;
  filePath: string;
  folderPath: string;
  readFile: (path: string, basePath: string, options?: { errorPresentation: "caller" }) => Promise<string>;
  /** The file was moved or deleted: DocsEditorPanel closes it. */
  onUnavailable?: (filePath: string) => void;
  /** Desktop: lets leaving the document save this panel's text now, or drop it (design 6.7). */
  registerFlush?: (handle: OpenPanelFlush | null) => void;
  writeFile: (path: string, basePath: string, content: string) => Promise<void>;
  onDirtyChange?: (dirty: boolean) => void;
  onSaved?: () => void;
}

function baseName(p: string): string {
  const parts = p.split(/[\\/]/);
  return parts[parts.length - 1] || p;
}

export default function DbmlDocPanel({
  ctx,
  filePath,
  folderPath,
  readFile,
  onUnavailable,
  writeFile,
  onDirtyChange,
  onSaved,
  registerFlush,
}: Props) {
  const readOnly = useReadOnly();
  const [source, setSource] = useState("");
  const [schema, setSchema] = useState<DbmlSchema>(EMPTY_SCHEMA);
  const [parseError, setParseError] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [ready, setReady] = useState(false);
  const [unreadable, setUnreadable] = useState(false);
  const [splitPct, setSplitPct] = useState(42);
  const [showEditor, setShowEditor] = useState(true);
  const [zoomPct, setZoomPct] = useState(100);

  const savedRef = useRef("");
  const sourceRef = useRef("");
  sourceRef.current = source;
  const dirtyRef = useRef(false);
  dirtyRef.current = dirty;
  const viewRef = useRef<DbmlView>({});
  const parseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const viewSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const rfRef = useRef<ReactFlowInstance | null>(null);

  const viewKey = `dbml:view:${filePath}`;
  // DocsEditorPanel keeps this panel mounted when the open file is renamed outside the editor
  // (design portable-names-and-outside-renames.md 6.1): saves and the unmount flush go to the
  // current path, and the file is not read again.
  const filePathRef = useRef(filePath);
  filePathRef.current = filePath;
  const viewKeyRef = useRef(viewKey);
  viewKeyRef.current = viewKey;
  const fileName = useMemo(() => baseName(filePath), [filePath]);

  // Parse (keep the last good schema on error so the diagram doesn't vanish
  // mid-edit; surface the message in a strip instead).
  const runParse = useCallback((text: string) => {
    const res = parseDbml(text);
    if (res.ok) {
      setSchema(res.schema);
      setParseError(null);
    } else {
      setParseError(res.error);
    }
  }, []);

  // Load file + persisted view state before first paint.
  useEffect(() => {
    let cancelled = false;
    setReady(false);
    setUnreadable(false);
    const path = filePathRef.current;
    void (async () => {
      let text = "";
      try {
        text = await readFile(path, folderPath, { errorPresentation: "caller" });
      } catch (error: unknown) {
        if (cancelled) return;
        // Never show an empty document: saving it would write to the old path.
        setUnreadable(true);
        if (isDocsFileUnavailable(error)) onUnavailable?.(path);
        return;
      }
      if (cancelled) return;
      const vs = ctx.sdk?.viewState;
      if (vs) {
        try {
          const saved = await vs.get<DbmlView>(viewKeyRef.current);
          if (!cancelled && saved) {
            viewRef.current = saved;
            if (typeof saved.split === "number") {
              setSplitPct(Math.min(MAX_PCT, Math.max(MIN_PCT, saved.split)));
            }
          }
        } catch {
          /* ignore */
        }
      }
      if (cancelled) return;
      savedRef.current = text;
      setSource(text);
      runParse(text);
      setDirty(false);
      onDirtyChange?.(false);
      setReady(true);
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [folderPath, readFile]);

  // Load the app-global editor-visibility preference once (independent of the
  // open file). Persisted via appletState with no resource scope → shared across
  // every file and resource.
  useEffect(() => {
    const as = ctx.sdk?.appletState;
    if (!as) return;
    let cancelled = false;
    void as
      .get({ scopeKey: EDITOR_VISIBLE_KEY })
      .then((raw) => {
        if (cancelled || raw == null) return;
        try {
          const v = JSON.parse(raw);
          if (typeof v === "boolean") setShowEditor(v);
        } catch {
          /* ignore */
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [ctx]);

  // Manual save — write the current buffer to disk.
  const save = useCallback(() => {
    if (!dirtyRef.current || saving || isReadOnly()) return;
    setSaving(true);
    const pending = sourceRef.current;
    void writeFile(filePathRef.current, folderPath, pending)
      .then(() => {
        savedRef.current = pending;
        // Only clear dirty if nothing changed while the write was in flight.
        if (sourceRef.current === pending) {
          setDirty(false);
          onDirtyChange?.(false);
        }
        onSaved?.();
      })
      .catch((e) => console.error("[docs/dbml] save failed:", e))
      .finally(() => setSaving(false));
  }, [folderPath, writeFile, onDirtyChange, onSaved, saving]);

  const handleSourceChange = useCallback(
    (value: string | undefined) => {
      if (value === undefined) return;
      setSource(value);
      const isDirty = value !== savedRef.current;
      setDirty(isDirty);
      onDirtyChange?.(isDirty);
      if (parseTimerRef.current) clearTimeout(parseTimerRef.current);
      parseTimerRef.current = setTimeout(() => runParse(value), PARSE_MS);
    },
    [onDirtyChange, runParse],
  );

  // Cmd/Ctrl+S saves (only while this panel is mounted).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "s") {
        e.preventDefault();
        save();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [save]);

  // Leaving the document saves the pending text first and waits for it (design 6.7).
  const discardedRef = useRef(false);
  const onDirtyChangeRef = useRef(onDirtyChange);
  onDirtyChangeRef.current = onDirtyChange;
  const onSavedRef = useRef(onSaved);
  onSavedRef.current = onSaved;
  useEffect(() => {
    if (!registerFlush) return;
    registerFlush({
      async flushNow() {
        const pending = sourceRef.current;
        if (pending === savedRef.current) return true;
        try {
          await writeFile(filePathRef.current, folderPath, pending);
        } catch {
          return false;
        }
        savedRef.current = pending;
        if (sourceRef.current === pending) {
          setDirty(false);
          onDirtyChangeRef.current?.(false);
        }
        onSavedRef.current?.();
        return true;
      },
      discard() {
        discardedRef.current = true;
      },
    });
    return () => registerFlush(null);
  }, [registerFlush, folderPath, writeFile]);

  // Last resort on unmount (tab or window closed without leaving the document first); the save is
  // guarded, so it never recreates a renamed or removed file. Not after Discard.
  useEffect(() => {
    return () => {
      if (parseTimerRef.current) clearTimeout(parseTimerRef.current);
      if (viewSaveTimerRef.current) clearTimeout(viewSaveTimerRef.current);
      if (!discardedRef.current && sourceRef.current !== savedRef.current) {
        void writeFile(filePathRef.current, folderPath, sourceRef.current).catch(() => {});
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // View-state persistence (split / editor visibility / positions / viewport).
  const scheduleViewSave = useCallback(() => {
    const vs = ctx.sdk?.viewState;
    if (!vs) return;
    if (viewSaveTimerRef.current) clearTimeout(viewSaveTimerRef.current);
    viewSaveTimerRef.current = setTimeout(() => {
      void vs.set(viewKey, viewRef.current).catch(() => {});
    }, VIEW_SAVE_MS);
  }, [ctx, viewKey]);

  const handlePositionsChange = useCallback(
    (positions: Record<string, { x: number; y: number }>) => {
      viewRef.current = { ...viewRef.current, positions };
      scheduleViewSave();
    },
    [scheduleViewSave],
  );

  const handleViewportChange = useCallback(
    (vp: Viewport) => {
      viewRef.current = { ...viewRef.current, viewport: vp };
      scheduleViewSave();
    },
    [scheduleViewSave],
  );

  const toggleEditor = useCallback(() => {
    setShowEditor((prev) => {
      const next = !prev;
      const as = ctx.sdk?.appletState;
      if (as) {
        void as
          .set({ scopeKey: EDITOR_VISIBLE_KEY, valueJson: JSON.stringify(next) })
          .catch(() => {});
      }
      return next;
    });
  }, [ctx]);

  const onInitDiagram = useCallback((inst: ReactFlowInstance) => {
    rfRef.current = inst;
    setZoomPct(Math.round(inst.getZoom() * 100));
  }, []);
  const onZoomChange = useCallback((z: number) => setZoomPct(Math.round(z * 100)), []);
  const zoomIn = useCallback(() => rfRef.current?.zoomIn({ duration: 150 }), []);
  const zoomOut = useCallback(() => rfRef.current?.zoomOut({ duration: 150 }), []);
  const fitView = useCallback(
    () => rfRef.current?.fitView({ padding: 0.2, maxZoom: 1, duration: 200 }),
    [],
  );

  // Divider drag → resize the split; persist the ratio.
  const draggingRef = useRef(false);
  const onDividerDown = useCallback((e: React.PointerEvent) => {
    e.preventDefault();
    draggingRef.current = true;
    (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
  }, []);
  const onDividerMove = useCallback((e: React.PointerEvent) => {
    if (!draggingRef.current) return;
    const el = containerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const pct = ((e.clientX - rect.left) / rect.width) * 100;
    const clamped = Math.min(MAX_PCT, Math.max(MIN_PCT, pct));
    setSplitPct(clamped);
    viewRef.current = { ...viewRef.current, split: clamped };
  }, []);
  const onDividerUp = useCallback(
    (e: React.PointerEvent) => {
      if (!draggingRef.current) return;
      draggingRef.current = false;
      (e.target as HTMLElement).releasePointerCapture?.(e.pointerId);
      scheduleViewSave();
    },
    [scheduleViewSave],
  );

  const diagram = useMemo(
    () => (
      <DbmlDiagram
        schema={schema}
        initialPositions={viewRef.current.positions}
        initialViewport={viewRef.current.viewport ?? null}
        onPositionsChange={handlePositionsChange}
        onViewportChange={handleViewportChange}
        onInit={onInitDiagram}
        onZoomChange={onZoomChange}
      />
    ),
    [schema, handlePositionsChange, handleViewportChange, onInitDiagram, onZoomChange],
  );

  if (unreadable) {
    return <p role="alert" className="comp-dbml-doc__error p-3">Could not read this file.</p>;
  }

  if (!ready) {
    return <div className="comp-docs-dbml h-full w-full bg-background" />;
  }

  const tableCount = schema.tables.length;

  return (
    <div className="comp-docs-dbml flex h-full w-full min-w-0 flex-col bg-background">
      {/* Header toolbar */}
      <DocToolbar className="comp-docs-dbml__header">
        <DocToolbarTitle
          icon={<Database className="comp-docs-dbml__header-icon h-4 w-4 shrink-0 text-violet-500" />}
          name={fileName}
          fullPath={filePath}
        />
        <span className="comp-docs-dbml__count shrink-0 opacity-70">
          {tableCount} {tableCount === 1 ? "table" : "tables"}
        </span>

        <DocToolbarSpacer />

        {/* Toggle source editor */}
        <DocToolbarButton
          onClick={toggleEditor}
          title={`${showEditor ? "Hide" : "Show"} source${readOnly ? "" : " editor"}`}
        >
          {showEditor ? <PanelLeftClose size={14} /> : <PanelLeftOpen size={14} />}
        </DocToolbarButton>

        <DocToolbarSeparator />

        {/* Zoom controls */}
        <DocToolbarButton onClick={zoomOut} title="Zoom out">
          <ZoomOut size={14} />
        </DocToolbarButton>
        <button
          type="button"
          className="comp-docs-dbml__zoom-pct min-w-[3rem] h-7 rounded px-1 text-center tabular-nums opacity-70 hover:opacity-100 hover:bg-foreground/[0.06]"
          onClick={fitView}
          title="Fit diagram to view"
        >
          {zoomPct}%
        </button>
        <DocToolbarButton onClick={zoomIn} title="Zoom in">
          <ZoomIn size={14} />
        </DocToolbarButton>
        <DocToolbarButton onClick={fitView} title="Fit diagram to view">
          <Maximize2 size={14} />
        </DocToolbarButton>

        {/* Save */}
        {!readOnly && (
          <>
            <DocToolbarSeparator />
            <button
              type="button"
              className="comp-docs-dbml__btn--save flex h-7 shrink-0 items-center gap-1.5 rounded px-2 opacity-70 hover:opacity-100 hover:bg-foreground/[0.06] disabled:pointer-events-none data-[dirty=true]:opacity-100 data-[dirty=true]:bg-primary data-[dirty=true]:text-primary-foreground data-[dirty=true]:hover:bg-primary/90"
              onClick={save}
              disabled={!dirty || saving}
              data-dirty={dirty}
              title={dirty ? "Save (Cmd/Ctrl+S)" : "Saved"}
            >
              <Save size={14} />
              <span>{saving ? "Saving…" : dirty ? "Save" : "Saved"}</span>
            </button>
          </>
        )}
      </DocToolbar>

      {/* Body: source (optional) + diagram */}
      <div ref={containerRef} className="comp-docs-dbml__body relative flex min-h-0 w-full min-w-0 flex-1">
        {showEditor && (
          <>
            <div
              className="comp-docs-dbml__source flex min-w-0 flex-col overflow-hidden border-r border-border/50"
              style={{ width: `${splitPct}%` }}
            >
              {parseError && (
                <div
                  className="comp-docs-dbml__error shrink-0 truncate border-b border-destructive/20 bg-destructive/10 px-3 py-1 text-destructive"
                  title={parseError}
                >
                  {parseError}
                </div>
              )}
              <div className="comp-docs-dbml__editor min-h-0 flex-1">
                <FindableCodeEditor
                  value={source}
                  language="plaintext"
                  readOnly={readOnly}
                  wordWrap="on"
                  lineNumbers="on"
                  minimap={false}
                  fontSize={12.5}
                  tabSize={2}
                  onChange={handleSourceChange}
                />
              </div>
            </div>
            {/* Divider */}
            <div
              className="comp-docs-dbml__divider w-1.5 shrink-0 cursor-col-resize bg-border/40 hover:bg-primary/40"
              onPointerDown={onDividerDown}
              onPointerMove={onDividerMove}
              onPointerUp={onDividerUp}
            />
          </>
        )}
        {/* Diagram pane */}
        <div className="comp-docs-dbml__diagram relative min-w-0 flex-1">{diagram}</div>
      </div>
    </div>
  );
}
