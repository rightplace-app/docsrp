import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Maximize2, Minimize2, X } from "lucide-react";
import { Button, ResizeHandle, useResize } from "@rightplace/ui";
import { createCtxStorage, type AppletCtx } from "@rightplace/applet-sdk/v2";
import type { DocsDataSource, NoteGraph } from "../adapter/types.js";
import { cameraKey, type GraphMode } from "./graph-camera.js";
import type { GraphActions } from "./related.js";
import { NoteGraphCanvas } from "./NoteGraphCanvas.js";
import "./graph.css";

interface Props extends GraphActions {
  ctx: AppletCtx;
  adapter: DocsDataSource;
  projectId?: string;
  folderPath: string;
  currentNote: string | null;
  hoveredNoteLink: string | null;
  revision: number;
  width: number;
  onWidthChange: (width: number) => void;
  mode: GraphMode;
  onModeChange: (mode: GraphMode) => void;
  onOpenNote: (id: string) => void;
  onClose: () => void;
}

export default function DocsGraphView({
  ctx, adapter, projectId, folderPath, currentNote, hoveredNoteLink, revision, width, onWidthChange, mode, onModeChange, onOpenNote, onClose, preview, onLink,
}: Props) {
  const [expanded, setExpanded] = useState(false);
  const [data, setData] = useState<NoteGraph | null>(null);
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const [inspection, setInspection] = useState("");
  const panel = useRef<HTMLElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const resource = ctx.resourceId ?? folderPath;
  const storage = useMemo(() => createCtxStorage(ctx, { resourceId: ctx.resourceId, projectId }), [ctx, projectId]);
  const scope = cameraKey(resource, mode, currentNote);
  const focus = mode === "target" ? currentNote : null;
  const resize = useResize({ defaultSize: 400, size: width, min: 200, max: 1600, edge: "left", onResizeEnd: onWidthChange });

  useEffect(() => {
    let current = true;
    setFailed(false);
    if (projectId) {
      adapter.getLinkGraph({ projectId, folderPath }).then(result => {
        if (current) setData(previous => previous && JSON.stringify(previous) === JSON.stringify(result) ? previous : result);
      }).catch(() => { if (current) setFailed(true); });
    }
    return () => { current = false; };
  }, [adapter, projectId, folderPath, revision, retry]);
  useEffect(() => { setInspection(""); }, [scope, data]);
  useEffect(() => {
    panel.current?.focus({ preventScroll: true });
  }, []);

  const exit = useCallback(() => {
    if (expanded) {
      setExpanded(false);
      toggle.current?.focus();
    } else {
      panel.current?.closest(".comp-docs-editor")?.querySelector<HTMLButtonElement>(".comp-docs-graph-toggle")?.focus();
      onClose();
    }
  }, [expanded, onClose]);
  const exists = data?.nodes.some(node => node.id === focus);
  const empty = !projectId || failed ? "Could not load the document graph." :
    !data ? "Loading document links…" : data.nodes.length === 0 ? "No Markdown notes in this Docs applet." :
    mode === "target" && !exists ? "Open a Markdown note to see its connections." : null;

  return (
    <aside ref={panel} tabIndex={-1} aria-label="Document graph"
      onKeyDown={event => { if (event.key === "Escape") { event.stopPropagation(); exit(); } }}
      className={`comp-docs-graph-column ${expanded ? "comp-docs-graph-column--expanded" : ""}`}
      style={expanded ? undefined : { width: resize.size }}>
      {!expanded && <ResizeHandle edge="left" {...resize.handleProps} />}
      <div className="comp-docs-graph__bar flex shrink-0 items-center gap-1 border-b border-border px-1" style={{ height: "var(--toolbar-height)" }}>
        {(["global", "target"] as const).map(item => (
          <Button key={item} size="sm" variant={mode === item ? "secondary" : "ghost"}
            className="comp-docs-graph__mode" aria-pressed={mode === item} onClick={() => onModeChange(item)}>
            {item === "global" ? "Global" : "Target"}
          </Button>
        ))}
        <span className="comp-docs-graph__spacer flex-1" />
        <Button ref={toggle} size="icon" variant="ghost" className="comp-docs-graph__expand"
          title={expanded ? "Restore graph panel" : "Expand graph"} aria-label={expanded ? "Restore graph panel" : "Expand graph"}
          aria-pressed={expanded} onClick={() => setExpanded(value => !value)}>
          {expanded ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
        </Button>
        <Button size="icon" variant="ghost" className="comp-docs-graph__close" title="Close graph" aria-label="Close graph"
          onClick={onClose}><X size={14} /></Button>
      </div>
      {empty ? <div role="status" className="comp-docs-graph__empty m-auto p-3 text-center">
        {empty} {failed && <Button size="sm" variant="ghost" onClick={() => setRetry(value => value + 1)}>Retry</Button>}
      </div> : scope && data && <>
        <NoteGraphCanvas preview={preview} onLink={onLink} data={data} focus={focus} selected={currentNote} hoveredNoteLink={hoveredNoteLink}
          scope={scope} storage={storage} onInspect={setInspection} onSelect={onOpenNote} />
        <div className="comp-docs-graph__detail shrink-0 truncate border-t border-border px-2 py-1" title={inspection || focus || undefined}>
          {inspection || focus || `${data.nodes.length} notes · ${data.links.length} connections`}
        </div>
      </>}
    </aside>
  );
}
