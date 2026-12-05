// The Docs content width for an editor wrapper: loads the applet-wide setting and follows a change
// made on the Appearance page (window event) without reopening the note.

import { useEffect, useState } from "react";
import type { AppletCtx } from "@rightplace/applet-sdk/v2";
import { CONTENT_WIDTH_CHANGED, DEFAULT_CONTENT_WIDTH_EM, clampContentWidth, loadContentWidth } from "./content-width.js";

export function useContentWidth(ctx: Pick<AppletCtx, "sdk">): number {
  const [width, setWidth] = useState(DEFAULT_CONTENT_WIDTH_EM);
  useEffect(() => {
    let live = true;
    void loadContentWidth(ctx).then((value) => live && setWidth(value));
    const onChange = (event: Event) => {
      const next = (event as CustomEvent<{ width?: number }>).detail?.width;
      if (typeof next === "number") setWidth(clampContentWidth(next));
    };
    window.addEventListener(CONTENT_WIDTH_CHANGED, onChange);
    return () => {
      live = false;
      window.removeEventListener(CONTENT_WIDTH_CHANGED, onChange);
    };
  }, [ctx]);
  return width;
}
