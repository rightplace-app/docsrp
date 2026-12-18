// @vitest-environment jsdom
// A change on the Appearance page reaches an editor in another frame through ctx.views.
import { describe, expect, it, vi } from "vitest";
import { APPEARANCE_EVENT, announceAppearance, followAppearance } from "./appearance-sync";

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

  it("reaches a page on another host (the paired browser) through the Applet event", async () => {
    // One Core event bus shared by the settings page (Core window) and an editor in the browser.
    const bus = new Map<string, Set<(payload: unknown) => void>>();
    const events = {
      emit: vi.fn(async (name: string, payload: unknown) => { bus.get(name)?.forEach((cb) => cb(payload)); }),
      listen: vi.fn(async (name: string, cb: (payload: unknown) => void) => {
        if (!bus.has(name)) bus.set(name, new Set());
        bus.get(name)!.add(cb);
        return () => { bus.get(name)!.delete(cb); };
      }),
    };
    const settings = { sdk: { events } };
    const browserEditor = { sdk: { events } };
    const heard: unknown[] = [];
    const stop = followAppearance(browserEditor, "rp:test-topic", (d) => heard.push(d));
    await Promise.resolve();
    // The browser page is another document: drop the window path so only the event can reach it.
    const original = window.dispatchEvent.bind(window);
    window.dispatchEvent = () => true;
    announceAppearance(settings, "rp:test-topic", { width: 48 });
    window.dispatchEvent = original;
    await Promise.resolve();
    expect(events.emit).toHaveBeenCalledWith(APPEARANCE_EVENT, { topic: "rp:test-topic", detail: { width: 48 } });
    expect(heard).toEqual([{ width: 48 }]);
    // Another topic on the same event is not delivered to this follower.
    announceAppearance(settings, "rp:other-topic", 1);
    await Promise.resolve();
    expect(heard).toEqual([{ width: 48 }, ]);
    stop();
    await Promise.resolve();
    expect(bus.get(APPEARANCE_EVENT)?.size ?? 0).toBe(0);
  });
});
