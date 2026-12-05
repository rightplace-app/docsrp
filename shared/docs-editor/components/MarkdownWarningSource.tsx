import { Button } from "@rightplace/ui";

interface Props {
  text: string;
  line: number;
  onClose: () => void;
  onEdit: () => void;
}

/** Review exact source text without opening an editor or rewriting the note. */
export default function MarkdownWarningSource({ text, line, onClose, onEdit }: Props) {
  const first = Math.max(1, line - 2);
  const rows = text.split(/\r\n?|\n/).slice(first - 1, line + 2);
  return (
    <section className="comp-docs-warning-source flex flex-1 min-h-0 flex-col"
      aria-label={`Review Markdown source line ${line}`}>
      <div className="flex items-center gap-2 px-2 py-1">
        <Button type="button" variant="ghost" size="sm" onClick={onEdit}>Edit source</Button>
        <Button type="button" variant="ghost" size="sm" onClick={onClose}>Close review</Button>
      </div>
      <pre className="comp-docs-warning-source__excerpt flex-1 min-h-0 overflow-auto p-1">
        <code>
          {rows.map((source, offset) => {
            const number = first + offset;
            return (
              <span key={number} data-source-line={number}
                className={`comp-docs-warning-source__line ${number === line ? "comp-docs-warning-source__affected" : ""}`}>
                <span className="text-right opacity-50" aria-hidden="true">{number}</span>
                <span className="whitespace-pre-wrap break-words">{source || " "}</span>
              </span>
            );
          })}
        </code>
      </pre>
    </section>
  );
}
