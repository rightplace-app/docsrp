import { expect, it } from "vitest";
import { fitScale, limitPan, zoomAt } from "./image-view";

const frame = { width: 832, height: 632 };
const image = { width: 1600, height: 1200 };
it("fits on resize without upscaling smaller files", () => {
  expect(fitScale(frame, image)).toBe(0.5);
  expect(fitScale(image, frame)).toBe(1);
  expect(fitScale({ ...frame, width: 432 }, image)).toBe(0.25);
});
it("keeps the source pixel under the cursor while zooming after a drag", () => {
  const start = { scale: 1, x: 50, y: -30 };
  const next = zoomAt(start, 2, 190, 90, frame, image);
  expect(next).toEqual({ scale: 2, x: -90, y: -150 });
  expect(zoomAt(next, 0.5, 190, 90, frame, image)).toEqual(start);
});
it("centers fitting images, limits drags and recovers at both zoom bounds", () => {
  expect(limitPan({ scale: 1, x: 9999, y: -9999 }, frame, image)).toEqual({ scale: 1, x: 592, y: -442 });
  const min = zoomAt({ scale: 1, x: 100, y: 50 }, 0.001, 10, 10, frame, image);
  expect(min).toEqual({ scale: 0.05, x: 0, y: 0 });
  expect(zoomAt(min, 1000, 0, 0, frame, image).scale).toBe(16);
});

it("leaves a quarter viewport at each edge, including a shorter axis", () => {
  const wide = { width: 1200, height: 600 };
  for (const direction of [-1, 1]) {
    const delta = 9999 * direction;
    const view = limitPan({ scale: 1, x: delta, y: delta }, frame, wide);
    expect((frame.width - wide.width) / 2 + direction * view.x).toBe(frame.width / 4);
    expect((frame.height - wide.height) / 2 + direction * view.y).toBe(frame.height / 4);
  }
  expect(limitPan({ scale: 0.5, x: 20, y: 10 }, frame, image)).toEqual({ scale: 0.5, x: 0, y: 0 });
});
