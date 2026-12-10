import { expect, it } from "vitest";
import { appendRelated, planLinks } from "./related.js";

const graph = {
  nodes: ["A.md", "B.md", "folder/C.md"].map(id => ({ id, name: id })),
  links: [{ from: "A.md", to: "B.md", references: 1, embeds: 0 }],
};

it("adds only missing directions from the current note to the selection", () => {
  const ids = ["B.md", "folder/C.md", "A.md", "B.md"];
  expect([...planLinks(graph, "A.md", ids, "to")]).toEqual([["A.md", ["folder/C"]]]);
  expect([...planLinks(graph, "A.md", ids, "from")]).toEqual([["B.md", ["A"]], ["folder/C.md", ["A"]]]);
  expect([...planLinks(graph, "A.md", ids, "both")]).toEqual([
    ["B.md", ["A"]], ["A.md", ["folder/C"]], ["folder/C.md", ["A"]],
  ]);
});

it("preserves metadata, fenced examples and existing line endings", () => {
  const text = "---\r\ntitle: Test\r\n---\r\n~~~\r\n## Related\r\n~~~\r\n";
  const linked = appendRelated(text, ["B"]);
  expect(linked).toBe(text + "\r\n## Related\r\n- [[B]]\r\n");
  expect(appendRelated(linked, ["C"])).toBe(linked.replace("- [[B]]", "- [[C]]\r\n- [[B]]"));
  expect(() => appendRelated("~~~\ncode", ["B"])).toThrow();
});
