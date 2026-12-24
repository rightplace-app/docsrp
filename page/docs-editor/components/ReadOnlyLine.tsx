// The quiet line above a document this account can only read (project sharing, a Viewer).

import { READ_ONLY_NOTICE, useReadOnly } from "../lib/read-only.js";

export default function ReadOnlyLine() {
  if (!useReadOnly()) return null;
  return (
    <p role="status" className="comp-docs-read-only shrink-0 border-b border-header-border px-3 py-1 opacity-70">
      {READ_ONLY_NOTICE}
    </p>
  );
}
