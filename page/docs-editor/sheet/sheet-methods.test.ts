import { describe, expect, it, vi } from "vitest";
import { createSheetMethods, editedInThisRun, followSheetRename } from "./sheet-methods";
import type { DocsDataSource } from "../adapter/types";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@rightplace/applet-host-compat/host-invoke", () => ({ hostInvoke: invoke }));

function setup(changeRevision = false, saveAsAnswer: { path: string; name: string } | null = { path: "/Users/me/Desktop/out.csv", name: "out.csv" }) {
  const calls: { command: string; args: Record<string, unknown> }[] = [];
  const files = new Map<string, string>([["/Users/me/Downloads/in.csv", "a,b\n1,2\n"]]);
  const adapter = {
    runSheetCommand: vi.fn(async (input: { command: string; args?: Record<string, unknown> }) => {
      calls.push({ command: input.command, args: input.args ?? {} });
      if (input.command === "cmd_sheet_export_csv_chunk") {
        const first = input.args?.offset === 0;
        return {
          result: {
            text: first ? "x," : "한\n",
            next: first ? 2 : 6,
            total: 6,
            done: !first,
            revision: !first && changeRevision ? "later" : "source",
          },
          csvChanged: false,
        };
      }
      if (input.command === "cmd_sheet_save_export_as") {
        return { result: saveAsAnswer, csvChanged: false };
      }
      const result = input.command === "cmd_sheet_export_csv" ? { csv: "x,y\n" }
        : input.command === "cmd_sheet_watch_start" ? { mode: "poll" }
        : input.command === "cmd_sheet_get_rows" ? { from: input.args?.from, rows: [], rowCount: 9, colCount: 2 }
        : input.command === "cmd_sheet_configure_column" ? { formatting: true }
        : { rowsImported: 2, colsCreated: 2 };
      return { result, csvChanged: ["cmd_sheet_import_csv", "cmd_sheet_flush", "cmd_sheet_configure_column"].includes(input.command) };
    }),
    readFile: vi.fn(async ({ path }: { path: string }) => ({ content: files.get(path) ?? "" })),
    writeFile: vi.fn(async ({ path, content }: { path: string; content: string }) => void files.set(path, content)),
  } as unknown as DocsDataSource;
  let output = "";
  let destination = "";
  invoke.mockReset();
  invoke.mockImplementation(async (command: string, args: { path?: string; content?: string }) => {
    switch (command) {
      case "cmd_fs_stream_begin_write":
        destination = args.path ?? "";
        return { sessionId: "export-session" };
      case "cmd_fs_stream_append_text":
        output += args.content ?? "";
        return { bytesWritten: new TextEncoder().encode(output).byteLength };
      case "cmd_fs_stream_commit_write":
        files.set(destination, output);
        return { path: destination, bytesWritten: new TextEncoder().encode(output).byteLength };
      case "cmd_fs_stream_abort_write":
        output = "";
        return null;
      default: throw new Error("unexpected host command");
    }
  });
  const onSaved = vi.fn();
  const onFormatting = vi.fn();
  const methods = createSheetMethods({
    adapter, filePath: "/p/docs/Budget.csv", folderPath: "/p/docs", manifestId: "@rightplace/docs", key: "k-" + Math.random(), title: "Budget",
    real: {}, onSaved, onFormatting,
  });
  return { calls, files, adapter, methods, onSaved, onFormatting };
}

describe("Docs sheet methods: import and export", () => {
  it("asks for a path on the first call, as the original page expects", async () => {
    const { methods } = setup();
    await expect(methods.importCsv({ sheetId: "s1", hasHeader: true })).rejects.toMatchObject({ code: "file_path_required" });
    // Export shows the backend's own Save dialog, so it needs no path.
  });

  it("imports a picked file through the engine's text import", async () => {
    const { methods, calls, adapter, onSaved } = setup();
    const result = await methods.importCsv({ sheetId: "s1", filePath: "/Users/me/Downloads/in.csv", hasHeader: true });
    expect(adapter.readFile).toHaveBeenCalledWith({ path: "/Users/me/Downloads/in.csv", basePath: "/Users/me/Downloads" });
    expect(calls[0]).toMatchObject({ command: "cmd_sheet_import_csv", args: { sheetId: "s1", csvText: "a,b\n1,2\n", hasHeader: true } });
    expect(result).toEqual({ rowsImported: 2, colsCreated: 2 });
    expect(onSaved).toHaveBeenCalled();
  });

  it("exports through one backend call that writes the file where the user chooses", async () => {
    const { methods, calls } = setup();
    await methods.setCell({ resourceId: "r", sheetId: "s1", col: 0, row: 0, value: "q" });
    const result = await methods.exportCsv({ sheetId: "s1", filePath: "/Users/me/Desktop/out.csv" });
    expect(calls.map((call) => call.command)).toEqual(["cmd_sheet_set_cell", "cmd_sheet_save_export_as"]);
    expect(calls[1].args).toMatchObject({ sheetId: "s1", defaultFileName: "out.csv" });
    expect(result).toEqual({ savedTo: "/Users/me/Desktop/out.csv" });
    expect(invoke).not.toHaveBeenCalled();
  });

  it("exports without a path, suggesting the sheet's own file name", async () => {
    const { methods, calls } = setup();
    const result = await methods.exportCsv({ sheetId: "s1" });
    expect(calls.at(-1)).toMatchObject({ command: "cmd_sheet_save_export_as", args: { sheetId: "s1", defaultFileName: "Budget.csv" } });
    expect(result).toEqual({ savedTo: "/Users/me/Desktop/out.csv" });
  });

  it("returns nothing when the Save dialog is cancelled", async () => {
    const { methods } = setup(false, null);
    expect(await methods.exportCsv({ sheetId: "s1", filePath: "/Users/me/Desktop/out.csv" })).toBeNull();
  });

  it("makes a browser download from the same packets", async () => {
    const { methods } = setup();
    const blob = await methods.exportCsvBlob({ sheetId: "s1" }) as Blob;
    expect(await blob.text()).toBe("x,한\n");
    expect(invoke).not.toHaveBeenCalled();
  });

  it("reads windows, saves and polls through the method", async () => {
    const { methods, calls, onSaved } = setup();
    expect(await methods.getRows({ sheetId: "csv", from: 200, count: 200 })).toMatchObject({ from: 200, rowCount: 9 });
    expect(await methods.watchStart({ resourceId: "r" })).toEqual({ mode: "poll" });
    await methods.flush({ resourceId: "r" });
    expect(calls.map((call) => call.command)).toEqual(["cmd_sheet_get_rows", "cmd_sheet_watch_start", "cmd_sheet_flush"]);
    expect(onSaved).toHaveBeenCalledTimes(1);
  });
});

it("reports the committed CSV column layout through the normal Docs sheet method", async () => {
  const { methods, calls, onSaved, onFormatting } = setup();
  const args = { sheetId: "csv", col: 1, patch: { name: "Amount", type: "number" } };
  await methods.configureColumn({ resourceId: "r", ...args });
  expect(calls).toEqual([{ command: "cmd_sheet_configure_column", args }]);
  expect(onSaved).toHaveBeenCalledOnce();
  expect(onFormatting).toHaveBeenCalledWith(true);
});

describe("Docs sheet methods: a rename Docs followed", () => {
  // The followed renames are module state: each test uses its own file names.
  function renamed(name: string) {
    const oldPath = `/p/docs/${name}-old.csv`;
    const newPath = `/p/docs/${name}-new.csv`;
    const seen: { command: string; path: string; caller: boolean }[] = [];
    let missing = new Set([oldPath]);
    const adapter = {
      runSheetCommand: vi.fn(async (input: { command: string; path: string }, options?: { errorPresentation?: string }) => {
        seen.push({ command: input.command, path: input.path, caller: options?.errorPresentation === "caller" });
        // The shape the runner gives a page (seen on RightPlace Core Internal, 2026-12-09).
        if (missing.has(input.path)) throw { error: { code: "failed", message: "resource root entry is unavailable" } };
        return { result: null, csvChanged: input.command === "cmd_sheet_flush" };
      }),
    } as unknown as DocsDataSource;
    const from = JSON.stringify(["r", oldPath]);
    const to = JSON.stringify(["r", newPath]);
    const onSaved = vi.fn();
    const methods = createSheetMethods({
      adapter, filePath: oldPath, folderPath: "/p/docs", manifestId: "@rightplace/docs", key: from, title: name,
      real: {}, onSaved,
    });
    return { seen, methods, from, to, oldPath, newPath, onSaved, setMissing: (paths: string[]) => { missing = new Set(paths); } };
  }

  it("a save that finds the file missing runs again at the new path once the rename is followed, without an error toast", async () => {
    const { seen, methods, from, to, oldPath, newPath, onSaved } = renamed("save");
    const saving = methods.flush({});
    await vi.waitFor(() => expect(seen).toHaveLength(1));
    followSheetRename(from, to, newPath);
    await saving;
    expect(seen).toEqual([
      { command: "cmd_sheet_flush", path: oldPath, caller: true },
      { command: "cmd_sheet_flush", path: newPath, caller: false },
    ]);
    expect(onSaved).toHaveBeenCalledOnce();
  });

  it("an edit that finds the file missing runs again at the new path once the rename is followed", async () => {
    const { seen, methods, from, to, oldPath, newPath } = renamed("late-edit");
    const editing = methods.setCell({ sheetId: "csv", row: 0, col: 0, value: "x" });
    await vi.waitFor(() => expect(seen).toHaveLength(1));
    followSheetRename(from, to, newPath);
    await editing;
    expect(seen.map((call) => [call.command, call.path])).toEqual([
      ["cmd_sheet_set_cell", oldPath],
      ["cmd_sheet_set_cell", newPath],
    ]);
  });

  it("after the rename the old view's edits go to the new path and count as this run's", async () => {
    const { seen, methods, from, to, newPath } = renamed("edit");
    followSheetRename(from, to, newPath);
    await methods.setCell({ sheetId: "csv", row: 0, col: 0, value: "x" });
    expect(seen.at(-1)).toMatchObject({ command: "cmd_sheet_set_cell", path: newPath });
    expect(editedInThisRun(to)).toBe(true);
  });

  it("a deleted file still fails: the save runs again and its error goes to Docs, not the host toast (F-5)", async () => {
    vi.useFakeTimers();
    try {
      const { seen, methods } = renamed("deleted");
      const saving = methods.flush({}).catch((error: unknown) => error);
      await vi.advanceTimersByTimeAsync(5000);
      expect(JSON.stringify(await saving)).toContain("resource root entry is unavailable");
      expect(seen.map((call) => call.caller)).toEqual([true, true]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a read of a deleted file goes to Docs (onReadFailed), not the host toast (F-5)", async () => {
    const seen: boolean[] = [];
    const adapter = {
      runSheetCommand: vi.fn(async (_input: unknown, options?: { errorPresentation?: string }) => {
        seen.push(options?.errorPresentation === "caller");
        throw { error: { code: "failed", message: "resource root entry is unavailable" } };
      }),
    } as unknown as DocsDataSource;
    const onReadFailed = vi.fn();
    const methods = createSheetMethods({
      adapter, filePath: "/p/docs/read-gone.csv", folderPath: "/p/docs", manifestId: "@rightplace/docs",
      key: JSON.stringify(["r", "/p/docs/read-gone.csv"]), title: "read-gone", real: {}, onSaved: vi.fn(), onReadFailed,
    });
    await expect(methods.getRows({ sheetId: "csv", from: 0, count: 10 })).rejects.toBeDefined();
    await expect(methods.getCapabilities({})).rejects.toBeDefined();
    expect(seen).toEqual([true, true]);
    expect(onReadFailed).toHaveBeenCalledTimes(2);
  });
});
