// The inline title above a Markdown note (Obsidian design Step 1b). The title IS the file name
// (without .md): editing it renames the file, so characters that cannot be in a file name are
// refused while typing, with a short notice. Copied from DocsRenameInput (focus, Esc, trim, cancel
// when unchanged) and changed to filter keystrokes and pasted text and to show the notice.
// Rules and wording: lib/file-name.ts (the same rule the engine applies).
// A long title wraps onto more lines (a textarea that grows with its text); a line break is never
// part of a title: Enter renames, and a line break that arrives another way becomes a space.

import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from "react";
import { cleanPastedTitle, isRefusedTitleChar, nameProblemMessage } from "../lib/file-name.js";
import { isReadOnly, useReadOnly } from "../lib/read-only.js";

const NOTICE_MS = 3000;
export const REMOVED_CHARACTERS_NOTICE = "Removed characters that can't be in a title.";

const LINE_BREAKS = /[\r\n]+/g;

/** Grows the textarea to its wrapped text, so every line of the title shows. */
function fitHeight(el: HTMLTextAreaElement) {
  el.style.height = "auto";
  el.style.height = `${el.scrollHeight}px`;
}

/**
 * True when the caret is on the last wrapped line. Measured with a hidden copy holding the text up
 * to the end of the caret's word (a word that wraps moves as a whole): when that text is as tall as
 * the whole title, nothing after the caret starts a new line.
 */
function caretOnLastLine(el: HTMLTextAreaElement): boolean {
  const text = el.value;
  const caret = el.selectionEnd ?? text.length;
  const wordEnd = text.slice(caret).search(/\s/);
  const prefixEnd = wordEnd === -1 ? text.length : caret + wordEnd;
  if (prefixEnd >= text.length || !el.parentElement) return true;
  const mirror = el.cloneNode() as HTMLTextAreaElement;
  mirror.value = text.slice(0, prefixEnd);
  mirror.setAttribute("aria-hidden", "true");
  mirror.tabIndex = -1;
  Object.assign(mirror.style, {
    position: "absolute",
    visibility: "hidden",
    pointerEvents: "none",
    height: "auto",
    width: getComputedStyle(el).width,
  });
  el.parentElement.appendChild(mirror);
  const prefixHeight = mirror.scrollHeight;
  mirror.remove();
  return prefixHeight >= el.scrollHeight;
}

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
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const readOnly = useReadOnly();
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

  // The height follows the text, and the width (pane size, text size and line width settings).
  useLayoutEffect(() => {
    if (inputRef.current) fitHeight(inputRef.current);
  }, [value]);

  useEffect(() => {
    const input = inputRef.current;
    if (!input || typeof ResizeObserver === "undefined") return;
    let width = input.clientWidth;
    const observer = new ResizeObserver(() => {
      if (input.clientWidth === width) return;
      width = input.clientWidth;
      fitHeight(input);
    });
    observer.observe(input);
    return () => observer.disconnect();
  }, []);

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
      if (e.inputType === "insertLineBreak" || e.inputType === "insertParagraph") {
        e.preventDefault();
        return;
      }
      if (e.inputType === "insertCompositionText" || e.inputType === "insertFromPaste" || e.inputType === "insertFromDrop") return;
      const refused = e.data ? Array.from(e.data).find(isRefusedTitleChar) : undefined;
      if (refused === undefined) return;
      e.preventDefault();
      say(nameProblemMessage({ code: "forbidden_char", char: refused }));
    };
    input.addEventListener("beforeinput", onBeforeInput);
    return () => input.removeEventListener("beforeinput", onBeforeInput);
  }, [say]);

  const onPaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    if (readOnly) return;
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
    // Empty or unchanged: the previous name comes back. So it does when the role was lowered meanwhile.
    if (!next || next === title || isReadOnly()) {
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

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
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
    } else if (
      e.key === "ArrowDown" && onMoveToBody && !e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey
      && caretOnLastLine(e.currentTarget)
    ) {
      // From the title's last line only (above it, ArrowDown moves down a line in the title).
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
      className="comp-docs-inline-title shrink-0 px-4"
    >
      <textarea
        ref={inputRef}
        rows={1}
        readOnly={readOnly}
        value={value}
        aria-label="Title"
        onChange={(e) => setValue(e.target.value.replace(LINE_BREAKS, " "))}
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
