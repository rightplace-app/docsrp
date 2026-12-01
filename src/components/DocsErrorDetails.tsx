// Technical error text behind a collapsed Details section.

import { useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";

export function DocsErrorDetails({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="comp-docs-error-details max-w-full">
      <button
        type="button"
        className="comp-docs-error-details__toggle flex items-center gap-1 opacity-70 hover:opacity-100"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
      >
        {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
        Details
      </button>
      {open && (
        <div className="comp-docs-error-details__body opacity-70 pl-4 text-left break-words whitespace-pre-wrap select-text">{text}</div>
      )}
    </div>
  );
}
