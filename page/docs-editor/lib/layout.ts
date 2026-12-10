// The visual editor writes LF line endings, no byte order mark and no final newline. A visual save writes a
// note back in the layout its file already had, so one edit does not rewrite every line ending or drop the
// final newline. `reference` is the text the file had (the saved text); a Source panel edit never goes
// through this: its text is written exactly as typed.
const BOM = String.fromCharCode(0xfeff);

export function matchLayout(text: string, reference: string): string {
  const crlf = (reference.match(/\r\n/g) ?? []).length;
  const lf = (reference.match(/(?<!\r)\n/g) ?? []).length;
  const eol = crlf > lf ? "\r\n" : "\n";
  const tail = /(?:\r?\n)*$/.exec(reference)?.[0] ?? "";
  let out = text.replace(/\r\n/g, "\n").replace(/\n+$/, "").replace(/\n/g, eol) + tail;
  if (reference.startsWith(BOM) && !out.startsWith(BOM)) out = BOM + out;
  return out;
}
