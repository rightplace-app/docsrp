import { describe, expect, it } from "vitest";

import { shouldRefreshDocsTree } from "./resource-events";

describe("shouldRefreshDocsTree", () => {
  it("rejects the terminal delete event for the open docs resource", () => {
    expect(
      shouldRefreshDocsTree(
        { resourceId: "docs-1", changeType: "deleted" },
        "docs-1",
      ),
    ).toBe(false);
  });

  it("accepts live changes for the open docs resource", () => {
    expect(
      shouldRefreshDocsTree(
        { resourceId: "docs-1", changeType: "content" },
        "docs-1",
      ),
    ).toBe(true);
  });

  it("ignores changes scoped to a different resource", () => {
    expect(
      shouldRefreshDocsTree(
        { resourceId: "docs-2", changeType: "content" },
        "docs-1",
      ),
    ).toBe(false);
  });
});
