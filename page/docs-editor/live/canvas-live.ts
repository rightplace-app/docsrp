// The canvas' side of a shared file: the pointer and the selected elements. The others' are drawn
// over the canvas (canvas-marks.ts); Excalidraw is told who is there for its list of people
// (`collaborators`). Neither is part of the scene, of undo or of a save.

import { useCallback, useEffect, useMemo, useRef, type RefObject } from "react";
import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import type { Collaborator, ExcalidrawImperativeAPI, SocketId } from "@excalidraw/excalidraw/types";
import * as RPUI from "@rightplace/ui";
import { CanvasMarks, boxOf, type CanvasMark, type Point } from "./canvas-marks.js";
import type { LiveFile, LivePeer } from "./live-file.js";
import { MAX_IDS, type CanvasPart } from "./live-value.js";

// Namespace import: an older RightPlace has no Collaboration UI.
const ensureStyles = (doc: Document) => (RPUI as { collaboration?: typeof RPUI.collaboration }).collaboration?.ensureCollabStyles(doc);

/** A pointer arrives about every 100 ms and glides from one place to the next. */
export const GLIDE_MS = 100;
/** `rp-collab-2` to `rp-collab-8` of the Collaboration UI, for a RightPlace without it. */
const COLORS = ["#e64343", "#139948", "#8f54dc", "#db7300", "#00959c", "#d84497", "#868604"];

interface Glide { from: Point; to: Point; since: number }

export function pointOf({ from, to, since }: Glide, now: number): Point {
  const part = Math.max(0, Math.min(1, (now - since) / GLIDE_MS));
  return { x: from.x + (to.x - from.x) * part, y: from.y + (to.y - from.y) * part };
}

const onPage = (peers: readonly LivePeer[], page: string | null) => peers.filter(({ value: { canvas } }) => canvas && canvas.page === page);

/** For Excalidraw's list of people in the corner. */
export function collaboratorsOf(peers: readonly LivePeer[], page: string | null): Map<SocketId, Collaborator> {
  return new Map(onPage(peers, page).map(({ id, name, picture }) => [id as SocketId, { id, username: name, ...(picture ? { avatarUrl: picture } : {}) }]));
}

export function marksOf(peers: readonly LivePeer[], page: string | null, points: ReadonlyMap<string, Point>, elements: readonly ExcalidrawElement[]): CanvasMark[] {
  const chosen = onPage(peers, page);
  const wanted = new Set(chosen.flatMap(({ value }) => value.canvas!.ids));
  const boxes = new Map(elements.filter(({ id }) => wanted.has(id)).map((element) => [element.id, boxOf(element)]));
  return chosen.map(({ id, name, picture, letter, color, value }) => ({
    id,
    label: { name, picture, letter },
    color: `var(--rp-collab-${2 + color}, ${COLORS[color]})`,
    at: points.get(id) ?? null,
    boxes: value.canvas!.ids.flatMap((element) => boxes.get(element) ?? []),
  }));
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
  const told = useRef("");
  const marks = useRef<CanvasMarks | null>(null);
  const following = useRef<{ engine: ExcalidrawImperativeAPI; stop: () => void } | null>(null);

  const publish = useCallback((change: Partial<CanvasPart>) => {
    own.current = { ...own.current, ...change };
    if (own.current.page) current.current.live?.publish({ canvas: own.current });
  }, []);

  const drawAgain = useRef<() => void>(() => undefined);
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
    // Who is there, for the list in the corner: only when it changes, not with every pointer.
    const collaborators = collaboratorsOf(peers, page);
    const names = collaborators.size ? JSON.stringify([...collaborators.values()]) : "";
    if (names !== told.current) {
      told.current = names;
      engine.updateScene({ collaborators });
    }
    const element = container.current;
    if (!collaborators.size || !element) {
      marks.current?.remove();
      marks.current = null;
      return;
    }
    if (following.current?.engine !== engine) {
      following.current?.stop();
      // Drawn again when this person scrolls or zooms.
      following.current = { engine, stop: engine.onScrollChange(() => drawAgain.current()) };
    }
    ensureStyles(element.ownerDocument);
    marks.current ??= new CanvasMarks(element);
    const { scrollX, scrollY, zoom, offsetLeft, offsetTop } = engine.getAppState();
    const rect = element.getBoundingClientRect();
    marks.current.draw(
      marksOf(peers, page, new Map([...next].map(([id, glide]) => [id, pointOf(glide, now)])), engine.getSceneElements()),
      { scrollX, scrollY, zoom: zoom.value, left: offsetLeft - rect.left, top: offsetTop - rect.top },
    );
    if ([...next.values()].some(({ from, to, since }) => now - since < GLIDE_MS && (from.x !== to.x || from.y !== to.y))) {
      frame.current = requestAnimationFrame(draw);
    }
  }, [api, container]);
  drawAgain.current = draw;

  useEffect(() => {
    const stop = live?.subscribe(draw);
    if (page) publish({ page, x: null, y: null, ids: [] });
    draw();
    return () => {
      stop?.();
      cancelAnimationFrame(frame.current);
      marks.current?.remove();
      marks.current = null;
      following.current?.stop();
      following.current = null;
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
    onSelection: (selected) => {
      publish({ ids: Object.keys(selected ?? {}).filter((id) => selected![id] && id.length <= 128).slice(0, MAX_IDS) });
      // The scene changed: what somebody else selected may have moved.
      if (marks.current) draw();
    },
    draw,
  }), [draw, publish]);
}
