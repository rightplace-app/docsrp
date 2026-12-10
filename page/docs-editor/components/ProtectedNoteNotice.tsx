import type { editor } from "monaco-editor";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { CodeEditor } from "@rightplace/code-editor";
import { PROTECTED_NOTE_STRINGS } from "../lib/protected-note-strings.js";

interface Props {
  text: string;
  line: number | null;
  onChange: (value: string) => void;
}

/** Keep one editable source model mounted while the user repairs a note. */
export default function ProtectedNoteNotice({ text, line, onChange }: Props) {
  const [view, setView] = useState<editor.IStandaloneCodeEditor | null>(null);
  useEffect(() => {
    if (!view || line === null) return;
    const decoration = view.createDecorationsCollection([{
      range: { startLineNumber: line, startColumn: 1, endLineNumber: line, endColumn: 1 },
      options: { isWholeLine: true, className: "comp-docs-protected-note__line" },
    }]);
    return () => decoration.clear();
  }, [view, line]);

  // Apply Monaco's changes to the original lines, preserving their endings and the BOM.
  const current = useRef({ text, onChange });
  const modelText = text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  useLayoutEffect(() => {
    current.current = { text, onChange };
    if (view && view.getValue() !== modelText) view.setValue(modelText);
  }, [view, text, modelText, onChange]);
  useEffect(() => {
    if (!view) return;
    const listener = view.onDidChangeModelContent((event) => {
      const raw = current.current.text;
      const bom = raw.startsWith("\uFEFF") ? "\uFEFF" : "";
      const body = raw.slice(bom.length);
      if (view.getValue() === body.replace(/\r\n?/g, "\n")) return;
      const starts = [0];
      for (const match of body.matchAll(/\r\n?|\n/g)) starts.push(match.index! + match[0].length);
      const eol = body.match(/\r\n?|\n/)?.[0] ?? "\n";
      let next = body;
      // Monaco orders this transaction's edits from the end of the pre-edit model to the start.
      for (const { range, text: inserted } of event.changes) {
        const from = starts[range.startLineNumber - 1] + range.startColumn - 1;
        const to = starts[range.endLineNumber - 1] + range.endColumn - 1;
        next = next.slice(0, from) + inserted.replace(/\r\n?|\n/g, eol) + next.slice(to);
      }
      current.current.text = bom + next;
      current.current.onChange(current.current.text);
    });
    return () => listener.dispose();
  }, [view]);

  return (
    <div className="comp-docs-protected-note flex flex-1 flex-col min-h-0">
      {line !== null && (
        <div role="status" className="comp-docs-protected-note__notice flex items-center gap-2 border-b border-border px-3 py-1">
          <span className="comp-docs-protected-note__title">{PROTECTED_NOTE_STRINGS.title}</span>
          <button className="comp-docs-protected-note__location underline" type="button" onClick={() => {
            view?.setPosition({ lineNumber: line, column: 1 });
            view?.revealLineInCenter(line);
            view?.focus();
          }}>{PROTECTED_NOTE_STRINGS.line(line)}</button>
        </div>
      )}
      <div className="comp-docs-protected-note__source flex-1 min-h-0">
        <CodeEditor defaultValue={modelText} language="markdown" wordWrap="on" minimap={false} tabSize={2}
          onMount={(instance) => setView(instance as editor.IStandaloneCodeEditor)} />
      </div>
    </div>
  );
}
