// Atoms the editor publishes to. Host's right-sidebar widgets used to read
// these (DocsHeadingsWidget / outline panel); inside the bundle only the
// editor sets them. Kept so `DocsEditorPanel` can stay close to its
// pre-port shape; future host integration can mirror these atoms via
// `ctx.events.emit("docs.outline.changed", ...)`.

import { atom } from "jotai";

export interface DocHeading {
  id: string;
  level: number;
  text: string;
  pos: number;
}

export const docHeadingsAtom = atom<DocHeading[]>([]);
export const docEditorFocusAtom = atom<((pos: number) => void) | null>(null);
export const docFolderPathAtom = atom<string | null>(null);
