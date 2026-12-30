// An HTML page that came from outside Docs runs its scripts only when the person asks, also after "Save as
// resource" made it a page of a Docs. The page says so itself, in a comment at its end: so it holds after a
// rename, a copy and on another computer the Docs syncs to.

const MARK = "RightPlace asks before it runs the scripts of this page";
const COMMENT = `<!-- ${MARK}. Remove this line to run them without asking. -->`;

export const asksForScripts = (html: string): boolean => html.includes(MARK);

export const withScriptMark = (html: string): string =>
  asksForScripts(html) ? html : `${html}${html.endsWith("\n") || html === "" ? "" : "\n"}${COMMENT}\n`;
