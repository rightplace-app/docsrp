// @vitest-environment jsdom
// What the page knows about a Viewer's access, and the one gate its writing calls pass.

import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import manifest from "../../../applet.json";
import { callMethod, importFiles, setDocsCtx } from "../../host";
import { createGuardedWriter } from "./guarded-write";
import { READ_ONLY_NOTICE, ReadOnlyError, WRITING_METHODS, guardWrites, isReadOnly, isReadOnlyRefusal, useReadOnly } from "./read-only";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const PREFIX = "@rightplace/docs.";
type Method = (params?: unknown, options?: unknown) => Promise<unknown>;

function frame(access: "read" | "write" | undefined, methods: Record<string, Method> = {}, sdk: object = {}) {
  const resource = access && { access, shared: true };
  setDocsCtx({ resource, methods, sdk } as never);
  return resource!;
}

afterEach(() => {
  vi.useRealTimers();
  frame(undefined);
});

describe("access", () => {
  it("may write unless the host says read", () => {
    frame(undefined);
    expect(isReadOnly()).toBe(false);
    frame("write");
    expect(isReadOnly()).toBe(false);
    frame("read");
    expect(isReadOnly()).toBe(true);
  });

  it("draws an open page again when the role changes in place, and stops looking once it is closed", async () => {
    vi.useFakeTimers();
    const resource = frame("write");
    let draws = 0;
    function Probe() {
      draws += 1;
      return <p>{useReadOnly() ? "read" : "write"}</p>;
    }
    const container = document.createElement("div");
    const root = createRoot(container);
    act(() => root.render(<Probe />));
    act(() => { vi.advanceTimersByTime(5000); });
    expect([container.textContent, draws]).toEqual(["write", 1]);
    resource.access = "read";
    act(() => { vi.advanceTimersByTime(1000); });
    expect(container.textContent).toBe("read");
    resource.access = "write";
    act(() => { vi.advanceTimersByTime(1000); });
    expect(container.textContent).toBe("write");
    act(() => root.unmount());
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("the refusal", () => {
  it("is known in every shape a rejected method has, and nothing else is", () => {
    for (const error of [
      "resource_read_only",
      new Error("failed: resource_read_only"),
      { code: "resource_read_only", message: "x" },
      { error: { code: "failed", message: "resource_read_only" } },
      new ReadOnlyError(),
    ]) expect(isReadOnlyRefusal(error)).toBe(true);
    for (const error of [undefined, null, new Error("File changed on disk"), { error: { code: "conflict" } }]) {
      expect(isReadOnlyRefusal(error)).toBe(false);
    }
  });

  it("reads as the quiet sentence however a message is made of it", () => {
    const error = new ReadOnlyError();
    expect([error.message, String(error)]).toEqual([READ_ONLY_NOTICE, READ_ONLY_NOTICE]);
  });

  it("ends a guarded save without a look at the file", async () => {
    const read = vi.fn(async () => "other text");
    const writer = createGuardedWriter({ write: async () => { throw new ReadOnlyError(); }, read, isUnavailable: () => false });
    writer.noteRead("/d/a.md", "a");
    await expect(writer.write("/d/a.md", "b")).rejects.toBeInstanceOf(ReadOnlyError);
    expect(read).not.toHaveBeenCalled();
  });
});

describe("guardWrites", () => {
  const spies = () => {
    const calls: unknown[][] = [];
    const methods = Object.fromEntries(["readFile", "writeFile", "runSheetCommand"].map((verb) =>
      [PREFIX + verb, async (...args: unknown[]) => { calls.push([verb, ...args]); return verb; }])) as Record<string, Method>;
    return { calls, methods: guardWrites(methods) };
  };

  it("lets a Viewer's reading through and keeps the writing here", async () => {
    frame("read");
    const { calls, methods } = spies();
    await expect(methods[`${PREFIX}readFile`]({ path: "/d/a.md" }, { errorPresentation: "caller" })).resolves.toBe("readFile");
    await expect(methods[`${PREFIX}writeFile`]({ path: "/d/a.md" })).rejects.toBeInstanceOf(ReadOnlyError);
    expect(calls).toEqual([["readFile", { path: "/d/a.md" }, { errorPresentation: "caller" }]]);
    expect(methods[`${PREFIX}unknown`]).toBeUndefined();
  });

  it("tells a sheet's reading commands from its writing ones", async () => {
    frame("read");
    const { calls, methods } = spies();
    const run = (command: string, args?: object) => methods[`${PREFIX}runSheetCommand`]({ command, args }).then(() => "sent", () => "kept");
    expect(await Promise.all(["cmd_sheet_init", "cmd_sheet_get_rows", "cmd_sheet_save_export_as", "docs_csv_status"].map((c) => run(c))))
      .toEqual(["sent", "sent", "sent", "sent"]);
    expect(await Promise.all(["cmd_sheet_set_cell", "cmd_sheet_flush", "docs_csv_turn_on_formatting", "cmd_sheet_new_command"].map((c) => run(c))))
      .toEqual(["kept", "kept", "kept", "kept"]);
    expect(await run("docs_csv_recover", { decision: "discard" })).toBe("sent");
    expect(await run("docs_csv_recover", { decision: "restore" })).toBe("kept");
    expect(calls).toHaveLength(5);
  });

  it("changes nothing for somebody who may write, but for Core's refusal", async () => {
    frame("write");
    const failure = { error: { code: "conflict", message: "File changed on disk" } };
    const answers: Method[] = [async () => "ok", async () => { throw failure; }, async () => { throw { error: { code: "resource_read_only" } }; }];
    const methods = guardWrites({ [`${PREFIX}writeFile`]: ((params) => answers.shift()!(params)) as Method });
    await expect(methods[`${PREFIX}writeFile`]({})).resolves.toBe("ok");
    await expect(methods[`${PREFIX}writeFile`]({})).rejects.toBe(failure);
    await expect(methods[`${PREFIX}writeFile`]({})).rejects.toBeInstanceOf(ReadOnlyError);
  });

  it("is in front of the page's own calls and of files brought in from outside", async () => {
    const trash = vi.fn(async () => null);
    const copyInto = vi.fn(async () => ["/d/new.md"]);
    frame("read", { [`${PREFIX}trash`]: trash }, { localFiles: { copyInto } });
    await expect(callMethod(`${PREFIX}trash`, { path: "/d/a.md" })).rejects.toBeInstanceOf(ReadOnlyError);
    await expect(importFiles(async () => [], ["/elsewhere/new.md"], "/d", "/d")).rejects.toBeInstanceOf(ReadOnlyError);
    expect(trash).not.toHaveBeenCalled();
    expect(copyInto).not.toHaveBeenCalled();
  });

  // A method added to the manifest has to be put on one side.
  it("knows every method the manifest lets write", () => {
    const elsewhere = [
      // Its commands are told apart one by one.
      "runSheetCommand",
      // A place the person picks, a temporary file, the clipboard, a notice that something changed.
      "saveTextAs", "saveBytesAs", "openTextFile", "fetchRemoteToTemp", "copyFilesToClipboard", "resourceContentChanged",
    ];
    const declared = manifest.methods.filter(({ permission }) => permission === "docs:write" || permission === "local_folder:write").map(({ name }) => name.slice(PREFIX.length));
    expect(declared.sort()).toEqual([...WRITING_METHODS, ...elsewhere].sort());
  });
});
