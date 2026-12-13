// The background behind an open note or file (Docs settings > Appearance > Data background).
// One applet-wide setting, stored with the applet state (no localStorage):
// - "mode" (the default): white in light mode, black in dark mode;
// - "theme": the theme's own background colour.
// Docs applies it by overriding `--background` on its content pane, so everything inside that
// uses the theme background (the title, the editor, notices) follows it.

import { useEffect, useState } from "react";
import { createCtxStorage, type AppletCtx } from "@rightplace/applet-sdk/v2";

export type DataBackground = "mode" | "theme";

export const DATA_BACKGROUND_KEY = "docs:data-background";
export const DEFAULT_DATA_BACKGROUND: DataBackground = "mode";
const DATA_BACKGROUND_CHANGED = "rp:docs-data-background-changed";

export const DATA_BACKGROUND_LIGHT = "#ffffff";
export const DATA_BACKGROUND_DARK = "#000000";

export function parseDataBackground(raw: unknown): DataBackground {
  return raw === "theme" ? "theme" : DEFAULT_DATA_BACKGROUND;
}

/** The colour for the content pane; null keeps the theme background. */
export function dataBackgroundColor(mode: DataBackground, isLight: boolean): string | null {
  if (mode === "theme") return null;
  return isLight ? DATA_BACKGROUND_LIGHT : DATA_BACKGROUND_DARK;
}

export function useDataBackground(ctx: Pick<AppletCtx, "sdk">): DataBackground {
  const [mode, setMode] = useState<DataBackground>(DEFAULT_DATA_BACKGROUND);
  useEffect(() => {
    let current = true;
    let updated = false;
    const onChange = (event: Event) => {
      updated = true;
      setMode(parseDataBackground((event as CustomEvent<unknown>).detail));
    };
    window.addEventListener(DATA_BACKGROUND_CHANGED, onChange);
    void createCtxStorage(ctx as AppletCtx, {}).get(DATA_BACKGROUND_KEY).then((value) => {
      if (current && !updated) setMode(parseDataBackground(value));
    }).catch(() => {});
    return () => {
      current = false;
      window.removeEventListener(DATA_BACKGROUND_CHANGED, onChange);
    };
  }, [ctx]);
  return mode;
}

export async function saveDataBackground(ctx: Pick<AppletCtx, "sdk">, value: DataBackground) {
  const mode = parseDataBackground(value);
  await createCtxStorage(ctx as AppletCtx, {}).set(DATA_BACKGROUND_KEY, mode);
  window.dispatchEvent(new CustomEvent(DATA_BACKGROUND_CHANGED, { detail: mode }));
}
