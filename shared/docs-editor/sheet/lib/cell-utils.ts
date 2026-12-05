// Cell-utility helpers extracted from SpreadsheetPage.tsx so the
// `use-cell-styles` hook can share them with the page.

export const ROW_NUM_COL = "__row_num__";

export function letterToCol(s: string): number | null {
  let result = 0;
  for (let i = 0; i < s.length; i++) {
    const ch = s.charCodeAt(i);
    if (ch < 65 || ch > 90) return null;
    if (i > 0) result = (result + 1) * 26;
    result += ch - 65;
  }
  return result;
}

/** Convert a 0-based column index to a spreadsheet letter (0→"A", 26→"AA"). */
export function colToLetter(index: number): string {
  let n = index;
  let label = "";
  while (n >= 0) {
    label = String.fromCharCode(65 + (n % 26)) + label;
    n = Math.floor(n / 26) - 1;
  }
  return label;
}

export function isNumericValue(val: string): boolean {
  if (val === "") return false;
  return isFinite(Number(val));
}

export function isDateValue(val: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(val);
}

export function isDateTimeValue(val: string): boolean {
  return /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2})?/.test(val);
}

export function isDateLike(val: string): boolean {
  return isDateValue(val) || isDateTimeValue(val);
}
