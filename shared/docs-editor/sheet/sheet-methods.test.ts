import { describe, expect, it, vi } from "vitest";
import { createSheetMethods } from "./sheet-methods";
import type { DocsDataSource } from "../adapter/types";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@rightplace/applet-host-compat/host-invoke", () => ({ hostInvoke: invoke }));

function setup(changeRevision = false) {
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
    await expect(methods.exportCsv({ sheetId: "s1" })).rejects.toMatchObject({ code: "file_path_required" });
  });

  it("imports a picked file through the engine's text import", async () => {
    const { methods, calls, adapter, onSaved } = setup();
    const result = await methods.importCsv({ sheetId: "s1", filePath: "/Users/me/Downloads/in.csv", hasHeader: true });
    expect(adapter.readFile).toHaveBeenCalledWith({ path: "/Users/me/Downloads/in.csv", basePath: "/Users/me/Downloads" });
    expect(calls[0]).toMatchObject({ command: "cmd_sheet_import_csv", args: { sheetId: "s1", csvText: "a,b\n1,2\n", hasHeader: true } });
    expect(result).toEqual({ rowsImported: 2, colsCreated: 2 });
    expect(onSaved).toHaveBeenCalled();
  });

  it("exports the engine's CSV text to the chosen file", async () => {
    const { methods, calls, files } = setup();
    await methods.setCell({ resourceId: "r", sheetId: "s1", col: 0, row: 0, value: "q" });
    const result = await methods.exportCsv({ sheetId: "s1", filePath: "/Users/me/Desktop/out.csv" });
    expect(calls.map((call) => call.command)).toEqual([
      "cmd_sheet_set_cell", "cmd_sheet_export_csv_chunk", "cmd_sheet_export_csv_chunk",
    ]);
    expect(calls[0].args).not.toHaveProperty("resourceId");
    expect(calls[2].args).toMatchObject({ offset: 2, revision: "source" });
    expect(files.get("/Users/me/Desktop/out.csv")).toBe("x,한\n");
    expect(result).toEqual({ savedTo: "/Users/me/Desktop/out.csv" });
  });

  it("aborts the selected destination when the source changes between packets", async () => {
    const { methods, files } = setup(true);
    const destination = "/Users/me/Desktop/out.csv";
    files.set(destination, "keep the original");
    await expect(methods.exportCsv({ sheetId: "s1", filePath: destination })).rejects.toThrow("changed during export");
    expect(invoke.mock.calls.map(([command]) => command)).toEqual([
      "cmd_fs_stream_begin_write", "cmd_fs_stream_append_text", "cmd_fs_stream_abort_write",
    ]);
    expect(files.get(destination)).toBe("keep the original");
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
