// URL links in Docs: normalize the address typed in the link dialog and replace the
// selected text with an inline Markdown link. Links are created only from the UI.

import { EditorSelection } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { linkAt, linkDestination, setLinkUrl } from "@rightplace/markdown-editor";

/** The address to store and open, or null when the input is not a usable url. Anything
 *  without http:// or https:// gets https:// assumed. */
export function normalizeLinkUrl(input: string): string | null {
  const value = input.trim();
  if (!value) return null;
  if (/^mailto:/i.test(value)) {
    try {
      return new URL(value).protocol === "mailto:" ? value : null;
    } catch {
      return null;
    }
  }
  if (/^https?:\/\//i.test(value)) {
    try {
      const { protocol } = new URL(value);
      return protocol === "http:" || protocol === "https:" ? value : null;
    } catch {
      return null;
    }
  }
  const candidate = value.startsWith("//") ? `https:${value}` : `https://${value}`;
  try {
    const { protocol } = new URL(candidate);
    return protocol === "http:" || protocol === "https:" ? candidate : null;
  } catch {
    return null;
  }
}

export function escapeLinkText(text: string): string {
  return text.replace(/\s+/g, " ").trim().replace(/([[\]])/g, "\\$1");
}

/** Replaces the selection with `[text](url)`, or updates the URL of the inline link it is in. */
export function insertUrlLink(view: EditorView, from: number, to: number, rawUrl: string): boolean {
  if (view.state.readOnly) return false;
  const url = normalizeLinkUrl(rawUrl);
  if (!url) return false;
  const state = view.state;
  const existing = linkAt(state, from);
  if (existing && from >= existing.textFrom && to <= existing.textTo) {
    const ok = setLinkUrl(view, existing.textFrom, url);
    if (ok) view.focus();
    return ok;
  }
  const text = escapeLinkText(state.sliceDoc(from, to));
  if (!text) return false;
  const insert = `[${text}](${linkDestination(url)})`;
  view.dispatch({
    changes: { from, to, insert },
    selection: EditorSelection.cursor(from + insert.length),
    userEvent: "input.link",
  });
  view.focus();
  return true;
}
