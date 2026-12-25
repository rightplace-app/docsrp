import { useEffect, useMemo, useRef, useState } from "react";
import type { AppletCtx } from "@rightplace/applet-sdk/v2";
// Namespace import: an older RightPlace has no Collaboration UI; nothing is drawn there.
import * as RPUI from "@rightplace/ui";
import { createLiveMarkdown } from "./markdown-live.js";
import { createNoteBinding, type NoteBindingHost } from "./note-binding.js";
import { SharedNotes, type SharedNotesHost } from "./shared-notes.js";
import { useLiveFile } from "./use-live-file.js";

export type LiveNoteHost = SharedNotesHost & NoteBindingHost;

/** The live editor's extension for the page, which note it is about, and the note as it is shared. */
export function useLiveMarkdown() {
  const host = useRef<LiveNoteHost | null>(null);
  const [parts] = useState(() => {
    const collab = (RPUI as { collaboration?: typeof RPUI.collaboration }).collaboration;
    const markdown = createLiveMarkdown({ ensureStyles: collab?.ensureCollabStyles, idleAfterMs: collab?.IDLE_AFTER_MS });
    const binding = createNoteBinding({ prefix: () => host.current?.prefix() ?? "", setPrefix: (prefix) => host.current?.setPrefix(prefix) });
    const notes = new SharedNotes(binding, {
      text: () => host.current?.text() ?? null,
      canWrite: () => host.current?.canWrite() ?? false,
      write: async (path, text) => host.current?.write(path, text) ?? "failed",
      readAgain: (path) => host.current?.readAgain(path),
      onState: (path) => host.current?.onState(path),
      onHeld: (path) => host.current?.onHeld(path),
      reload: (path) => host.current?.reload(path),
    });
    return { markdown, notes, extension: [markdown.extension, binding.extension] };
  });
  const { markdown, notes, extension } = parts;
  return useMemo(() => ({
    extension,
    notes,
    /** Set in every render. */
    host,
    /** A hook: call it once in every render. `path`: the note's file; `shared`: its text may be shared. */
    useFile(ctx: AppletCtx, relativePath: string | null, path: string | null, canWrite: boolean) {
      const live = useLiveFile(ctx, relativePath);
      useEffect(() => {
        markdown.attach(live);
        return () => markdown.attach(null);
      }, [live]);
      useEffect(() => {
        notes.attach(live, live ? path : null);
      }, [live, path]);
      useEffect(() => () => notes.attach(null, null), []);
      useEffect(() => { notes.setCanWrite(canWrite); }, [canWrite]);
    },
  }), [extension, markdown, notes]);
}
