// shared/docs-editor/docx/DocxConvertReport.tsx
//
// Shown after Convert to Markdown. Surfaces mammoth's conversion warnings rather
// than implying the copy is a perfect reproduction — the original .docx is
// always left untouched.
//
// Not reusing pdf/ConfirmDialog: that one is a destructive-action confirm
// (red button, defaults to "Delete"), which is the wrong affordance here.

import { Modal, Button } from "@rightplace/ui";

export interface ConvertReport {
  outPath: string;
  warnings: string[];
}

interface Props {
  report: ConvertReport | null;
  onOpenDoc: (path: string) => void;
  onClose: () => void;
}

const MAX_SHOWN = 10;

export default function DocxConvertReport({ report, onOpenDoc, onClose }: Props) {
  const warnings = report?.warnings ?? [];
  const shown = warnings.slice(0, MAX_SHOWN);
  const hidden = warnings.length - shown.length;

  return (
    <Modal open={report !== null} onClose={onClose} maxWidth={520}>
      <Modal.Header>Converted to Markdown</Modal.Header>
      <Modal.Body>
        <p className="comp-docs-docx-report__summary opacity-80">
          Created <span className="comp-docs-docx-report__path">{report?.outPath}</span>. The
          original Word document is untouched.
        </p>

        {warnings.length > 0 && (
          <div className="comp-docs-docx-report__warnings mt-3">
            <div className="comp-docs-docx-report__warnings-title opacity-80">
              Some formatting could not be carried over:
            </div>
            <ul className="comp-docs-docx-report__warnings-list mt-1 list-disc pl-5">
              {shown.map((w, i) => (
                <li key={i} className="comp-docs-docx-report__warning opacity-70">
                  {w}
                </li>
              ))}
            </ul>
            {hidden > 0 && (
              <div className="comp-docs-docx-report__warnings-more mt-1 opacity-70">
                …and {hidden} more.
              </div>
            )}
          </div>
        )}
      </Modal.Body>
      <Modal.Footer>
        <Button variant="ghost" onClick={onClose}>
          Close
        </Button>
        <Button
          onClick={() => {
            if (report) onOpenDoc(report.outPath);
            onClose();
          }}
        >
          Open Markdown
        </Button>
      </Modal.Footer>
    </Modal>
  );
}
