import { describe, expect, it } from "vitest";
import { EditorState, Text } from "@codemirror/state";
import { sectionBody } from "./headingFolds";

const doc = (s: string) => Text.of(s.split("\n"));
const body = (s: string, level: number) => {
  const d = doc(s);
  const r = sectionBody(d, { from: 0, lineEnd: d.line(1).to, level });
  return r ? d.sliceString(r.from, r.to) : null;
};

describe("sectionBody", () => {
  it("runs to the next heading of the same or a higher level", () => {
    expect(body("# A\n\nText\n\n## Sub\n\nMore\n\n# B\n\nOther", 1)).toBe("\nText\n\n## Sub\n\nMore");
    expect(body("## A\ntext\n### c\nx\n# B", 2)).toBe("text\n### c\nx");
  });
  it("is empty when the next heading follows at once", () => {
    expect(body("# A\n\n# B", 1)).toBeNull();
    expect(body("# A", 1)).toBeNull();
  });
  it("ignores headings inside fenced code and sees setext headings", () => {
    expect(body("# A\n```\n# not\n```\nB\n===\nz", 1)).toBe("```\n# not\n```");
  });
  it("loads in a state", () => {
    expect(EditorState.create({ doc: "# x" }).doc.lines).toBe(1);
  });
});
