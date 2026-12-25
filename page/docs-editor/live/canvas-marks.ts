// The others' pointers and selected elements over the drawing engine, drawn here and not by
// Excalidraw: it gives every pointer a colour and a font of its own and has no room for a picture.
// A layer above the canvas; it takes no pointer events and is no part of the scene.

import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import { chipElement, type PeerLabel } from "./peer-label.js";

export interface Point { x: number; y: number }
/** In the scene; turned by `angle` around its middle. */
export interface Box { x: number; y: number; width: number; height: number; angle: number }
/** Where the scene stands in the layer. */
export interface CanvasView { scrollX: number; scrollY: number; zoom: number; left: number; top: number }
export interface CanvasMark { id: string; label: PeerLabel; color: string; at: Point | null; boxes: Box[] }

const GAP = 3;

export function boxOf(element: ExcalidrawElement): Box {
  const { x, y, width, height, angle } = element;
  const points = "points" in element ? element.points : null;
  // A line starts at its first point, which need not be its top left corner.
  const left = points?.length ? Math.min(...points.map(([px]) => px)) : 0;
  const top = points?.length ? Math.min(...points.map(([, py]) => py)) : 0;
  return { x: x + left, y: y + top, width, height, angle };
}

export const toLayer = ({ x, y }: Point, view: CanvasView): Point =>
  ({ x: (x + view.scrollX) * view.zoom + view.left, y: (y + view.scrollY) * view.zoom + view.top });

interface Drawn { root: HTMLElement; pointer: HTMLElement; chip: string; outlines: HTMLElement[] }

export class CanvasMarks {
  private readonly layer: HTMLElement;
  private readonly drawn = new Map<string, Drawn>();

  constructor(container: HTMLElement) {
    this.layer = container.ownerDocument.createElement("div");
    this.layer.className = "comp-canvas__live-marks";
    this.layer.setAttribute("aria-hidden", "true");
    Object.assign(this.layer.style, { position: "absolute", inset: "0", overflow: "hidden", pointerEvents: "none", zIndex: "3" });
    container.append(this.layer);
  }

  draw(marks: readonly CanvasMark[], view: CanvasView): void {
    for (const [id, { root }] of this.drawn) {
      if (marks.some((mark) => mark.id === id)) continue;
      root.remove();
      this.drawn.delete(id);
    }
    for (const mark of marks) {
      const one = this.drawn.get(mark.id) ?? this.add(mark.id);
      one.root.style.setProperty("--rp-collab-color", mark.color);
      const chip = JSON.stringify(mark.label);
      if (chip !== one.chip) {
        one.chip = chip;
        const label = chipElement(this.layer.ownerDocument, mark.label);
        Object.assign(label.style, { position: "absolute", left: "12px", top: "16px" });
        one.pointer.querySelector(".rp-collab-chip")?.remove();
        one.pointer.append(label);
      }
      one.pointer.style.display = mark.at ? "" : "none";
      if (mark.at) {
        const at = toLayer(mark.at, view);
        one.pointer.style.transform = `translate(${at.x}px, ${at.y}px)`;
      }
      while (one.outlines.length > mark.boxes.length) one.outlines.pop()!.remove();
      mark.boxes.forEach((box, i) => {
        const outline = one.outlines[i] ?? this.outline(one);
        const at = toLayer(box, view);
        Object.assign(outline.style, {
          left: `${at.x - GAP}px`, top: `${at.y - GAP}px`, width: `${box.width * view.zoom + 2 * GAP}px`, height: `${box.height * view.zoom + 2 * GAP}px`,
          transform: box.angle ? `rotate(${box.angle}rad)` : "",
        });
      });
    }
  }

  remove(): void {
    this.layer.remove();
    this.drawn.clear();
  }

  private add(id: string): Drawn {
    const doc = this.layer.ownerDocument;
    const root = doc.createElement("div");
    root.dataset.rpCollabParticipant = `peer:${id}`;
    const pointer = doc.createElement("div");
    pointer.className = "comp-canvas__live-pointer";
    Object.assign(pointer.style, { position: "absolute", left: "0", top: "0" });
    pointer.innerHTML = '<svg width="16" height="18" viewBox="0 0 16 18" style="display:block"><path d="M1 1l4.6 14 2.7-5.6 5.9-2z" fill="var(--rp-collab-color)" stroke="#fff" stroke-width="1.2" stroke-linejoin="round"/></svg>';
    root.append(pointer);
    this.layer.append(root);
    const one: Drawn = { root, pointer, chip: "", outlines: [] };
    this.drawn.set(id, one);
    return one;
  }

  private outline(one: Drawn): HTMLElement {
    const outline = this.layer.ownerDocument.createElement("div");
    outline.className = "comp-canvas__live-selection";
    Object.assign(outline.style, { position: "absolute", boxSizing: "border-box", border: "2px solid var(--rp-collab-color)", borderRadius: "3px" });
    one.root.prepend(outline);
    one.outlines.push(outline);
    return outline;
  }
}
