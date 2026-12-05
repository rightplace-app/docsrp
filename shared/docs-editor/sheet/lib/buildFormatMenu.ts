// Pure builder for the spreadsheet right-click "Format" submenu.
// Reuses the page's selection-based style handlers; computes ✓ from the
// active format. No React state — returns a ContextMenuItem tree.
import type { ContextMenuItem } from "@rightplace/ui";
import { Type, Hash, Calendar, Eraser } from "lucide-react";
import {
  DATE_FORMAT_PRESETS,
  DATETIME_FORMAT_PRESETS,
  NUMBER_FORMAT_PRESETS,
} from "./formatPresets.js";
import type { CellStyle, NumberFormat } from "./use-spreadsheet.js";

export interface BuildFormatMenuArgs {
  activeStyle: CellStyle;
  activeNumberFormat: NumberFormat;
  activeDateFormat: string | undefined;
  onApplyStyle: (patch: Partial<CellStyle>) => void;
  onSetDateFormat: (fmt: string | undefined) => void;
  onClearFormatting: () => void;
}

const sep: ContextMenuItem = { label: "", separator: true, onAction: () => {} };

export function buildFormatMenu(args: BuildFormatMenuArgs): ContextMenuItem[] {
  const { activeNumberFormat, activeDateFormat } = args;

  const hasNumber =
    activeNumberFormat.decimals != null || activeNumberFormat.separator === true;
  const isAutomatic = !hasNumber && !activeDateFormat;

  const numberChildren: ContextMenuItem[] = NUMBER_FORMAT_PRESETS.map((p) => ({
    label: p.label,
    checked:
      activeNumberFormat.decimals === p.decimals &&
      (activeNumberFormat.separator ?? false) === p.separator,
    onAction: () =>
      args.onApplyStyle({ numberFormat: { decimals: p.decimals, separator: p.separator } }),
  }));

  const dateChildren: ContextMenuItem[] = [
    ...DATE_FORMAT_PRESETS,
    ...DATETIME_FORMAT_PRESETS,
  ].map((p) => ({
    label: p.example,
    checked: activeDateFormat === p.key,
    onAction: () => args.onSetDateFormat(p.key),
  }));

  const formatItem: ContextMenuItem = {
    label: "Format",
    icon: Type,
    onAction: () => {},
    children: [
      {
        label: "Automatic",
        checked: isAutomatic,
        onAction: () => args.onApplyStyle({ numberFormat: undefined, dateFormat: undefined }),
      },
      sep,
      { label: "Number", icon: Hash, onAction: () => {}, children: numberChildren },
      { label: "Date & time", icon: Calendar, onAction: () => {}, children: dateChildren },
      sep,
      {
        label: "Clear formatting",
        icon: Eraser,
        shortcut: "⌘\\",
        onAction: () => args.onClearFormatting(),
      },
    ],
  };

  return [sep, formatItem];
}
