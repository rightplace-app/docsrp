interface Size { width: number; height: number }
export interface ImageView { x: number; y: number; scale: number }

export function fitScale(frame: Size, image: Size) {
  if (!image.width || !image.height) return 1;
  return Math.min(1, Math.max(1, frame.width - 32) / image.width, Math.max(1, frame.height - 32) / image.height);
}

function clampAxis(offset: number, overflow: number, viewport: number) {
  const bound = Math.max(0, overflow / 2 + viewport * 0.25);
  return Math.max(-bound, Math.min(bound, offset));
}

export function limitPan(view: ImageView, frame: Size, image: Size): ImageView {
  if (image.width * view.scale <= frame.width && image.height * view.scale <= frame.height) {
    return { scale: view.scale, x: 0, y: 0 };
  }
  return {
    scale: view.scale,
    x: clampAxis(view.x, image.width * view.scale - frame.width, frame.width),
    y: clampAxis(view.y, image.height * view.scale - frame.height, frame.height),
  };
}

// Positions are measured from the viewport center in CSS pixels.
export function zoomAt(view: ImageView, factor: number, x: number, y: number, frame: Size, image: Size) {
  const current = limitPan(view, frame, image);
  const scale = Math.min(16, Math.max(Math.min(0.05, fitScale(frame, image)), current.scale * factor));
  const ratio = scale / current.scale;
  return limitPan({ scale, x: x + (current.x - x) * ratio, y: y + (current.y - y) * ratio }, frame, image);
}
