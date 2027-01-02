// The code editor with the app's find bar in place of the editor's own find widget.
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import type { editor as Monaco } from "monaco-editor";
import { CodeEditor } from "@rightplace/code-editor";
import type { BlockHit } from "@rightplace/ui";
import { addFindStyle, FindBar, findInBlocks, firstFrom, markOf, useFindState, usePlaces } from "./find-state.js";

type Props = React.ComponentProps<typeof CodeEditor>;
/** The text is read again when typing rests this long. */
const REST_MS = 150;
const NO_LINES: { text: string }[] = [];

const rangeOf = (block: number, [from, to]: readonly [number, number]) => ({ startLineNumber: block + 1, startColumn: from + 1, endLineNumber: block + 1, endColumn: to + 1 });

export function FindableCodeEditor({ onMount, ...props }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const [editor, setEditor] = useState<Monaco.IStandaloneCodeEditor | null>(null);
  const [lines, setLines] = useState(NO_LINES);
  const [replacement, setReplacement] = useState("");
  const find = useFindState(box, editor !== null);
  const { open, query, options, setQuery } = find;

  useEffect(() => {
    if (!open || !editor) return;
    const read = () => setLines(editor.getModel()?.getLinesContent().map((text) => ({ text })) ?? NO_LINES);
    // What is selected is what is looked for. The editor keeps its selection to itself, so the shared find does not see it.
    const selected = editor.getSelection(), model = editor.getModel();
    const words = selected && model ? model.getValueInRange(selected).trim() : "";
    if (words && words.length <= 200 && !words.includes("\n")) setQuery(words);
    read();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const typed = editor.onDidChangeModelContent(() => { clearTimeout(timer); timer = setTimeout(read, REST_MS); });
    const other = editor.onDidChangeModel(read);
    return () => { clearTimeout(timer); typed.dispose(); other.dispose(); setLines(NO_LINES); };
  }, [open, editor, setQuery]);

  const hits = useMemo(() => (open ? findInBlocks(lines, query, options) : []), [open, lines, query, options]);
  const { now, bar } = usePlaces<BlockHit>(find, {
    hits,
    start: (all) => {
      const at = editor?.getSelection()?.getStartPosition();
      return firstFrom(all, (hit) => !at || hit.block + 1 > at.lineNumber || (hit.block + 1 === at.lineNumber && hit.parts[0][0] + 1 >= at.column));
    },
    same: (a, b) => a.block === b.block && a.parts[0][0] === b.parts[0][0],
    go: (hit) => {
      const range = rangeOf(hit.block, hit.parts[0]);
      editor?.setSelection(range);
      editor?.revealRangeInCenterIfOutsideViewport(range);
    },
    result: (hit) => ({ where: `Line ${hit.block + 1}`, text: lines[hit.block]?.text ?? "", parts: hit.parts, similar: hit.similar }),
  });

  useEffect(() => {
    if (!editor || hits.length === 0) return;
    addFindStyle();
    const drawn = editor.createDecorationsCollection(hits.flatMap((hit, index) => hit.parts.map((part) => ({
      range: rangeOf(hit.block, part), options: { inlineClassName: `docs-find-${markOf(hit, index === now)}` },
    }))));
    return () => drawn.clear();
  }, [editor, hits, now]);

  // After one was replaced: the next one behind it, also when the new words hold the old ones.
  const next = useRef<number | null>(null);
  useEffect(() => {
    const to = next.current;
    next.current = null;
    if (to !== null) bar.onPick?.(to);
  });
  const replaceOne = (hit: BlockHit) => {
    replace([hit]);
    const end = hit.parts[0][0] + replacement.length;
    const text = editor?.getModel()?.getLinesContent().map((line) => ({ text: line })) ?? NO_LINES;
    next.current = Math.max(0, findInBlocks(text, query, options).findIndex((one) => one.block > hit.block || (one.block === hit.block && one.parts[0][0] >= end)));
  };
  const replace = (which: readonly BlockHit[]) => {
    const model = editor?.getModel();
    // A place that is no longer what was found stays as it is.
    const edits = which.filter((hit) => !hit.similar && model && model.getLineContent(Math.min(hit.block + 1, model.getLineCount())) === lines[hit.block]?.text)
      .map((hit) => ({ range: rangeOf(hit.block, hit.parts[0]), text: replacement, forceMoveMarkers: true }));
    if (!editor || !model || edits.length === 0) return;
    editor.pushUndoStop();
    editor.executeEdits("docs-find", edits);
    editor.pushUndoStop();
    setLines(model.getLinesContent().map((text) => ({ text })));
  };

  // Before the editor hears of them: its own find widget has the same keys.
  const onKeyDownCapture = (event: KeyboardEvent) => {
    if (!(event.metaKey || event.ctrlKey) || (event.target as Element).closest(".comp-find-bar")) return;
    const key = event.key.toLowerCase();
    const finds = event.code === "KeyF" && !event.shiftKey;
    const replaces = key === "h" && event.ctrlKey && !/Mac/.test(navigator.platform);
    if (!finds && !replaces && key !== "g") return;
    event.preventDefault();
    event.stopPropagation();
    if (key === "g" && open) find.step.current(event.shiftKey ? -1 : 1);
    else find.show();
  };

  return (
    <div ref={box} className="comp-docs-code relative flex h-full min-h-0 w-full flex-col" onKeyDownCapture={FindBar ? onKeyDownCapture : undefined}>
      {open && FindBar && (
        <FindBar {...bar} replace={props.readOnly ? undefined : {
          value: replacement,
          onChange: setReplacement,
          onOne: () => {
            const hit = hits[now];
            if (!hit || hit.similar) find.step.current(1);
            else replaceOne(hit);
          },
          onAll: () => replace(hits),
          untouched: hits.filter((hit) => hit.similar).length,
        }} />
      )}
      <div className="comp-docs-code__editor min-h-0 flex-1">
        <CodeEditor {...props} onMount={(instance) => { setEditor(instance as Monaco.IStandaloneCodeEditor); onMount?.(instance); }} />
      </div>
    </div>
  );
}
