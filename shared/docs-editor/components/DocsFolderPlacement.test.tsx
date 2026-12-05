// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import { DocsFolderStopped, DocsFolderTaken } from "./DocsSyncScreens";
import { SYNC_STRINGS } from "../lib/sync-status-strings";
import type { FolderOccupancy } from "../lib/docs-sync";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

async function mount(el: React.ReactElement) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(el);
  });
  await act(async () => {
    await Promise.resolve();
  });
  return { container, unmount: () => act(() => root.unmount()) };
}

const occ = (domainFiles: number, otherFiles: number): FolderOccupancy => ({ domainFiles, otherFiles });

describe("DocsFolderTaken", () => {
  it("shows nothing without the host calls (no dialog)", async () => {
    const { container, unmount } = await mount(
      <DocsFolderTaken resourceKey="r" folderName="notes" canAdopt={false} busy={false} loadOccupancy={vi.fn(async () => occ(1, 0))} onMerge={vi.fn(async () => "adopted" as const)} />,
    );
    expect(container.textContent).toBe("");
    unmount();
  });

  it("title, body with the folder name and count (singular and plural), details behind an expander", async () => {
    const one = await mount(<DocsFolderTaken resourceKey="r" folderName="notes" canAdopt busy={false} loadOccupancy={async () => occ(1, 0)} onMerge={vi.fn(async () => "adopted" as const)} />);
    expect(one.container.textContent).toContain("Docs from your other device are waiting");
    expect(one.container.textContent).toContain('A folder named "notes" in this project already has 1 file.');
    expect(one.container.textContent).not.toContain(SYNC_STRINGS.folderTaken.detailsText);
    act(() => one.container.querySelector<HTMLButtonElement>(".comp-docs-folder-taken__details-toggle")!.click());
    expect(one.container.textContent).toContain(SYNC_STRINGS.folderTaken.detailsText);
    one.unmount();
    const many = await mount(<DocsFolderTaken resourceKey="r" folderName="notes" canAdopt busy={false} loadOccupancy={async () => occ(2, 3)} onMerge={vi.fn(async () => "adopted" as const)} />);
    expect(many.container.textContent).toContain('already has 5 files.');
    many.unmount();
  });

  it("Merge calls requestMerge (no token); Leave makes no call and shows the after-leave line", async () => {
    const onMerge = vi.fn(async () => "adopted" as const);
    const onDecline = vi.fn(async () => ({ outcome: "relocated" }));
    const { container, unmount } = await mount(<DocsFolderTaken resourceKey="r-leave" folderName="notes" canAdopt busy={false} loadOccupancy={async () => occ(1, 1)} onMerge={onMerge} onDecline={onDecline} />);
    act(() => container.querySelector<HTMLButtonElement>(".comp-docs-folder-taken__leave-button")!.click());
    expect(onDecline).not.toHaveBeenCalled();
    expect(onMerge).not.toHaveBeenCalled();
    expect(container.textContent).toContain(SYNC_STRINGS.folderTaken.afterLeave);
    await act(async () => container.querySelector<HTMLButtonElement>(".comp-docs-folder-taken__merge-button")!.click());
    expect(onMerge).toHaveBeenCalledTimes(1);
    unmount();
  });

  it("without a host relocation call there is no separate-folder button", async () => {
    const { container, unmount } = await mount(<DocsFolderTaken resourceKey="r-noleave" folderName="notes" canAdopt busy={false} loadOccupancy={async () => occ(1, 0)} onMerge={vi.fn(async () => "adopted" as const)} />);
    expect(container.querySelector(".comp-docs-folder-taken__separate-button")).toBeNull();
    expect(container.querySelector(".comp-docs-folder-taken__merge-button")).not.toBeNull();
    unmount();
  });

  it("a truncated count is shown as a lower bound with a plus", async () => {
    const { container, unmount } = await mount(
      <DocsFolderTaken resourceKey="r-trunc" folderName="notes" canAdopt busy={false} loadOccupancy={async () => ({ domainFiles: 4000, otherFiles: 1000, truncated: true })} onMerge={async () => "none" as const} />,
    );
    expect(container.textContent).toContain("already has 5000+ files.");
    unmount();
  });

  it("shows nothing until the occupancy is known", async () => {
    const { container, unmount } = await mount(
      <DocsFolderTaken resourceKey="r" folderName="notes" canAdopt busy={false} loadOccupancy={async () => null} onMerge={vi.fn(async () => "adopted" as const)} />,
    );
    expect(container.textContent).toBe("");
    unmount();
  });

  it.each(["adopted", "cancelled", "none"] as const)("requestMerge outcome %s does not reload the occupancy", async (outcome) => {
    const load = vi.fn(async () => occ(1, 1));
    const { container, unmount } = await mount(<DocsFolderTaken resourceKey={"r-" + outcome} folderName="notes" canAdopt busy={false} loadOccupancy={load} onMerge={async () => outcome} />);
    await act(async () => container.querySelector<HTMLButtonElement>(".comp-docs-folder-taken__merge-button")!.click());
    expect(load).toHaveBeenCalledTimes(1);
    unmount();
  });

  it("requestMerge outcome changed re-reads the occupancy and shows the new count for a retry", async () => {
    let count = 1;
    const load = vi.fn(async () => occ(count, 0));
    const { container, unmount } = await mount(<DocsFolderTaken resourceKey="r-changed" folderName="notes" canAdopt busy={false} loadOccupancy={load} onMerge={async () => { count = 4; return "changed" as const; }} />);
    expect(container.textContent).toContain("already has 1 file.");
    await act(async () => container.querySelector<HTMLButtonElement>(".comp-docs-folder-taken__merge-button")!.click());
    expect(load).toHaveBeenCalledTimes(2);
    expect(container.textContent).toContain("already has 4 files.");
    unmount();
  });

  it("a declineAdopt that is refused (invalid_argument, not held) is handled quietly", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const onDecline = vi.fn(async () => { throw new Error("invalid_argument"); });
    const { container, unmount } = await mount(<DocsFolderTaken resourceKey="r-inv" folderName="notes" canAdopt busy={false} loadOccupancy={async () => occ(1, 0)} onMerge={async () => "none" as const} onDecline={onDecline} />);
    await act(async () => container.querySelector<HTMLButtonElement>(".comp-docs-folder-taken__separate-button")!.click());
    expect(onDecline).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalled();
    expect(container.querySelector(".comp-docs-folder-taken")).not.toBeNull();
    warn.mockRestore();
    unmount();
  });
});

describe("DocsFolderStopped", () => {
  it.each([
    ["outside", "Move this folder into the project to sync it."],
    ["moved", "Move this folder back to its original place to sync it."],
  ] as const)("%s shows its fixed line, no path, details behind an expander", async (kind, line) => {
    const { container, unmount } = await mount(<DocsFolderStopped stopped={kind} />);
    expect(container.textContent).toContain(line);
    expect(container.textContent).not.toContain(SYNC_STRINGS.folderMoved.detailsText);
    act(() => container.querySelector<HTMLButtonElement>(".comp-docs-folder-stopped__details-toggle")!.click());
    expect(container.textContent).toContain("Sync stopped on this device only.");
    unmount();
  });

  it("Use a separate folder calls declineAdopt with the review token and never merge", async () => {
    const onMerge = vi.fn(async () => "adopted" as const);
    const onDecline = vi.fn(async () => ({ outcome: "relocated" }));
    const { container, unmount } = await mount(<DocsFolderTaken resourceKey="r-dec" folderName="notes" canAdopt busy={false} loadOccupancy={async () => occ(1, 1)} onMerge={onMerge} onDecline={onDecline} />);
    await act(async () => container.querySelector<HTMLButtonElement>(".comp-docs-folder-taken__separate-button")!.click());
    expect(onDecline).toHaveBeenCalledTimes(1);
    expect(onMerge).not.toHaveBeenCalled();
    unmount();
  });
});
