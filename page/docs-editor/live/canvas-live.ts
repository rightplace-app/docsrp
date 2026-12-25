// The canvas' side of a shared file: the pointer and the selected elements. Excalidraw draws the
// others itself (`collaborators`): that is no part of the scene, of undo or of a save.

import { useCallback, useEffect, useMemo, useRef, type RefObject } from "react";
import type { Collaborator, ExcalidrawImperativeAPI, SocketId } from "@excalidraw/excalidraw/types";
import type { LiveFile, LivePeer } from "./live-file.js";
import { MAX_IDS, type CanvasPart } from "./live-value.js";

/** A pointer arrives about every 100 ms and glides from one place to the next. */
export const GLIDE_MS = 100;
/** `rp-collab-2` to `rp-collab-8` of the Collaboration UI. */
const COLORS = ["#e64343", "#139948", "#8f54dc", "#db7300", "#00959c", "#d84497", "#868604"];

interface Point { x: number; y: number }
interface Glide { from: Point; to: Point; since: number }

export function pointOf({ from, to, since }: Glide, now: number): Point {
  const part = Math.max(0, Math.min(1, (now - since) / GLIDE_MS));
  return { x: from.x + (to.x - from.x) * part, y: from.y + (to.y - from.y) * part };
}

export function collaboratorsOf(peers: readonly LivePeer[], page: string | null, points: ReadonlyMap<string, Point>): Map<SocketId, Collaborator> {
  const shown = new Map<SocketId, Collaborator>();
  for (const { id, name, color, value: { canvas } } of peers) {
    if (!canvas || canvas.page !== page) continue;
    const at = points.get(id);
    shown.set(id as SocketId, {
      id,
      username: name,
      color: { background: COLORS[color], stroke: COLORS[color] },
      selectedElementIds: Object.fromEntries(canvas.ids.map((element) => [element, true as const])),
      ...(at && { pointer: { ...at, tool: "pointer" as const }, button: "up" as const }),
    });
  }
  return shown;
}

export interface LiveCanvas {
  onPointerUpdate(payload: { pointer: Point }): void;
  /** From the scene's change callback; the same selection twice is sent once. */
  onSelection(selected: Readonly<Record<string, boolean>> | undefined): void;
  /** Draw again: a new drawing engine, or another page. */
  draw(): void;
}

export function useLiveCanvas(live: LiveFile | null, api: RefObject<ExcalidrawImperativeAPI | null>, page: string | null, container: RefObject<HTMLElement | null>): LiveCanvas {
  const own = useRef<CanvasPart>({ page: page ?? "", x: null, y: null, ids: [] });
  const current = useRef({ live, page });
  current.current = { live, page };
  const glides = useRef(new Map<string, Glide>());
  const frame = useRef(0);
  const drawn = useRef(0);

  const publish = useCallback((change: Partial<CanvasPart>) => {
    own.current = { ...own.current, ...change };
    if (own.current.page) current.current.live?.publish({ canvas: own.current });
  }, []);

  const draw = useCallback(() => {
    cancelAnimationFrame(frame.current);
    const engine = api.current;
    const { live, page } = current.current;
    const peers = live?.peers() ?? [];
    const now = performance.now();
    const next = new Map<string, Glide>();
    for (const { id, value: { canvas } } of peers) {
      if (!canvas || canvas.page !== page || canvas.x === null || canvas.y === null) continue;
      const to = { x: canvas.x, y: canvas.y };
      const before = glides.current.get(id);
      if (before && before.to.x === to.x && before.to.y === to.y) next.set(id, before);
      else next.set(id, { from: before ? pointOf(before, now) : to, to, since: now });
    }
    glides.current = next;
    if (!engine) return;
    const collaborators = collaboratorsOf(peers, page, new Map([...next].map(([id, glide]) => [id, pointOf(glide, now)])));
    if (!collaborators.size && !drawn.current) return;
    drawn.current = collaborators.size;
    engine.updateScene({ collaborators });
    if ([...next.values()].some(({ from, to, since }) => now - since < GLIDE_MS && (from.x !== to.x || from.y !== to.y))) {
      frame.current = requestAnimationFrame(draw);
    }
  }, [api]);

  useEffect(() => {
    const stop = live?.subscribe(draw);
    if (page) publish({ page, x: null, y: null, ids: [] });
    draw();
    return () => {
      stop?.();
      cancelAnimationFrame(frame.current);
    };
  }, [live, page, draw, publish]);

  useEffect(() => {
    const element = container.current;
    if (!live || !element) return;
    const leave = () => publish({ x: null, y: null });
    element.addEventListener("pointerleave", leave);
    return () => element.removeEventListener("pointerleave", leave);
  }, [live, container, publish]);

  return useMemo(() => ({
    onPointerUpdate: ({ pointer }) => {
      if (Number.isFinite(pointer.x) && Number.isFinite(pointer.y)) publish({ x: Math.round(pointer.x * 10) / 10, y: Math.round(pointer.y * 10) / 10 });
    },
    onSelection: (selected) => publish({ ids: Object.keys(selected ?? {}).filter((id) => selected![id] && id.length <= 128).slice(0, MAX_IDS) }),
    draw,
  }), [draw, publish]);
}
