// @vitest-environment jsdom
// A change on the Appearance page reaches an editor in another frame through ctx.views.
import { describe, expect, it, vi } from "vitest";
import { announceAppearance, followAppearance } from "./appearance-sync";

function relayPair() {
  const listeners = new Map<string, Set<(data: unknown) => void>>();
  const views = {
    post: vi.fn((topic: string, data: unknown) => listeners.get(topic)?.forEach((cb) => cb(data))),
    on: vi.fn((topic: string, cb: (data: unknown) => void) => {
      if (!listeners.has(topic)) listeners.set(topic, new Set());
      listeners.get(topic)!.add(cb);
      return () => listeners.get(topic)!.delete(cb);
    }),
  };
  return { views };
}

describe("appearance sync", () => {
  it("posts through the view relay and the window, and a follower hears it", () => {
    const ctx = relayPair();
    const heard: unknown[] = [];
    const stop = followAppearance(ctx, "rp:test-topic", (d) => heard.push(d));
    announceAppearance(ctx, "rp:test-topic", "theme");
    expect(ctx.views.post).toHaveBeenCalledWith("rp:test-topic", "theme");
    expect(heard).toContain("theme");
    stop();
    heard.length = 0;
    announceAppearance(ctx, "rp:test-topic", "mode");
    expect(heard).toEqual([]);
  });

  it("works without a view relay (window only)", () => {
    const heard: unknown[] = [];
    const stop = followAppearance({}, "rp:test-topic", (d) => heard.push(d));
    announceAppearance({}, "rp:test-topic", 120);
    expect(heard).toEqual([120]);
    stop();
  });
});
