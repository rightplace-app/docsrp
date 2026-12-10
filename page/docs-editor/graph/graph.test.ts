import { describe, expect, it } from "vitest";
import { FrameMeter } from "./frame-meter";
import { GROUP_COLORS, makeSampleGraph } from "./graph-data";

describe("makeSampleGraph", () => {
  it("is deterministic and has about two links per note", () => {
    const a = makeSampleGraph(2000);
    const b = makeSampleGraph(2000);
    expect(a).toEqual(b);
    expect(a.nodes).toHaveLength(2000);
    expect(a.links).toHaveLength(2 * 1998 + 1);
    expect(makeSampleGraph(2000, 2, 8)).not.toEqual(a);
  });

  it("every link points at existing notes, degrees match, groups cycle, hubs exist", () => {
    const g = makeSampleGraph(1000);
    const ids = new Set(g.nodes.map((n) => n.id));
    for (const link of g.links) {
      expect(ids.has(link.source) && ids.has(link.target)).toBe(true);
      expect(link.source).not.toBe(link.target);
    }
    expect(g.nodes.reduce((sum, n) => sum + n.deg, 0)).toBe(2 * g.links.length);
    expect(new Set(g.nodes.map((n) => n.group)).size).toBe(GROUP_COLORS.length);
    expect(Math.max(...g.nodes.map((n) => n.deg))).toBeGreaterThan(20);
  });

  it("a tiny graph has no link from the first note", () => {
    const g = makeSampleGraph(3);
    expect(g.links.filter((l) => l.source === "note-0")).toHaveLength(0);
    expect(makeSampleGraph(0)).toEqual({ nodes: [], links: [] });
  });
});

describe("FrameMeter", () => {
  it("reports 60 fps for 16.7 ms frames and the worst frame", () => {
    const meter = new FrameMeter();
    for (let i = 0; i < 60; i += 1) meter.tick(i * (1000 / 60));
    const s = meter.stats();
    expect(s.fps).toBeCloseTo(60, 0);
    expect(s.worstMs).toBeCloseTo(16.7, 0);
    expect(s.avgMs).toBeCloseTo(16.7, 0);
  });

  it("a long frame shows as the worst and lowers the rate", () => {
    const meter = new FrameMeter();
    let t = 0;
    for (let i = 0; i < 30; i += 1) meter.tick((t += 16.7));
    meter.tick((t += 120));
    for (let i = 0; i < 10; i += 1) meter.tick((t += 16.7));
    expect(meter.stats().worstMs).toBeCloseTo(120, 0);
    expect(meter.stats().fps).toBeLessThan(55);
  });

  it("forgets frames older than the window and answers zero before two frames", () => {
    const meter = new FrameMeter(1000);
    expect(meter.stats()).toEqual({ fps: 0, worstMs: 0, avgMs: 0, frames: 0 });
    meter.tick(0);
    expect(meter.stats().fps).toBe(0);
    for (let t = 10; t <= 5000; t += 10) meter.tick(t);
    expect(meter.stats().frames).toBeLessThanOrEqual(102);
    expect(meter.stats().worstMs).toBeCloseTo(10, 0);
  });
});
