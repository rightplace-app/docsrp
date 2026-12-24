import ReactMarkdown from "react-markdown";
import { Button } from "@rightplace/ui";
import { splitFrontmatter } from "../lib/frontmatter.js";
import { type GraphActions, type Direction } from "./related.js";
import { useEffect, useRef, useState } from "react";
import ForceGraph from "force-graph";
import type { AppletStateStorage } from "@rightplace/applet-sdk/v2";
import type { NoteGraph } from "../adapter/types.js";
import { readCamera, writeCamera, type Camera } from "./graph-camera.js";

interface Node { id: string; name: string; x?: number; y?: number; degree: number; fx?: number; fy?: number }
type Edge = NoteGraph["links"][number] & { source: string | Node; target: string | Node };

export function describeEdge(edge: NoteGraph["links"][number]) {
  const label = edge.references && edge.embeds ? "links to and embeds" : edge.embeds ? "embeds" : "links to";
  return `${edge.from} ${label} ${edge.to}`;
}

interface Props extends GraphActions {
  data: NoteGraph;
  focus: string | null;
  selected: string | null;
  hoveredNoteLink: string | null;
  storage: AppletStateStorage;
  scope: string;
  onSelect: (id: string) => void;
  onInspect: (description: string) => void;
}

export function NoteGraphCanvas({ data, focus, selected, hoveredNoteLink, storage, scope, onSelect, onInspect, onLink, preview }: Props) {
  type Point = { x: number; y: number };
  const [menu, setMenu] = useState<(Point & { ids: string[] }) | null>(null);
  const [bubble, setBubble] = useState<(Point & { title: string; body: string; degree: number }) | null>(null);
  const [selection, setSelection] = useState(new Set<string>());
  const [box, setBox] = useState<React.CSSProperties | null>(null);
  const [selecting, setSelecting] = useState(false);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const picked = useRef(selection);
  const hostRef = useRef<HTMLDivElement>(null);
  const callbacks = useRef({ onSelect, onInspect, preview });
  callbacks.current = { onSelect, onInspect, preview };

  const view = useRef({ selected, hoveredNoteLink });
  const updateView = useRef<((selectionChanged: boolean) => void) | null>(null);
  useEffect(() => {
    const changed = view.current.selected !== selected;
    view.current = { selected, hoveredNoteLink };
    updateView.current?.(changed);
  }, [selected, hoveredNoteLink]);

  useEffect(() => {
    picked.current = selection;
    updateView.current?.(false);
  }, [selection]);

  useEffect(() => {
    setSelection(new Set());
    setMenu(null);
    setBubble(null);
    setStatus("");
  }, [scope, selected]);

  useEffect(() => {
    function key(event: KeyboardEvent) {
      setSelecting(event.metaKey || event.ctrlKey);
      if (event.key === "Escape" && (menu || selection.size || bubble)) {
        event.stopPropagation();
        setMenu(null);
        setBubble(null);
        setSelection(new Set());
      }
    }
    function blur() { setSelecting(false); setMenu(null); setBubble(null); }
    function outside(event: PointerEvent) {
      if (!(event.target as Element).closest(".comp-docs-graph__menu")) setMenu(null);
    }
    window.addEventListener("keydown", key, true);
    window.addEventListener("keyup", key);
    window.addEventListener("blur", blur);
    window.addEventListener("pointerdown", outside, true);
    return () => {
      window.removeEventListener("keydown", key, true);
      window.removeEventListener("keyup", key);
      window.removeEventListener("blur", blur);
      window.removeEventListener("pointerdown", outside, true);
    };
  }, [menu, selection, bubble]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const links: Edge[] = data.links.filter(edge => !focus || edge.from === focus || edge.to === focus)
      .map(edge => ({ ...edge, source: edge.from, target: edge.to }));
    const neighbors = new Map<string, Set<string>>();
    function connect(a: string, b: string) {
      if (!neighbors.has(a)) neighbors.set(a, new Set());
      neighbors.get(a)!.add(b);
    }
    for (const edge of links) { connect(edge.from, edge.to); connect(edge.to, edge.from); }
    const nodes: Node[] = data.nodes.filter(node => !focus || node.id === focus || neighbors.has(node.id))
      .map(node => ({ ...node, degree: neighbors.get(node.id)?.size ?? 0, ...(node.id === focus ? { fx: 0, fy: 0 } : {}) }));
    const pair = !!focus && nodes.length === 2;
    if (pair) {
      const neighbor = nodes.find(n => n.id !== focus)!;
      neighbor.x = 100;
      neighbor.y = 0;
    }
    const nodesById = new Map(nodes.map(n => [n.id, n]));
    const directed = new Map<string, Set<string>>();
    for (const link of links) {
      if (!directed.has(link.from)) directed.set(link.from, new Set());
      directed.get(link.from)!.add(link.to);
    }

    let previewTimer: number | undefined;
    let previewToken = 0;
    function hidePreview() {
      clearTimeout(previewTimer);
      previewToken++;
      setBubble(null);
    }
    function showPreview(n: Node) {
      const token = previewToken;
      previewTimer = window.setTimeout(async () => {
        const text = await callbacks.current.preview(n.id).catch(() => "Preview unavailable");
        if (!live || token !== previewToken || n.x == null || n.y == null) return;
        const point = graph.graph2ScreenCoords(n.x, n.y);
        const body = splitFrontmatter(text).body.trim().slice(0, 1600)
          .replace(/^# [^\n]*(?:\n|$)/, "")
          .replace(/!?\[\[([^\]]+)\]\]/g, (_, target: string) => target.split("|").pop() ?? target)
          .trim();
        setBubble({ ...point, title: n.name, body: body || "Empty note", degree: n.degree });
      }, 350);
    }
    let hovered: Node | null = null;
    let hoveredLink: Edge | null = null;
    let live = true;
    let interacted = false;
    let gesture = false;
    let dirty: Camera | null = null;
    let saved: Camera | null = null;
    let layoutReady = false;
    let cameraLoaded = false;
    let initialized = false;
    let animation = 0;
    let editorLink: Edge | undefined;
    const inspectedEdge = () => hoveredLink ?? editorLink;
    const mutual = (e: Edge) => e.from !== e.to && directed.get(e.to)?.has(e.from) === true;
    const activeEdge = (e: Edge) => inspectedEdge() === e || hovered?.id === e.from || hovered?.id === e.to;
    const activeNode = (n: Node) => inspectedEdge() ? n.id === inspectedEdge()?.from || n.id === inspectedEdge()?.to :
      hovered && (hovered.id === n.id || neighbors.get(hovered.id)?.has(n.id));
    const style = getComputedStyle(host);
    const foreground = style.color;
    const accent = style.getPropertyValue("--chart-1").trim() || "#5687cd";
    const muted = "#87909e";
    const dash = [4, 3];
    const graph = new ForceGraph<Node, Edge>(host)
      .width(host.clientWidth).height(host.clientHeight)
      .nodeLabel(() => "").linkLabel(() => "")
      .nodeVal(n => 2 + Math.min(8, Math.sqrt(n.degree)))
      .linkDirectionalArrowLength(e => mutual(e) ? 0 : activeEdge(e) ? 5 : 3)
      .linkDirectionalArrowRelPos(0.77)
      .linkCurvature(e => e.from === e.to ? 0.55 : 0)
      .onRenderFramePre((_, scale) => {
        dash[0] = 4 / scale;
        dash[1] = 3 / scale;
      })
      .linkLineDash(e => mutual(e) ? null : dash)
      .linkHoverPrecision(7)
      .warmupTicks(Math.min(70, Math.ceil(15000 / Math.max(nodes.length, 1)))).cooldownTicks(65)
      .nodePointerAreaPaint((n, color, ctx, scale) => {
        if (n.x == null || n.y == null) return;
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(n.x, n.y, radius(n, scale) + 2 / scale, 0, 2 * Math.PI);
        ctx.fill();
      })
      .nodeCanvasObject((n, ctx, scale) => {
        if (n.x == null || n.y == null) return;
        const current = n.id === view.current.selected;
        const highlighted = activeNode(n) || picked.current.has(n.id);
        const inspecting = !!(hovered || inspectedEdge());
        const r = radius(n, scale);
        ctx.beginPath();
        ctx.arc(n.x, n.y, r, 0, 2 * Math.PI);
        ctx.fillStyle = current || highlighted ? accent : inspecting ? muted : foreground;
        ctx.fill();
        if (current || highlighted) {
          ctx.beginPath();
          ctx.arc(n.x, n.y, r + (current ? 3 : 2) / scale, 0, 2 * Math.PI);
          ctx.strokeStyle = current ? foreground : accent;
          ctx.lineWidth = (current ? 1.6 : 1.2) / scale;
          ctx.stroke();
        }
        if (!(highlighted || current || (nodes.length <= 20 && !inspecting))) return;
        const above = pair && current;
        ctx.font = `${current ? 600 : 400} ${12 / scale}px ${style.fontFamily}`;
        ctx.textAlign = "center";
        ctx.textBaseline = above ? "bottom" : "top";
        ctx.fillStyle = foreground;
        ctx.fillText(n.name, n.x, n.y + (above ? -1 : 1) * (r + 6 / scale));
      })
      .enableZoomInteraction(startGesture)
      .enablePanInteraction(startGesture)
      .onZoom(camera => { if (gesture) dirty = camera; })
      .onZoomEnd(() => { persist(); gesture = false; })
      .onBackgroundClick(() => { setSelection(new Set()); setStatus(""); })
      .onNodeClick((n, event) => {
        hidePreview();
        setStatus("");
        if (event.metaKey || event.ctrlKey) {
          if (n.id !== view.current.selected) setSelection(old => {
            const next = new Set(old);
            if (next.has(n.id)) next.delete(n.id);
            else next.add(n.id);
            return next;
          });
          return;
        }
        setSelection(new Set());
        if (!focus && n.id === view.current.selected) centerSelection();
        callbacks.current.onSelect(n.id);
      })
      .onNodeHover(n => {
        hidePreview();
        if (n) showPreview(n);
        hovered = n;
        if (n) hoveredLink = null;
        inspect();
      })
      .onLinkHover(link => {
        hoveredLink = link;
        if (link) hovered = null;
        inspect();
      });
    function radius(n: Node, scale: number) {
      return Math.min(3 + Math.sqrt(n.degree), 8 / scale);
    }
    function paint() {
      graph.linkColor(e => activeEdge(e) ? accent : "rgba(135,144,158,0.48)")
        .linkWidth(e => (mutual(e) ? 2.5 : 1.2) + (activeEdge(e) ? 1.5 : 0));
    }
    function inspect() {
      paint();
      const edge = inspectedEdge();
      const text = edge ? describeEdge(edge) : hovered ?
        `${hovered.id} · ${hovered.degree} connected ${hovered.degree === 1 ? "note" : "notes"}` : "";
      callbacks.current.onInspect(text);
    }
    function persist() {
      if (!dirty) return;
      void writeCamera(storage, scope, { ...dirty, note: view.current.selected, layout: 2 }).catch(error => console.warn("[docs] Graph camera write failed", error));
      dirty = null;
    }
    function startGesture() {
      hidePreview();
      cancelAnimationFrame(animation);
      gesture = interacted = true;
      return true;
    }
    function centerSelection() {
      cancelAnimationFrame(animation);
      const n = nodesById.get(view.current.selected ?? "");
      if (focus || !n || n.x == null || n.y == null) return;
      const from = graph.centerAt();
      const start = performance.now();
      const duration = window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 360;
      function frame(now: number) {
        if (!live || n?.x == null || n.y == null) return;
        const t = duration ? Math.min(1, (now - start) / duration) : 1;
        const eased = 1 - (1 - t) ** 3;
        graph.centerAt(from.x + (n.x - from.x) * eased, from.y + (n.y - from.y) * eased);
        if (t < 1) animation = requestAnimationFrame(frame);
        else {
          dirty = { ...graph.centerAt(), k: graph.zoom() };
          persist();
        }
      }
      frame(start);
    }
    function initialize() {
      if (!live || initialized || !layoutReady || !cameraLoaded) return;
      initialized = true;
      if (interacted) return;
      // Older two-note layouts could auto-fit to extreme zoom with both nodes at the origin.
      const restore = saved && !(pair && !saved.layout && saved.k > 2);
      if (restore && saved) graph.zoom(saved.k).centerAt(saved.x, saved.y);
      else {
        graph.zoomToFit(0, 36);
        graph.zoom(Math.min(graph.zoom(), 1.6));
      }
      if (!focus && (!restore || saved?.note !== view.current.selected)) centerSelection();
    }
    updateView.current = changed => {
      const { selected, hoveredNoteLink } = view.current;
      editorLink = hoveredNoteLink ? links.find(link => link.from === selected && link.to === hoveredNoteLink) : undefined;
      inspect();
      if (changed && initialized) centerSelection();
    };
    if (focus) {
      // The pinned note is the Target layout's anchor. A second centering force pulls its neighbors into it.
      graph.d3Force("center", null);
      graph.d3Force("link")?.distance(100);
    }
    graph.onEngineTick(() => {
      if (!layoutReady) { layoutReady = true; initialize(); }
    });
    updateView.current(false);
    graph.graphData({ nodes, links });
    void readCamera(storage, scope).then(camera => { saved = camera; })
      .catch(error => console.warn("[docs] Graph camera read failed", error))
      .finally(() => { cameraLoaded = true; initialize(); });
    const observer = new ResizeObserver(() => {
      hidePreview();
      setMenu(null);
      if (!host.clientWidth || !host.clientHeight) return;
      graph.width(host.clientWidth).height(host.clientHeight);
    });
    observer.observe(host);
    let start: (Point & { pointerId: number }) | null = null;
    function cancelBox() {
      const id = start?.pointerId;
      start = null;
      setBox(null);
      if (id != null && host!.hasPointerCapture(id)) host!.releasePointerCapture(id);
    }
    function context(e: MouseEvent) {
      e.preventDefault();
      e.stopPropagation();
      cancelBox();
      hidePreview();
      setMenu(null);
      const selected = view.current.selected;
      if (!selected) return;
      const { x, y } = point(e);
      const scale = graph.zoom();
      const n = nodes.find(node => {
        if (node.x == null || node.y == null) return false;
        const pos = graph.graph2ScreenCoords(node.x, node.y);
        return Math.hypot(pos.x - x, pos.y - y) <= radius(node, scale) * scale + 3;
      });
      if (!n || n.id === selected) return;
      setMenu({ ids: picked.current.has(n.id) ? [...picked.current] : [n.id], x, y });
    }
    function point(e: MouseEvent) {
      const rect = host!.getBoundingClientRect();
      return { x: (e.clientX - rect.left) * host!.clientWidth / rect.width, y: (e.clientY - rect.top) * host!.clientHeight / rect.height };
    }
    function down(e: PointerEvent) {
      if (e.button === 2) {
        cancelBox();
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      if (e.button !== 0 || !(e.metaKey || e.ctrlKey) || hovered) return;
      e.preventDefault();
      e.stopPropagation();
      host!.setPointerCapture(e.pointerId);
      start = { ...point(e), pointerId: e.pointerId };
    }
    function move(e: PointerEvent) {
      if (!start || start.pointerId !== e.pointerId) return;
      e.stopPropagation();
      if (!(e.buttons & 1)) return cancelBox();
      const end = point(e);
      setBox({ left: Math.min(start.x, end.x), top: Math.min(start.y, end.y),
        width: Math.abs(start.x - end.x), height: Math.abs(start.y - end.y) });
    }
    function up(e: PointerEvent) {
      if (!start || start.pointerId !== e.pointerId) return;
      e.stopPropagation();
      const a = start;
      start = null;
      setBox(null);
      if (e.type === "pointercancel" || e.button !== 0) return;
      const b = point(e);
      const next = new Set(picked.current);
      for (const n of nodes) {
        if (n.id === view.current.selected || n.x == null || n.y == null) continue;
        const pos = graph.graph2ScreenCoords(n.x, n.y);
        if ((a.x - pos.x) * (b.x - pos.x) <= 0 && (a.y - pos.y) * (b.y - pos.y) <= 0) next.add(n.id);
      }
      setSelection(next);
    }
    host.addEventListener("contextmenu", context, true);
    host.addEventListener("lostpointercapture", cancelBox, true);
    window.addEventListener("blur", cancelBox, true);
    host.addEventListener("pointerdown", down, true);
    host.addEventListener("pointermove", move, true);
    host.addEventListener("pointerup", up, true);
    host.addEventListener("pointercancel", up, true);
    return () => {
      live = false;
      clearTimeout(previewTimer);
      host.removeEventListener("contextmenu", context, true);
      host.removeEventListener("lostpointercapture", cancelBox, true);
      window.removeEventListener("blur", cancelBox, true);
      host.removeEventListener("pointerdown", down, true);
      host.removeEventListener("pointermove", move, true);
      host.removeEventListener("pointerup", up, true);
      host.removeEventListener("pointercancel", up, true);
      updateView.current = null;
      cancelAnimationFrame(animation);
      gesture = false;
      persist();
      observer.disconnect();
      graph._destructor();
    };
  }, [data, focus, scope, storage]);
  async function link(direction: Direction) {
    if (!menu || busy || !onLink) return;
    setBusy(true);
    setMenu(null);
    setSelection(new Set());
    setStatus("Saving links…");
    try {
      await onLink(menu.ids, direction);
      setStatus("Links saved");
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Could not save links.");
    } finally {
      setBusy(false);
    }
  }
  function menuPosition({ x, y }: Point): React.CSSProperties {
    const w = hostRef.current?.clientWidth ?? 0;
    const h = hostRef.current?.clientHeight ?? 0;
    const width = Math.min(214, Math.max(0, w - 8));
    const left = x + width + 8 <= w ? x + 4 : Math.max(4, x - width - 4);
    return {
      position: "absolute", boxSizing: "border-box", left, width,
      maxHeight: Math.max(0, h - 8),
      ...(y + 180 <= h ? { top: y + 3 } : { bottom: Math.max(4, Math.min(h - 180, h - y + 3)) }),
    };
  }
  function position(point: Point, width: number): React.CSSProperties {
    const host = hostRef.current;
    const w = host?.clientWidth ?? width;
    const h = host?.clientHeight ?? 0;
    const above = point.y >= h / 2;
    const gap = 24;
    const space = (above ? point.y : h - point.y) - gap - 6;
    const actualWidth = Math.min(width, w - 12);
    return {
      position: "absolute",
      boxSizing: "border-box",
      width: actualWidth,
      left: Math.max(6, Math.min(point.x - actualWidth / 2, w - actualWidth - 6)),
      maxHeight: Math.max(0, space),
      ...(above ? { bottom: h - point.y + gap } : { top: point.y + gap }),
    };
  }
  const options = [["to", "→", "Link to"], ["from", "←", "Link from"], ["both", "↔", "Link both ways"]] as const;
  return <div className="comp-docs-graph__canvas relative min-h-0 min-w-0 flex-1 overflow-hidden">
    <div ref={hostRef} className="absolute inset-0" />
    {box && <div className="absolute pointer-events-none border border-primary bg-primary/10" style={box} />}
    {(status || selecting || selection.size > 0) && <div role="status" className="absolute left-2 top-2 pointer-events-none rounded bg-background px-2 py-1 text-xs">
      {selecting || selection.size ? `${selection.size} selected` : status}
    </div>}
    {bubble && !menu && !box && <div className="comp-docs-graph__popup pointer-events-none" style={{ ...position(bubble, 280), pointerEvents: "none", overflow: "hidden" }}>
      <strong className="block truncate">{bubble.title}</strong>
      <div className="comp-docs-graph__excerpt">
        <ReactMarkdown skipHtml allowedElements={["p", "em", "strong", "code", "br", "ul", "ol", "li", "del"]}
          unwrapDisallowed components={{ code: ({ children }) => <code>{children}</code> }}>{bubble.body}</ReactMarkdown>
      </div>
      <span className="text-muted-foreground">{bubble.degree} connected {bubble.degree === 1 ? "note" : "notes"}</span>
    </div>}
    {menu && selected && (onLink || menu.ids.length === 1) && <div role="menu" className="comp-docs-graph__popup comp-docs-graph__menu" style={menuPosition(menu)}>
      <div className="truncate px-2 py-1 text-muted-foreground">{menu.ids.length === 1 ? menu.ids[0] : `${menu.ids.length} notes`}</div>
      {onLink && options.map(([direction, arrow, label]) => {
        const done = menu.ids.every(id => {
          const to = data.links.some(e => e.from === selected && e.to === id);
          const from = data.links.some(e => e.from === id && e.to === selected);
          return direction === "both" ? to && from : direction === "to" ? to : from;
        });
        return <Button key={direction} role="menuitem" variant="ghost" size="sm" disabled={done || busy}
          className="flex w-full justify-start gap-2" onClick={() => void link(direction)}>
          <span>{arrow}</span>{label}{done && " ✓"}
        </Button>;
      })}
      {menu.ids.length === 1 && <Button size="sm" variant="ghost" className="w-full justify-start" onClick={() => {
        setMenu(null);
        onSelect(menu.ids[0]);
      }}>Open document</Button>}
    </div>}
  </div>;
}
