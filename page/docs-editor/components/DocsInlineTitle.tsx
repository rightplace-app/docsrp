// The inline title above a Markdown note (Obsidian design Step 1b). The title IS the file name
// (without .md): editing it renames the file, so characters that cannot be in a file name are
// refused while typing, with a short notice. Copied from DocsRenameInput (focus, Esc, trim, cancel
// when unchanged) and changed to filter keystrokes and pasted text and to show the notice.
// Rules and wording: lib/file-name.ts (the same rule the engine applies).

import { useCallback, useEffect, useImperativeHandle, useRef, useState, type Ref } from "react";
import { cleanPastedTitle, isRefusedTitleChar, nameProblemMessage } from "../lib/file-name.js";

const NOTICE_MS = 3000;
export const REMOVED_CHARACTERS_NOTICE = "Removed characters that can't be in a title.";

export type TitleCommitResult = { ok: true } | { ok: false; message: string };

export interface DocsInlineTitleHandle {
  /** Puts the caret at the end of the title (ArrowUp from the note's first line). */
  focus(): void;
}

interface Props {
  /** The current title: the file name without its extension. */
  title: string;
  /** Rename the file to this title (already trimmed). */
  onCommit: (title: string) => Promise<TitleCommitResult>;
  /** Move the caret into the note (Enter after the rename, or ArrowDown). */
  onMoveToBody?: () => void;
  ref?: Ref<DocsInlineTitleHandle>;
}

export default function DocsInlineTitle({ title, onCommit, onMoveToBody, ref }: Props) {
  const inputRef = useRef<HTMLInputElement>(null);
  useImperativeHandle(ref, () => ({
    focus: () => {
      const input = inputRef.current;
      if (!input) return;
      input.focus();
      const end = input.value.length;
      input.setSelectionRange(end, end);
    },
  }), []);
  const [value, setValue] = useState(title);
  const [notice, setNotice] = useState("");
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const done = useRef(false);

  const say = useCallback((message: string) => {
    if (noticeTimer.current) clearTimeout(noticeTimer.current);
    setNotice(message);
    noticeTimer.current = message ? setTimeout(() => setNotice(""), NOTICE_MS) : null;
  }, []);

  useEffect(() => () => {
    if (noticeTimer.current) clearTimeout(noticeTimer.current);
  }, []);

  // A rename, or another note, changes the title from outside.
  useEffect(() => {
    setValue(title);
    done.current = false;
  }, [title]);

  // Refuse a forbidden character before it enters the title (a native event: the typed text is
  // known and the insertion can be cancelled; IME composition is checked when it is committed).
  useEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    const onBeforeInput = (event: Event) => {
      const e = event as InputEvent;
      if (e.inputType === "insertCompositionText" || e.inputType === "insertFromPaste" || e.inputType === "insertFromDrop") return;
      const refused = e.data ? Array.from(e.data).find(isRefusedTitleChar) : undefined;
      if (refused === undefined) return;
      e.preventDefault();
      say(nameProblemMessage({ code: "forbidden_char", char: refused }));
    };
    input.addEventListener("beforeinput", onBeforeInput);
    return () => input.removeEventListener("beforeinput", onBeforeInput);
  }, [say]);

  const onPaste = (e: React.ClipboardEvent<HTMLInputElement>) => {
    const text = e.clipboardData.getData("text");
    e.preventDefault();
    const { clean, removed } = cleanPastedTitle(text);
    const input = e.currentTarget;
    const start = input.selectionStart ?? value.length;
    const end = input.selectionEnd ?? value.length;
    setValue(value.slice(0, start) + clean + value.slice(end));
    if (removed) say(REMOVED_CHARACTERS_NOTICE);
  };

  const restore = useCallback(() => {
    setValue(title);
  }, [title]);

  const commit = useCallback(async () => {
    if (done.current) return;
    const next = value.trim();
    // Empty or unchanged: the previous name comes back.
    if (!next || next === title) {
      restore();
      if (!next) say(nameProblemMessage({ code: "empty" }));
      return;
    }
    done.current = true;
    const result = await onCommit(next);
    if (!result.ok) {
      done.current = false;
      restore();
      say(result.message);
    }
  }, [value, title, onCommit, restore, say]);

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    // An IME (Korean, Japanese, ...) uses Enter and the arrows to finish composing.
    if (e.nativeEvent.isComposing) {
      e.stopPropagation();
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      e.stopPropagation();
      void commit().then(() => {
        if (onMoveToBody) onMoveToBody();
        else inputRef.current?.blur();
      });
    } else if (e.key === "ArrowDown" && onMoveToBody && !e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey) {
      // Leaving the title blurs it, which commits the rename.
      e.preventDefault();
      e.stopPropagation();
      onMoveToBody();
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      done.current = true;
      restore();
      inputRef.current?.blur();
      done.current = false;
    } else if (!((e.metaKey || e.ctrlKey) && e.key === "a")) {
      e.stopPropagation();
    }
  };

  return (
    <div
      className="comp-docs-inline-title shrink-0 px-4 pt-3"
    >
      <input
        ref={inputRef}
        type="text"
        value={value}
        aria-label="Title"
        onChange={(e) => setValue(e.target.value)}
        onPaste={onPaste}
        onKeyDown={onKeyDown}
        onBlur={() => void commit()}
        className="comp-docs-inline-title__input w-full min-w-0 bg-transparent font-bold text-foreground outline-none"
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="off"
        spellCheck={false}
      />
      <div className="comp-docs-inline-title__notice min-h-[1.5em] opacity-70" role="status">{notice}</div>
    </div>
  );
}
