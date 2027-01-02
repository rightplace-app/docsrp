// The app's find bar over the Markdown editor's own search (LiveMarkdownEditorRef.search), with replace.
import { useEffect, useReducer, useRef, useState, type RefObject } from "react";
import type { LiveMarkdownEditorRef } from "@rightplace/markdown-editor";
import { FindBar, useFindState } from "./find-state.js";

/** The editor reads its text again when typing has rested for 200 ms, and a little more. */
const READ_AGAIN_MS = 260;

interface Props {
  editor: RefObject<LiveMarkdownEditorRef | null>;
  /** The part of the page the keys belong to. */
  root: RefObject<HTMLElement | null>;
  readOnly?: boolean;
  /** Opens the bar, for a button elsewhere. */
  showRef?: RefObject<() => void>;
}

/** Stands in a row of its own above the editor. Give it the file as `key`. */
export function MarkdownFind({ editor, root, readOnly = false, showRef }: Props) {
  const find = useFindState(root);
  const { open, query, options } = find;
  const [replacement, setReplacement] = useState("");
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  if (showRef) showRef.current = find.show;

  useEffect(() => {
    if (!open) return;
    editor.current?.search.set(query, "", options.matchCase, options.similar);
    redraw();
  }, [open, query, options, editor]);
  useEffect(() => {
    if (!open) return;
    return () => { editor.current?.search.clear(); };
  }, [open, editor]);
  const wasOpen = useRef(false);
  useEffect(() => {
    if (wasOpen.current && !open) editor.current?.focus();
    wasOpen.current = open;
  }, [open, editor]);
  // The places change with the text too.
  useEffect(() => {
    const text = editor.current?.view?.dom;
    if (!open || !text) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const observer = new MutationObserver(() => { clearTimeout(timer); timer = setTimeout(redraw, READ_AGAIN_MS); });
    observer.observe(text, { childList: true, characterData: true, subtree: true });
    return () => { clearTimeout(timer); observer.disconnect(); };
  }, [open, editor]);

  const act = (change: (search: LiveMarkdownEditorRef["search"]) => void) => {
    if (editor.current) change(editor.current.search);
    redraw();
  };
  const step = (by: 1 | -1) => act((search) => (by > 0 ? search.next() : search.prev()));
  find.step.current = step;
  const search = editor.current?.search;
  if (!open || !FindBar || !search) return null;
  const { current, total } = search.count();
  const { results, similar } = search.results();
  return (
    <FindBar
      placement="docked" placeholder="Find in document" focusKey={find.focusKey}
      query={query} onQueryChange={find.setQuery} options={options} onOptionsChange={find.setOptions}
      now={Math.max(0, current - 1)} total={total} results={results}
      onPick={(index) => act((one) => one.goTo(index))} onStep={step} onClose={find.close}
      replace={readOnly ? undefined : {
        value: replacement,
        onChange: setReplacement,
        onOne: () => act((one) => one.replaceOne(replacement)),
        onAll: () => act((one) => one.replaceAll(replacement)),
        untouched: similar,
      }}
    />
  );
}
