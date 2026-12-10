import { describe, expect, it } from "vitest";
import { warmup, getPreparedSpreadsheetUiEngine } from "./warmup";
import { getEditor, registerEditor } from "@rightplace/smart-table";

describe("Spreadsheet Applet UI warmup", () => {
  it("prepares common grid services while keeping custom editor registration live", async () => {
    expect(warmup).toMatchObject({ version: 1, kind: "spreadsheet-ui-core" });

    const prepared = await warmup!.prepare({ signal: new AbortController().signal });
    expect(prepared.value.version).toBe(1);
    expect(prepared.value.SmartTable).toBeDefined();
    expect(prepared.value.applyTableFilters).toBeDefined();
    expect(getPreparedSpreadsheetUiEngine({
      preparedEngine: { version: 1, kind: "spreadsheet-ui-core", value: prepared.value },
    })).toBe(prepared.value);
    expect(getPreparedSpreadsheetUiEngine({
      preparedEngine: { version: 1, kind: "docs-ui-core", value: prepared.value },
    })).toBeUndefined();

    const registration = { component: () => null, inline: false, keepPadding: false };
    registerEditor("warmup-test-editor", registration);
    expect(prepared.value.getEditor("warmup-test-editor")).toBe(registration);
    expect(getEditor("warmup-test-editor")).toBe(registration);
  });

  it("rejects cancelled preparation", async () => {
    const controller = new AbortController();
    controller.abort(new Error("cancelled"));
    await expect(warmup!.prepare({ signal: controller.signal })).rejects.toThrow("cancelled");
  });
});
