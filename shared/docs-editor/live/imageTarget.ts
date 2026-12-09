// Where an image chosen later (native drop, stock picker, media library) is inserted: the open
// document and the selection at the moment the work started. Insertion happens only while that
// document is still the one shown.

import type { LiveMarkdownEditorRef } from "./LiveMarkdownEditor.js";

export interface ImageInserter {
  /** Inserts `![alt](src)` at the captured selection; false when the editor is gone. */
  insertImage(src: string, alt?: string): boolean;
}

export interface EditorImageTarget {
  editor: ImageInserter | null;
  isCurrent(): boolean;
}

export function captureLiveImageTarget(
  editorRef: { current: LiveMarkdownEditorRef | null },
  isOwnerCurrent: () => boolean,
): EditorImageTarget {
  const editor = editorRef.current;
  if (!editor?.view) return { editor: null, isCurrent: () => false };
  const isDocumentCurrent = editor.captureDocumentGuard();
  const { from, to } = editor.view.state.selection.main;
  const isCurrent = () => Boolean(isOwnerCurrent() && isDocumentCurrent() && editorRef.current === editor && editor.view
    && !editor.view.state.readOnly);
  return {
    editor: {
      insertImage(src, alt = "") {
        if (!isCurrent()) return false;
        editor.insertImageAt({ from, to }, src, alt);
        return true;
      },
    },
    isCurrent,
  };
}

export type NativeImageDropResult = "inserted" | "changed" | "cancelled" | "partial";

/** Copy a native image drop into the media folder and insert it while its document is shown. */
export async function insertNativeImageDrop({
  target,
  paths,
  root,
  mediaDir,
  isCancelled,
  createFolder,
  copyFiles,
  imageSrc,
}: {
  target: EditorImageTarget;
  paths: string[];
  root: string;
  mediaDir: string;
  isCancelled: () => boolean;
  createFolder: (path: string, basePath: string) => Promise<void>;
  copyFiles: (paths: string[], destination: string, basePath: string) => Promise<string[]>;
  imageSrc: (copiedPath: string) => string;
}): Promise<NativeImageDropResult> {
  const stopped = (): NativeImageDropResult | null => {
    if (isCancelled()) return "cancelled";
    if (!target.isCurrent()) return "changed";
    return null;
  };
  let result = stopped();
  if (result) return result;
  try { await createFolder(mediaDir, root); } catch { /* The folder may already exist. */ }
  result = stopped();
  if (result) return result;
  const copied = await copyFiles(paths, mediaDir, root);
  result = stopped();
  if (result) return result;
  if (!target.editor) return "changed";
  for (const path of copied) {
    if (!target.editor.insertImage(imageSrc(path))) return "partial";
  }
  return "inserted";
}
