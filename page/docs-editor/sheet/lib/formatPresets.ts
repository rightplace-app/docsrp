// Shared format presets for the spreadsheet toolbar + right-click Format menu.

export interface DateFormatPreset { key: string; example: string; }

export const DATE_FORMAT_PRESETS: DateFormatPreset[] = [
  { key: "YYYY-MM-DD", example: "2026-02-12" },
  { key: "MM/DD/YYYY", example: "02/12/2026" },
  { key: "DD/MM/YYYY", example: "12/02/2026" },
  { key: "MMM D, YYYY", example: "Feb 12, 2026" },
];

export const DATETIME_FORMAT_PRESETS: DateFormatPreset[] = [
  { key: "YYYY-MM-DD HH:mm", example: "2026-02-12 14:30" },
  { key: "YYYY-MM-DD HH:mm:ss", example: "2026-02-12 14:30:00" },
  { key: "MM/DD/YYYY HH:mm", example: "02/12/2026 14:30" },
  { key: "DD/MM/YYYY HH:mm", example: "12/02/2026 14:30" },
  { key: "MMM D, YYYY HH:mm", example: "Feb 12, 2026 14:30" },
];

export interface NumberFormatPreset { label: string; decimals: number; separator: boolean; }

export const NUMBER_FORMAT_PRESETS: NumberFormatPreset[] = [
  { label: "1235", decimals: 0, separator: false },
  { label: "1,235", decimals: 0, separator: true },
  { label: "1234.56", decimals: 2, separator: false },
  { label: "1,234.56", decimals: 2, separator: true },
];
