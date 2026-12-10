// The content width of Docs notes (Obsidian design Step 1a): one applet-wide setting, chosen on the
// Appearance page of the Docs settings and applied by Docs itself as the CSS variable
// `--rp-doc-line-width` on its editor wrapper (lib/docs-content-width.css limits the note text and the
// title to it). Stored with the applet state (applet-wide scope: every Docs resource shares it; no
// localStorage). The default is written here and nowhere else.

import { createCtxStorage, type AppletCtx } from "@rightplace/applet-sdk/v2";

/** The default width of the note text column, in em. The ONE place it is written. */
export const DEFAULT_CONTENT_WIDTH_EM = 46;
export const MIN_CONTENT_WIDTH_EM = 30;
export const MAX_CONTENT_WIDTH_EM = 90;
export const CONTENT_WIDTH_STEP_EM = 1;
/** Applet-state key of the appearance settings (no resource, tab or pane in the scope). */
export const APPEARANCE_STATE_KEY = "docs:appearance";
/** Window event after the setting changed, so open editors follow without reopening. */
export const CONTENT_WIDTH_CHANGED = "rp:docs-content-width-changed";

export function clampContentWidth(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_CONTENT_WIDTH_EM;
  return Math.min(MAX_CONTENT_WIDTH_EM, Math.max(MIN_CONTENT_WIDTH_EM, Math.round(value / CONTENT_WIDTH_STEP_EM) * CONTENT_WIDTH_STEP_EM));
}

/** The stored JSON text to a width; anything unreadable is the default. */
export function parseContentWidth(raw: string | null | undefined): number {
  if (!raw) return DEFAULT_CONTENT_WIDTH_EM;
  try {
    const value = (JSON.parse(raw) as { contentWidth?: unknown } | null)?.contentWidth;
    return typeof value === "number" ? clampContentWidth(value) : DEFAULT_CONTENT_WIDTH_EM;
  } catch {
    return DEFAULT_CONTENT_WIDTH_EM;
  }
}

export function contentWidthValue(em: number): string {
  return `${clampContentWidth(em)}em`;
}

function storage(ctx: Pick<AppletCtx, "sdk">) {
  return createCtxStorage(ctx as AppletCtx, {});
}

export async function loadContentWidth(ctx: Pick<AppletCtx, "sdk">): Promise<number> {
  try {
    return parseContentWidth(await storage(ctx).get(APPEARANCE_STATE_KEY));
  } catch {
    return DEFAULT_CONTENT_WIDTH_EM;
  }
}

export async function saveContentWidth(ctx: Pick<AppletCtx, "sdk">, em: number): Promise<number> {
  const width = clampContentWidth(em);
  await storage(ctx).set(APPEARANCE_STATE_KEY, JSON.stringify({ contentWidth: width }));
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(CONTENT_WIDTH_CHANGED, { detail: { width } }));
  return width;
}
