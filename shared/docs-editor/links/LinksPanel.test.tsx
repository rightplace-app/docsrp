// @vitest-environment jsdom
// The Links panel: reads the open note over bridged atoms, calls the Docs methods and asks the page to open notes.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const atoms: Record<string, unknown> = {};
const gotos: unknown[] = [];
vi.mock("@rightplace/applet-sdk/v2", () => ({
  useBridgedAtom: (key: string, initial: unknown) => [key in atoms ? atoms[key] : initial, () => {}],
  useBridgedAtomSetter: () => (value: unknown) => {
    gotos.push(value);
  },
}));
const invoke = vi.fn();
vi.mock("./docs-call", () => ({
  callDocs: (name: string, resourceId: string, params: Record<string, unknown>) => invoke(name, resourceId, params),
}));

import LinksPanel, { LINKS_STRINGS } from "./LinksPanel";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  for (const key of Object.keys(atoms)) delete atoms[key];
  gotos.length = 0;
  invoke.mockReset();
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

async function render() {
  await act(async () => {
    root.render(<LinksPanel resourceId="R1" projectId="P1" />);
  });
}

const answer = {
  note: { rel: "Plan.md", name: "Plan" },
  outgoing: [
    { target: "Home", anchor: "Top", line: 1, embed: false, resolved: true, rel: "Home.md" },
    { target: "Later", anchor: null, line: 4, embed: false, resolved: false, rel: null },
  ],
  backlinks: [{ sourceFile: "Notes/Idea.md", name: "Idea", target: "Plan", anchor: null, line: 7, embed: false }],
};

describe("LinksPanel", () => {
  it("asks for a note when none is open", async () => {
    await render();
    expect(container.textContent).toContain(LINKS_STRINGS.noNote);
    expect(invoke).not.toHaveBeenCalled();
  });

  it("lists backlinks and outgoing links of the open note, with context anchors", async () => {
    atoms["docs.openFile"] = { rel: "Plan.md", rev: 0 };
    atoms["folder.path"] = "/d";
    invoke.mockResolvedValue(answer);
    await render();
    expect(invoke).toHaveBeenCalledWith("getNoteLinks", "R1", { projectId: "P1", folderPath: "/d", fileName: "Plan.md" });
    const text = container.textContent ?? "";
    expect(text).toContain("Idea");
    expect(text).toContain("[[Plan]] · 7");
    expect(text).toContain("Home#Top");
    expect(text).toContain(LINKS_STRINGS.notCreated);
    const rows = container.querySelectorAll<HTMLElement>("[data-rp-type='docs.link']");
    expect(rows.length).toBe(3);
    expect(rows[0].getAttribute("data-rp-id")).toBe("Notes/Idea.md:7");
    expect(rows[0].getAttribute("data-rp-source")).toBe("R1");
  });

  it("a click opens the note at its line; an unresolved link asks to create it", async () => {
    atoms["docs.openFile"] = { rel: "Plan.md", rev: 0 };
    atoms["folder.path"] = "/d";
    invoke.mockResolvedValue(answer);
    await render();
    const rows = container.querySelectorAll<HTMLButtonElement>("[data-rp-type='docs.link']");
    act(() => rows[0].click());
    act(() => rows[1].click());
    act(() => rows[2].click());
    expect(gotos).toMatchObject([{ rel: "Notes/Idea.md", line: 7 }, { rel: "Home.md" }, { rel: "", create: "Later" }]);
  });

  it("reads unlinked mentions only when that section is opened", async () => {
    atoms["docs.openFile"] = { rel: "Notes/Plan.md", rev: 0 };
    atoms["folder.path"] = "/d";
    invoke.mockImplementation(async (name: string) =>
      name === "getNoteLinks" ? { note: null, outgoing: [], backlinks: [] } : [{ sourceFile: "Home.md", line: 3, snippet: "we need a plan today" }],
    );
    await render();
    expect(invoke).toHaveBeenCalledTimes(1);
    const toggle = Array.from(container.querySelectorAll<HTMLButtonElement>(".comp-docs-links__section-toggle")).find((b) => b.textContent?.includes(LINKS_STRINGS.unlinked))!;
    await act(async () => {
      toggle.click();
    });
    expect(invoke).toHaveBeenLastCalledWith("getUnlinkedMentions", "R1", expect.objectContaining({ fileName: "Plan" }));
    expect(container.textContent).toContain("we need a plan today");
  });

  it("says so when the links cannot be read", async () => {
    atoms["docs.openFile"] = { rel: "Plan.md", rev: 0 };
    atoms["folder.path"] = "/d";
    invoke.mockRejectedValue(new Error("down"));
    await render();
    expect(container.textContent).toContain(LINKS_STRINGS.failed);
  });
});
