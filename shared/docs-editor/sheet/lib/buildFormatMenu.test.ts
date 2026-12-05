import { describe, it, expect, vi } from "vitest";
import type { ContextMenuItem } from "@rightplace/ui";
import { buildFormatMenu } from "./buildFormatMenu.js";

function findByLabel(items: ContextMenuItem[], label: string): ContextMenuItem | undefined {
  for (const it of items) {
    if (it.label === label) return it;
    if (it.children) {
      const found = findByLabel(it.children, label);
      if (found) return found;
    }
  }
  return undefined;
}

const baseArgs = () => ({
  activeStyle: {},
  activeNumberFormat: {},
  activeDateFormat: undefined as string | undefined,
  onApplyStyle: vi.fn(),
  onSetDateFormat: vi.fn(),
  onClearFormatting: vi.fn(),
});

describe("buildFormatMenu", () => {
  it("returns a leading separator and a Format submenu", () => {
    const items = buildFormatMenu(baseArgs());
    expect(items[0].separator).toBe(true);
    const fmt = items.find((i) => i.label === "Format");
    expect(fmt).toBeTruthy();
    expect(fmt!.children && fmt!.children.length).toBeGreaterThan(0);
  });

  it("has Automatic, Number, Date & time, and Clear formatting", () => {
    const items = buildFormatMenu(baseArgs());
    expect(findByLabel(items, "Automatic")).toBeTruthy();
    expect(findByLabel(items, "Number")).toBeTruthy();
    expect(findByLabel(items, "Date & time")).toBeTruthy();
    expect(findByLabel(items, "Clear formatting")).toBeTruthy();
  });

  it("checks Automatic when no number/date format is active", () => {
    const items = buildFormatMenu(baseArgs());
    expect(findByLabel(items, "Automatic")!.checked).toBe(true);
  });

  it("checks the matching number preset", () => {
    const args = { ...baseArgs(), activeNumberFormat: { decimals: 2, separator: true } };
    const items = buildFormatMenu(args);
    expect(findByLabel(items, "1,234.56")!.checked).toBe(true);
    expect(findByLabel(items, "1235")!.checked).toBe(false);
    expect(findByLabel(items, "Automatic")!.checked).toBe(false);
  });

  it("checks the matching date preset", () => {
    const args = { ...baseArgs(), activeDateFormat: "MM/DD/YYYY" };
    const items = buildFormatMenu(args);
    expect(findByLabel(items, "02/12/2026")!.checked).toBe(true);
  });

  it("includes datetime presets too", () => {
    const items = buildFormatMenu(baseArgs());
    expect(findByLabel(items, "2026-02-12 14:30")).toBeTruthy();
  });

  it("Automatic clears both number and date format", () => {
    const args = baseArgs();
    findByLabel(buildFormatMenu(args), "Automatic")!.onAction();
    expect(args.onApplyStyle).toHaveBeenCalledWith({ numberFormat: undefined, dateFormat: undefined });
  });

  it("a number preset applies its numberFormat", () => {
    const args = baseArgs();
    findByLabel(buildFormatMenu(args), "1,234.56")!.onAction();
    expect(args.onApplyStyle).toHaveBeenCalledWith({ numberFormat: { decimals: 2, separator: true } });
  });

  it("a date preset calls onSetDateFormat with the key", () => {
    const args = baseArgs();
    findByLabel(buildFormatMenu(args), "Feb 12, 2026")!.onAction();
    expect(args.onSetDateFormat).toHaveBeenCalledWith("MMM D, YYYY");
  });

  it("Clear formatting calls onClearFormatting", () => {
    const args = baseArgs();
    findByLabel(buildFormatMenu(args), "Clear formatting")!.onAction();
    expect(args.onClearFormatting).toHaveBeenCalled();
  });
});
