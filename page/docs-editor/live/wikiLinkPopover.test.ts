// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { livePreview } from "./livePreview";
import { setWikiLinkDest, unlinkWikiLink, wikiLinkAt } from "./wikiLinkPopover";

function makeView(doc: string) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const view = new EditorView({
    state: EditorState.create({ doc, extensions: [markdown({ base: markdownLanguage }), livePreview()] }),
    parent: host,
  });
  return { view, destroy: () => { view.destroy(); host.remove(); } };
}

describe("doc link (wiki link) handling", () => {
  it("reads target, anchor and alias with spaces intact", () => {
    const state = EditorState.create({ doc: "see [[Notes/Plan#Steps|the plan with spaces]] now" });
    const link = wikiLinkAt(state, 12)!;
    expect(link.dest).toBe("Notes/Plan#Steps");
    expect(link.target).toBe("Notes/Plan");
    expect(link.anchor).toBe("Steps");
    expect(link.alias).toBe("the plan with spaces");
    expect(state.sliceDoc(link.displayFrom, link.displayTo)).toBe("the plan with spaces");
  });

  it("shows a doc link as underlined link text with its spaces, without brackets", () => {
    const { view, destroy } = makeView("see [[Notes/Plan|the plan with spaces]] now");
    try {
      const shown = view.contentDOM.textContent ?? "";
      expect(shown).toContain("the plan with spaces");
      expect(shown).not.toContain("[[");
      const link = view.contentDOM.querySelector<HTMLElement>(".cm-rp-wiki");
      expect(link?.textContent).toBe("the plan with spaces");
      expect(link?.closest(".cm-rp-nolink")).toBeNull();
    } finally {
      destroy();
    }
  });

  it("keeps the brackets hidden while the caret is inside the link", () => {
    const { view, destroy } = makeView("[[Notes/Plan|the plan]]");
    try {
      view.dispatch({ selection: { anchor: 5 } });
      expect(view.contentDOM.textContent).toContain("the plan");
      expect(view.contentDOM.textContent).not.toContain("[[");
    } finally {
      destroy();
    }
  });

  it("edits the target and keeps the alias and spaces", () => {
    const doc = "see [[Old|my note label]] now";
    const { view, destroy } = makeView(doc);
    try {
      expect(setWikiLinkDest(view, 8, "New/Note#Part")).toBe(true);
      expect(view.state.sliceDoc()).toBe("see [[New/Note#Part|my note label]] now");
    } finally {
      destroy();
    }
  });

  it("breaks the link and keeps its shown text", () => {
    const doc = "see [[Notes/Plan|the plan with spaces]] now";
    const { view, destroy } = makeView(doc);
    try {
      expect(unlinkWikiLink(view, 10)).toBe(true);
      expect(view.state.sliceDoc()).toBe("see the plan with spaces now");
    } finally {
      destroy();
    }
  });
});
