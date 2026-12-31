// Docs as a tool: one Markdown or HTML file of a Local Folder, edited and saved in its place. What
// belongs to a Docs Resource (the tree, links, tags, sync, publishing) is not here.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AppletCtx } from "@rightplace/applet-sdk/v2";
import { Button, useStatefulId } from "@rightplace/ui";
import { MarkdownFind } from "../docs-editor/find/MarkdownFind.js";
import { LiveMarkdownEditor, type LiveMarkdownEditorRef } from "@rightplace/markdown-editor";

import HtmlEditorPanel from "../docs-editor/HtmlEditorPanel";
import { splitFrontmatter } from "../docs-editor/lib/frontmatter";
import { createGuardedWriter, FileChangedError, FileUnavailableError } from "../docs-editor/lib/guarded-write";
import { matchLayout } from "../docs-editor/lib/layout";
import { setPictureSource } from "../host.js";
import { useSyncTabToFile } from "../lib/tab-file-sync";
import { methodErrorText } from "../lib/method-error";
import { sessionOfFile } from "./keep-file.js";
import { isToolFileGone, kindOfToolFile, picturePath, picturesOf, readToolFile, toolFileOf, toolPicture, writeToolFile, type ToolFile } from "./tool-file.js";

/** Pictures shown at most, so one file cannot fill the page's memory. */
const MOST_PICTURES = 60;
const SAVE_AFTER_MS = 800;

export default function DocsFileTool({ ctx }: { ctx: AppletCtx }) {
  // The hand-over is read once; the tab remembers its file for the next time it loads.
  const [file, setFile, ready] = useStatefulId<ToolFile | null>(`docs-tool:${ctx.resourceId ?? "_"}:file`, null);
  const [asked, setAsked] = useState(false);
  useEffect(() => {
    if (!ready || asked) return;
    let live = true;
    void Promise.resolve(ctx.sdk.workspaces?.takeSeed?.()).catch(() => null).then((seed) => {
      if (!live) return;
      const given = toolFileOf(seed);
      if (given) setFile(given);
      setAsked(true);
    });
    return () => { live = false; };
  }, [asked, ctx, ready, setFile]);
  // "Save as resource" makes a Docs of its own from this. An older RightPlace refuses it.
  useEffect(() => {
    if (asked) void ctx.sdk.workspaces?.keepSession?.(file ? sessionOfFile(file) : null).catch(() => {});
  }, [asked, ctx, file]);

  if (!asked) return null;
  if (!file) {
    return (
      <div className="comp-docs-tool comp-docs-tool--empty flex h-full flex-col items-center justify-center gap-2 bg-background p-6 text-center">
        <h2 className="comp-docs-tool__title text-lg font-medium">Open a file with Docs</h2>
        <p className="comp-docs-tool__note max-w-md opacity-70">
          In a Local Folder, right-click a Markdown or HTML file and choose Open with, then Docs.
        </p>
      </div>
    );
  }
  return kindOfToolFile(file.name) === "html" ? <HtmlFile key={file.path} ctx={ctx} file={file} /> : <MarkdownFile key={file.path} ctx={ctx} file={file} />;
}

function useWriter(file: ToolFile) {
  return useMemo(() => createGuardedWriter({
    write: (_path, text, expectedSha256) => writeToolFile(file, text, expectedSha256),
    read: () => readToolFile(file),
    isUnavailable: isToolFileGone,
  }), [file]);
}

function HtmlFile({ ctx, file }: { ctx: AppletCtx; file: ToolFile }) {
  const tab = useSyncTabToFile(ctx);
  const writer = useWriter(file);
  useEffect(() => { tab.onFileOpen(file.name, "html"); }, [file, tab]);
  // The page's own pictures come from the folder too.
  useEffect(() => setPictureSource((path) => toolPicture(file, path)), [file]);
  const [opening, setOpening] = useState(0);
  const [conflict, setConflict] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  // The panel also reads the styles and scripts the page names: only the file itself is what a save compares with.
  const read = useCallback(async (path: string) => {
    const text = await readToolFile(file, path);
    if (path === file.path) writer.noteRead(path, text);
    return text;
  }, [file, writer]);
  const write = useCallback(async (_path: string, _folder: string, text: string) => {
    try {
      await writer.write(file.path, text);
      setConflict(null);
      setFailed(null);
    } catch (error) {
      if (error instanceof FileChangedError) setConflict(text);
      else setFailed(error instanceof FileUnavailableError ? `${file.name} was moved or deleted. Your text is not saved.` : `${file.name} was not saved: ${methodErrorText(error)}`);
      throw error;
    }
  }, [file, writer]);
  const keepMine = async () => {
    if (conflict === null) return;
    try {
      writer.noteRead(file.path, await readToolFile(file));
      await write(file.path, file.folder, conflict);
      tab.onDirtyChange(false);
    } catch { /* `write` says it. */ }
  };
  return (
    <div className="comp-docs-tool comp-docs-tool--html flex h-full w-full flex-col bg-background">
      {conflict !== null && (
        <div role="alert" className="comp-docs-tool__problem flex shrink-0 items-center gap-2 border-b border-border px-3 py-1.5">
          <span className="min-w-0 flex-1 break-words">{file.name} was changed elsewhere. Your text is not saved yet.</span>
          <Button size="sm" variant="outline" onClick={() => { setConflict(null); tab.onDirtyChange(false); setOpening((n) => n + 1); }}>Use the file's</Button>
          <Button size="sm" variant="outline" onClick={() => void keepMine()}>Keep mine</Button>
        </div>
      )}
      {failed && <p role="alert" className="comp-docs-tool__problem shrink-0 border-b border-border px-3 py-1.5">{failed}</p>}
      <div className="comp-docs-tool__page relative min-h-0 flex-1">
        <HtmlEditorPanel key={opening} ctx={ctx} filePath={file.path} folderPath={file.folder} readFile={read} writeFile={write} onDirtyChange={tab.onDirtyChange} askScripts />
      </div>
    </div>
  );
}

type Problem = { kind: "changed" | "gone" | "failed"; text: string };

function MarkdownFile({ ctx, file }: { ctx: AppletCtx; file: ToolFile }) {
  const tab = useSyncTabToFile(ctx);
  const writer = useWriter(file);
  const [editor, setEditor] = useState<LiveMarkdownEditorRef | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const editorRef = useRef<LiveMarkdownEditorRef | null>(null);
  const attachEditor = useCallback((next: LiveMarkdownEditorRef | null) => { editorRef.current = next; setEditor(next); }, []);
  const [toolbar, setToolbar] = useState<HTMLDivElement | null>(null);
  const [pictures, setPictures] = useState<Record<string, string> | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  /** The file's text as last read or saved, and the part of it the editor does not see. */
  const saved = useRef("");
  const prefix = useRef("");
  const pending = useRef<string | null>(null);
  const problemRef = useRef<Problem | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const say = useCallback((next: Problem | null) => { problemRef.current = next; setProblem(next); }, []);

  const save = useCallback(async () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    const text = pending.current;
    // After a change elsewhere the person decides first.
    if (text === null || problemRef.current?.kind === "changed") return;
    if (text === saved.current) {
      pending.current = null;
      tab.onDirtyChange(false);
      return;
    }
    try {
      await writer.write(file.path, text);
      saved.current = text;
      if (pending.current === text) {
        pending.current = null;
        tab.onDirtyChange(false);
      }
      say(null);
    } catch (error) {
      if (error instanceof FileChangedError) say({ kind: "changed", text: `${file.name} was changed elsewhere. Your text is not saved yet.` });
      else if (error instanceof FileUnavailableError) say({ kind: "gone", text: `${file.name} was moved or deleted. Your text is not saved.` });
      else say({ kind: "failed", text: `${file.name} was not saved: ${methodErrorText(error)}` });
    }
  }, [file, say, tab, writer]);

  const show = useCallback((target: LiveMarkdownEditorRef, text: string) => {
    const parts = splitFrontmatter(text);
    prefix.current = parts.prefix;
    saved.current = text;
    pending.current = null;
    writer.noteRead(file.path, text);
    target.setContent(parts.body);
    tab.onDirtyChange(false);
  }, [file, tab, writer]);

  // Its pictures first: the editor asks for a picture's address while it draws.
  const loaded = useRef<string | null>(null);
  useEffect(() => {
    let live = true;
    tab.onFileOpen(file.name, "md");
    void readToolFile(file).then(async (text) => {
      const found: Record<string, string> = {};
      await Promise.all(picturesOf(text).slice(0, MOST_PICTURES).map(async (source) => {
        const path = picturePath(file, source);
        if (path) await toolPicture(file, path).then((address) => { found[path] = address; }, () => {});
      }));
      if (!live) return;
      loaded.current = text;
      setPictures(found);
    }).catch((error) => { if (live) setFailed(isToolFileGone(error) ? `${file.name} was moved or deleted.` : `${file.name} could not be opened: ${methodErrorText(error)}`); });
    return () => { live = false; };
  }, [file, tab]);
  useEffect(() => {
    if (editor && loaded.current !== null) {
      show(editor, loaded.current);
      loaded.current = null;
    }
  }, [editor, show]);

  // What another program or an agent writes shows here, unless there is text of the person's own.
  useEffect(() => {
    if (!editor) return;
    const look = async () => {
      if (document.hidden || pending.current !== null || problemRef.current) return;
      const text = await readToolFile(file).catch(() => null);
      if (text !== null && pending.current === null && text !== saved.current) show(editor, text);
    };
    const every = window.setInterval(() => void look(), 4000);
    return () => window.clearInterval(every);
  }, [editor, file, show]);

  // Leaving the tab saves what is typed.
  useEffect(() => {
    const leave = () => { if (document.hidden) void save(); };
    document.addEventListener("visibilitychange", leave);
    window.addEventListener("pagehide", leave);
    return () => {
      document.removeEventListener("visibilitychange", leave);
      window.removeEventListener("pagehide", leave);
      void save();
    };
  }, [save]);

  const change = useCallback((body: string) => {
    // The file keeps its own line endings and its last line.
    const text = prefix.current + matchLayout(body, saved.current.slice(prefix.current.length));
    if (text === saved.current) {
      pending.current = null;
      tab.onDirtyChange(false);
      return;
    }
    pending.current = text;
    tab.onDirtyChange(true);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void save(), SAVE_AFTER_MS);
  }, [save, tab]);

  const reload = async () => {
    if (!editor) return;
    try {
      show(editor, await readToolFile(file));
      say(null);
    } catch (error) {
      say({ kind: "failed", text: `${file.name} could not be read: ${methodErrorText(error)}` });
    }
  };
  const keepMine = async () => {
    try {
      writer.noteRead(file.path, await readToolFile(file));
      say(null);
      await save();
    } catch (error) {
      say({ kind: "failed", text: `${file.name} was not saved: ${methodErrorText(error)}` });
    }
  };

  if (failed) return <p role="alert" className="comp-docs-tool__failed p-4 opacity-70">{failed}</p>;
  return (
    <div
      ref={root}
      className="comp-docs-tool comp-docs-tool--markdown flex h-full w-full flex-col bg-background"
      onKeyDown={(event) => {
        if (event.key.toLowerCase() === "s" && (event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey) {
          event.preventDefault();
          void save();
        }
      }}
    >
      <div ref={setToolbar} className="comp-docs-tool__toolbar shrink-0 empty:hidden" />
      {problem && (
        <div role="alert" className="comp-docs-tool__problem flex shrink-0 items-center gap-2 border-b border-border px-3 py-1.5">
          <span className="min-w-0 flex-1 break-words">{problem.text}</span>
          {problem.kind === "changed" && <Button size="sm" variant="outline" onClick={() => void reload()}>Use the file's</Button>}
          {problem.kind === "changed" && <Button size="sm" variant="outline" onClick={() => void keepMine()}>Keep mine</Button>}
          {problem.kind === "failed" && <Button size="sm" variant="outline" onClick={() => void save()}>Try again</Button>}
        </div>
      )}
      <MarkdownFind editor={editorRef} root={root} />
      <div className="comp-docs-tool__text relative min-h-0 flex-1">
        {pictures === null ? <p className="comp-docs-tool__loading p-4 opacity-70">Opening {file.name}…</p> : (
          <LiveMarkdownEditor
            ref={attachEditor}
            className="absolute inset-0"
            toolbarContainer={toolbar}
            stateId={`docs-tool:${file.path}`}
            onChange={change}
            resolveImageSrc={(source) => {
              if (/^(data:|https?:)/i.test(source)) return source;
              const path = picturePath(file, source);
              return (path && pictures[path]) || "";
            }}
            onOpenLink={(url) => { if (/^(https?|mailto):/i.test(url)) void ctx.sdk.openExternal?.(url); }}
          />
        )}
      </div>
    </div>
  );
}
