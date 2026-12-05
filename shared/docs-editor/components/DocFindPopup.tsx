// shared/docs-editor/components/DocFindPopup.tsx
//
// THE find/replace popup for every doc-type panel (Markdown, HTML, Docx,
// CSV, Excel, PDF). One floating surface, capability-driven: panels pass
// only the handlers their doc type supports and the popup renders exactly
// those controls.
//
//   navigation (prev/next + n/N counter)  — rendered when `onNext` is set
//   replace row (Replace / Replace all)   — rendered when a replace handler is set
//   match-case toggle                     — rendered when its handler is set
//
// Keyboard: Enter = next (or Replace all when the type has no navigation),
// Shift+Enter = previous, Esc = close. The find input autofocuses on mount;
// bump `focusNonce` to re-focus + select while already open (repeat ⌘F).

import { useEffect, useRef } from "react";
import { ChevronDown, ChevronUp, Search, X } from "lucide-react";

const INPUT_ATTRS = {
  autoComplete: "off",
  autoCorrect: "off",
  autoCapitalize: "off",
  spellCheck: false,
} as const;

export interface DocFindPopupProps {
  query: string;
  onQueryChange: (q: string) => void;
  onClose: () => void;
  /** Occurrence counter, shown as "current/total" when provided. */
  matches?: { current: number; total: number };
  onNext?: () => void;
  onPrev?: () => void;
  replaceValue?: string;
  onReplaceValueChange?: (v: string) => void;
  onReplaceOne?: () => void;
  onReplaceAll?: () => void;
  caseSensitive?: boolean;
  onCaseSensitiveChange?: (v: boolean) => void;
  busy?: boolean;
  /** One-line result note under the inputs (e.g. docx replace report). */
  status?: string | null;
  placeholder?: string;
  /** Bump to re-focus + select the find input while the popup is open. */
  focusNonce?: number;
  /** Positioning override — default anchors top-right of the nearest
   *  `position: relative` ancestor. */
  className?: string;
}

export default function DocFindPopup({
  query,
  onQueryChange,
  onClose,
  matches,
  onNext,
  onPrev,
  replaceValue,
  onReplaceValueChange,
  onReplaceOne,
  onReplaceAll,
  caseSensitive,
  onCaseSensitiveChange,
  busy,
  status,
  placeholder,
  focusNonce,
  className = "absolute right-3 top-2 z-20",
}: DocFindPopupProps) {
  const findRef = useRef<HTMLInputElement>(null);
  const hasNav = !!onNext;
  const hasReplace = !!onReplaceOne || !!onReplaceAll;

  useEffect(() => {
    findRef.current?.focus();
    findRef.current?.select();
  }, [focusNonce]);

  // Esc closes the popup from ANYWHERE while it's open — not just when a
  // popup input has focus. After a search the selection often moves into
  // the document (PDF text layer, grid cell, editor body), so a listener
  // scoped to the inputs would miss it. Bubble phase (not capture) so an
  // inner handler that owns Esc first — e.g. a cell editor cancelling an
  // edit — can stopPropagation and keep the popup open.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const iconBtn =
    "comp-doc-find__btn flex items-center justify-center w-6 h-6 rounded shrink-0 opacity-70 hover:opacity-100 hover:bg-foreground/[0.06] disabled:opacity-70 disabled:pointer-events-none";
  const textBtn =
    "comp-doc-find__action h-6 px-2 rounded shrink-0 opacity-70 hover:opacity-100 hover:bg-foreground/[0.06] disabled:opacity-70 disabled:pointer-events-none";

  // Esc is handled by the window listener above (works regardless of focus).
  const onFindKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter") {
      e.preventDefault();
      if (e.shiftKey && onPrev) onPrev();
      else if (onNext) onNext();
      else if (onReplaceAll) onReplaceAll();
    }
  };

  return (
    <div
      className={`comp-doc-find w-80 rounded-md border border-border bg-background shadow-md p-1.5 flex flex-col gap-1.5 ${className}`}
    >
      <div className="comp-doc-find__row flex items-center gap-1">
        <Search size={12} className="opacity-50 shrink-0 ml-1" />
        <input
          {...INPUT_ATTRS}
          ref={findRef}
          className="comp-doc-find__input flex-1 min-w-0 bg-transparent outline-none px-1 h-6"
          placeholder={placeholder ?? "Find"}
          value={query}
          onChange={(e) => onQueryChange(e.target.value)}
          onKeyDown={onFindKeyDown}
          autoFocus
        />
        {matches !== undefined && (
          <span className="comp-doc-find__count opacity-70 tabular-nums shrink-0 px-0.5">
            {matches.total ? `${matches.current}/${matches.total}` : "0/0"}
          </span>
        )}
        {onCaseSensitiveChange && (
          <button
            type="button"
            className={`${iconBtn} comp-doc-find__case ${caseSensitive ? "opacity-100 bg-foreground/[0.08]" : ""}`}
            onClick={() => onCaseSensitiveChange(!caseSensitive)}
            title="Match case"
          >
            <span className="font-medium leading-none">Aa</span>
          </button>
        )}
        {hasNav && (
          <>
            <button type="button" className={iconBtn} onClick={onPrev} disabled={busy} title="Previous (⇧⏎)">
              <ChevronUp size={14} />
            </button>
            <button type="button" className={iconBtn} onClick={onNext} disabled={busy} title="Next (⏎)">
              <ChevronDown size={14} />
            </button>
          </>
        )}
        <button type="button" className={iconBtn} onClick={onClose} title="Close (Esc)">
          <X size={14} />
        </button>
      </div>

      {hasReplace && (
        <div className="comp-doc-find__row flex items-center gap-1">
          <input
            {...INPUT_ATTRS}
            className="comp-doc-find__replace-input flex-1 min-w-0 bg-transparent outline-none px-1 h-6 border-t-[0.5px] border-transparent"
            placeholder="Replace with"
            value={replaceValue ?? ""}
            onChange={(e) => onReplaceValueChange?.(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                if (onReplaceOne) onReplaceOne();
                else onReplaceAll?.();
              }
            }}
          />
          {onReplaceOne && (
            <button
              type="button"
              className={textBtn}
              onClick={onReplaceOne}
              disabled={busy || !query}
              title="Replace current match"
            >
              Replace
            </button>
          )}
          {onReplaceAll && (
            <button
              type="button"
              className={`${textBtn} comp-doc-find__replace-all bg-foreground/[0.06]`}
              onClick={onReplaceAll}
              disabled={busy || !query}
              title="Replace all matches"
            >
              All
            </button>
          )}
        </div>
      )}

      {status && <div className="comp-doc-find__status opacity-70 px-1">{status}</div>}
    </div>
  );
}
