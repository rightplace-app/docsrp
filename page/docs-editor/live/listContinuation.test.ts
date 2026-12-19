// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { EditorSelection, EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { insertListContinuation } from "./LiveMarkdownEditor";
import { livePreview } from "./livePreview";

function makeView(doc: string, anchor: number) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const view = new EditorView({
    state: EditorState.create({
      doc,
      selection: EditorSelection.cursor(anchor),
      extensions: [markdown({ base: markdownLanguage }), livePreview()],
    }),
    parent: host,
  });
  return { view, destroy: () => { view.destroy(); host.remove(); } };
}

describe("list and task continuation & alignment", () => {
  it("Shift+Enter inside a task item inserts an aligned continuation line at the same depth", () => {
    const doc = "- [ ] alpha\n  - [ ] beta";
    const { view, destroy } = makeView(doc, 11);
    try {
      expect(insertListContinuation(view)).toBe(true);
      expect(view.state.sliceDoc()).toBe("- [ ] alpha\n  \n  - [ ] beta");
      expect(view.state.selection.main.head).toBe(14);
    } finally {
      destroy();
    }

    const { view: nested, destroy: destroyNested } = makeView(doc, doc.length);
    try {
      expect(insertListContinuation(nested)).toBe(true);
      expect(nested.state.sliceDoc()).toBe("- [ ] alpha\n  - [ ] beta\n    ");
      expect(nested.state.selection.main.head).toBe(nested.state.doc.length);
    } finally {
      destroyNested();
    }
  });

  it("applies hanging-indent classes and --rp-list-level to tasks, sub-tasks, and continuation lines", () => {
    const doc = "- [ ] top\n  cont\n  - [ ] sub\n    sub-cont";
    const { view, destroy } = makeView(doc, 0);
    try {
      const lines = Array.from(view.contentDOM.querySelectorAll<HTMLElement>(".cm-line"));
      expect(lines[0].classList.contains("cm-rp-task-line")).toBe(true);
      expect(lines[0].style.getPropertyValue("--rp-list-level").trim()).toBe("0");
      expect(lines[1].classList.contains("cm-rp-task-cont")).toBe(true);
      expect(lines[1].style.getPropertyValue("--rp-list-level").trim()).toBe("0");
      expect(lines[2].classList.contains("cm-rp-task-line")).toBe(true);
      expect(lines[2].style.getPropertyValue("--rp-list-level").trim()).toBe("1");
      expect(lines[3].classList.contains("cm-rp-task-cont")).toBe(true);
      expect(lines[3].style.getPropertyValue("--rp-list-level").trim()).toBe("1");
    } finally {
      destroy();
    }
  });
});
