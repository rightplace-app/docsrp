// The Docs tree's inline rename input. Copied from the shared navigator's
// TreeNode rename input (packages/file-navigator/src/components/TreeNode.tsx)
// and changed to start from the name without the hidden extension
// (lib/docs-nav.ts renamedEntryName adds it back). Docs renders it itself
// because the navigator comes from Core at runtime (`@rp/external`), so its
// own opt-in `renameText` only takes effect with a newer Core UI.

import { useCallback, useEffect, useRef, useState } from "react";

interface Props {
  /** The text the rename starts with (the name as the tree shows it). */
  initial: string;
  onConfirm: (name: string) => void;
  onCancel: () => void;
}

export default function DocsRenameInput({ initial, onConfirm, onCancel }: Props) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [value, setValue] = useState(initial);
  const done = useRef(false);

  useEffect(() => {
    setValue(initial);
    done.current = false;
    requestAnimationFrame(() => {
      const input = inputRef.current;
      if (!input) return;
      input.focus();
      input.select();
    });
  }, [initial]);

  const confirm = useCallback(() => {
    if (done.current) return;
    done.current = true;
    const name = value.trim();
    if (name && name !== initial) onConfirm(name);
    else onCancel();
  }, [value, initial, onConfirm, onCancel]);

  const onKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === "Enter") {
        e.stopPropagation();
        e.preventDefault();
        confirm();
      } else if (e.key === "Escape") {
        e.stopPropagation();
        e.preventDefault();
        done.current = true;
        onCancel();
      } else if ((e.metaKey || e.ctrlKey) && e.key === "a") {
        // Let Cmd+A bubble to the global handler for select-all
      } else {
        e.stopPropagation();
      }
    },
    [confirm, onCancel],
  );

  const stop = (e: React.SyntheticEvent) => e.stopPropagation();
  return (
    <input
      ref={inputRef}
      type="text"
      value={value}
      onChange={(e) => setValue(e.target.value)}
      onKeyDown={onKeyDown}
      onBlur={confirm}
      onClick={stop}
      onMouseDown={stop}
      onDoubleClick={stop}
      className="comp-docs-nav__rename-input comp-tree-node__rename-input -mx-0.5 w-[calc(100%+0.25rem)] min-w-0 flex-1 rounded-sm bg-foreground/[0.06] px-0.5 py-px leading-[inherit] text-foreground outline-none focus:bg-foreground/[0.10]"
      autoComplete="off"
      autoCorrect="off"
      autoCapitalize="off"
      spellCheck={false}
    />
  );
}
