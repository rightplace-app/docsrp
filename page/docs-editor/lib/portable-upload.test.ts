import { describe, expect, it } from "vitest";
import { portableRelativePaths } from "./portable-upload";

describe("folder upload: portable relative paths", () => {
  it("keeps portable paths and changes every refused component the way the Mirror does", async () => {
    const out = await portableRelativePaths(
      ["Q1: plan/Budget: 2026?.md", "Q1: plan/notes/a.md", "Plain/b.md"],
      async () => [],
    );
    expect(out.get("Q1: plan/Budget: 2026?.md")).toBe("Q1_ plan/Budget_ 2026_.md");
    expect(out.get("Q1: plan/notes/a.md")).toBe("Q1_ plan/notes/a.md");
    expect(out.get("Plain/b.md")).toBe("Plain/b.md");
  });

  it("never lets a changed name replace an existing entry or another uploaded one", async () => {
    const listed: string[] = [];
    const out = await portableRelativePaths(
      ["up/a:b.md", "up/a?b.md", "up/a_b.md"],
      async (dir) => {
        listed.push(dir);
        return dir === "" ? ["up"] : ["A_B (2).md"];
      },
    );
    // a_b.md is uploaded unchanged, so the two changed names skip it and the existing (2).
    expect(out.get("up/a_b.md")).toBe("up/a_b.md");
    expect(out.get("up/a:b.md")).toBe("up/a_b (3).md");
    expect(out.get("up/a?b.md")).toBe("up/a_b (4).md");
    expect(listed).toEqual(["up"]);
  });

  it("composes decomposed names", async () => {
    const out = await portableRelativePaths(["Café/x.md"], async () => []);
    expect(out.get("Café/x.md")).toBe("Café/x.md");
  });
});
