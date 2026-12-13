// The Docs content width for an editor wrapper: loads the applet-wide setting and follows a change
// made on the Appearance page (lib/appearance-sync.ts) without reopening the note.

import { useEffect, useState } from "react";
import type { AppletCtx } from "@rightplace/applet-sdk/v2";
import { followAppearance } from "./appearance-sync.js";
import { CONTENT_WIDTH_CHANGED, DEFAULT_CONTENT_WIDTH_EM, clampContentWidth, loadContentWidth } from "./content-width.js";

export function useContentWidth(ctx: Pick<AppletCtx, "sdk">): number {
  const [width, setWidth] = useState(DEFAULT_CONTENT_WIDTH_EM);
  useEffect(() => {
    let live = true;
    void loadContentWidth(ctx).then((value) => live && setWidth(value));
    const stop = followAppearance(ctx, CONTENT_WIDTH_CHANGED, (detail) => {
      const next = (detail as { width?: unknown } | null)?.width;
      if (typeof next === "number") setWidth(clampContentWidth(next));
    });
    return () => {
      live = false;
      stop();
    };
  }, [ctx]);
  return width;
}
