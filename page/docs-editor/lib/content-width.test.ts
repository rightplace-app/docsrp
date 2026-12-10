// @vitest-environment jsdom
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  APPEARANCE_STATE_KEY,
  CONTENT_WIDTH_CHANGED,
  DEFAULT_CONTENT_WIDTH_EM,
  MAX_CONTENT_WIDTH_EM,
  MIN_CONTENT_WIDTH_EM,
  clampContentWidth,
  contentWidthValue,
  loadContentWidth,
  parseContentWidth,
  saveContentWidth,
} from "./content-width";

function fakeCtx(initial: string | null = null) {
  const rows = new Map<string, string>();
  if (initial !== null) rows.set(APPEARANCE_STATE_KEY, initial);
  const calls: Array<{ op: string; args: Record<string, unknown> }> = [];
  const sdk = {
    appletState: {
      get: vi.fn(async (args: Record<string, unknown>) => {
        calls.push({ op: "get", args });
        return rows.get(args.scopeKey as string) ?? null;
      }),
      set: vi.fn(async (args: Record<string, unknown>) => {
        calls.push({ op: "set", args });
        rows.set(args.scopeKey as string, args.valueJson as string);
      }),
    },
  };
  return { ctx: { sdk } as never, rows, calls };
}

afterEach(() => vi.restoreAllMocks());

describe("content width", () => {
  it("defaults to 46em and clamps to the slider range", () => {
    expect(DEFAULT_CONTENT_WIDTH_EM).toBe(46);
    expect(clampContentWidth(10)).toBe(MIN_CONTENT_WIDTH_EM);
    expect(clampContentWidth(500)).toBe(MAX_CONTENT_WIDTH_EM);
    expect(clampContentWidth(52.4)).toBe(52);
    expect(clampContentWidth(Number.NaN)).toBe(46);
    expect(contentWidthValue(60)).toBe("60em");
  });

  it("reads the stored value and falls back to the default for anything unreadable", () => {
    expect(parseContentWidth(JSON.stringify({ contentWidth: 62 }))).toBe(62);
    expect(parseContentWidth(JSON.stringify({ contentWidth: 5 }))).toBe(MIN_CONTENT_WIDTH_EM);
    for (const raw of [null, "", "not json", "{}", '{"contentWidth":"wide"}', "null"]) expect(parseContentWidth(raw)).toBe(46);
  });

  it("is stored applet-wide (no resource, project, pane or tab in the scope) under one key", async () => {
    const { ctx, calls } = fakeCtx();
    const events: number[] = [];
    window.addEventListener(CONTENT_WIDTH_CHANGED, (e) => events.push((e as CustomEvent<{ width: number }>).detail.width), { once: true });
    expect(await loadContentWidth(ctx)).toBe(46);
    expect(await saveContentWidth(ctx, 58)).toBe(58);
    expect(await loadContentWidth(ctx)).toBe(58);
    for (const call of calls) {
      expect(call.args).toMatchObject({ scopeKey: "docs:appearance", resourceId: "", projectId: "", paneId: "", tabId: "" });
    }
    expect(JSON.parse(calls.find((c) => c.op === "set")!.args.valueJson as string)).toEqual({ contentWidth: 58 });
    expect(events).toEqual([58]);
  });

  it("a storage failure leaves the default", async () => {
    const ctx = { sdk: { appletState: { get: vi.fn(async () => { throw new Error("down"); }), set: vi.fn() } } } as never;
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "debug").mockImplementation(() => {});
    expect(await loadContentWidth(ctx)).toBe(46);
  });

  it("the default is written in one place: the constant (the CSS has no fallback, nothing else writes 46em)", () => {
    const here = __dirname;
    const css = readFileSync(join(here, "docs-content-width.css"), "utf8");
    expect(css).toMatch(/max-width:\s*var\(--rp-doc-line-width\)\s*;/);
    expect(css).not.toMatch(/46/);
    for (const dir of [here, join(here, "..", "components")]) {
      for (const name of readdirSync(dir).filter((f) => /\.(ts|tsx|css)$/.test(f) && !/\.test\./.test(f) && f !== "content-width.ts")) {
        expect(readFileSync(join(dir, name), "utf8"), `${name}`).not.toMatch(/\b46em\b/);
      }
    }
  });
});
