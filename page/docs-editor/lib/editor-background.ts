// The background behind an open note or file (Docs settings > Appearance > Editor background).
// One applet-wide setting, stored with the applet state (no localStorage):
// - "mode" (the default): white in light mode, black in dark mode;
// - "theme": the theme's own background colour.
// Docs applies it by overriding `--background` on its content pane, so everything inside that
// uses the theme background (the title, the editor, notices) follows it.

import { useEffect, useState } from "react";
import { createCtxStorage, type AppletCtx } from "@rightplace/applet-sdk/v2";
import { announceAppearance, followAppearance } from "./appearance-sync.js";

export type EditorBackground = "mode" | "theme";

export const EDITOR_BACKGROUND_KEY = "docs:editor-background";
export const DEFAULT_EDITOR_BACKGROUND: EditorBackground = "mode";
const EDITOR_BACKGROUND_CHANGED = "rp:docs-editor-background-changed";

export const EDITOR_BACKGROUND_LIGHT = "#ffffff";
export const EDITOR_BACKGROUND_DARK = "#000000";

export function parseEditorBackground(raw: unknown): EditorBackground {
  return raw === "theme" ? "theme" : DEFAULT_EDITOR_BACKGROUND;
}

/** The colour for the content pane; null keeps the theme background. */
export function editorBackgroundColor(mode: EditorBackground, isLight: boolean): string | null {
  if (mode === "theme") return null;
  return isLight ? EDITOR_BACKGROUND_LIGHT : EDITOR_BACKGROUND_DARK;
}

export function useEditorBackground(ctx: Pick<AppletCtx, "sdk">): EditorBackground {
  const [mode, setMode] = useState<EditorBackground>(DEFAULT_EDITOR_BACKGROUND);
  useEffect(() => {
    let current = true;
    let updated = false;
    const stop = followAppearance(ctx, EDITOR_BACKGROUND_CHANGED, (detail) => {
      updated = true;
      setMode(parseEditorBackground(detail));
    });
    void createCtxStorage(ctx as AppletCtx, {}).get(EDITOR_BACKGROUND_KEY).then((value) => {
      if (current && !updated) setMode(parseEditorBackground(value));
    }).catch(() => {});
    return () => {
      current = false;
      stop();
    };
  }, [ctx]);
  return mode;
}

export async function saveEditorBackground(ctx: Pick<AppletCtx, "sdk">, value: EditorBackground) {
  const mode = parseEditorBackground(value);
  await createCtxStorage(ctx as AppletCtx, {}).set(EDITOR_BACKGROUND_KEY, mode);
  announceAppearance(ctx, EDITOR_BACKGROUND_CHANGED, mode);
}
