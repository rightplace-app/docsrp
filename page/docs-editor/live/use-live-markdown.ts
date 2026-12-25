import { useEffect, useState } from "react";
import type { AppletCtx } from "@rightplace/applet-sdk/v2";
// Namespace import: an older RightPlace has no Collaboration UI; nothing is drawn there.
import * as RPUI from "@rightplace/ui";
import { createLiveMarkdown } from "./markdown-live.js";
import { useLiveFile } from "./use-live-file.js";

/** The live editor's extension for the page, and which note it is about. */
export function useLiveMarkdown() {
  const [markdown] = useState(() => {
    const collab = (RPUI as { collaboration?: typeof RPUI.collaboration }).collaboration;
    return createLiveMarkdown({ ensureStyles: collab?.ensureCollabStyles, idleAfterMs: collab?.IDLE_AFTER_MS });
  });
  return {
    extension: markdown.extension,
    /** A hook: call it once in every render. */
    useFile(ctx: AppletCtx, relativePath: string | null) {
      const live = useLiveFile(ctx, relativePath);
      useEffect(() => {
        markdown.attach(live);
        return () => markdown.attach(null);
      }, [live]);
    },
  };
}
