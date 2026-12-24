// Link hover popover extracted from SpreadsheetPage.tsx. Purely
// presentational — state and handlers live in the parent page; this
// component renders the portal and forwards events.

import { createPortal } from "react-dom";
import { Copy, ExternalLink, Pencil, X } from "lucide-react";
import { Button } from "@rightplace/ui";

export interface LinkPopoverHoverState {
  colIndex: number;
  rowIndex: number;
  linkUrl: string;
  rect: DOMRect;
}

export interface LinkPopoverProps {
  linkHover: LinkPopoverHoverState | null;
  linkEditUrl: string;
  linkEditing: boolean;
  onPopoverMouseEnter: () => void;
  onPopoverMouseLeave: () => void;
  onEditUrlChange: (value: string) => void;
  onEditSubmit: () => void;
  onEditCancel: () => void;
  onOpen: () => void;
  onCopy: () => void;
  /** Absent where the sheet can only be read, with `onRemove`. */
  onEditStart?: () => void;
  onRemove?: () => void;
}

export default function LinkPopover(props: LinkPopoverProps) {
  const {
    linkHover,
    linkEditUrl,
    linkEditing,
    onPopoverMouseEnter,
    onPopoverMouseLeave,
    onEditUrlChange,
    onEditSubmit,
    onEditCancel,
    onOpen,
    onCopy,
    onEditStart,
    onRemove,
  } = props;

  if (!linkHover) return null;

  return createPortal(
    <div
      className="spreadsheet-link-popup z-50 fixed rounded-lg border border-border bg-card shadow-md"
      style={{
        top: linkHover.rect.bottom + 4,
        left: linkHover.rect.left,
      }}
      onMouseEnter={onPopoverMouseEnter}
      onMouseLeave={onPopoverMouseLeave}
    >
      {linkEditing && onEditStart ? (
        <div className="spreadsheet-link-popup__edit flex items-center gap-1 p-1.5">
          <input
            className="spreadsheet-link-popup__input flex-1 h-7 px-2 bg-transparent border border-border rounded outline-none focus:border-primary min-w-[200px]"
            value={linkEditUrl}
            onChange={(e) => onEditUrlChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                onEditSubmit();
              } else if (e.key === "Escape") {
                onEditCancel();
              }
            }}
            autoFocus
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="off"
            spellCheck={false}
          />
          <Button
            variant="ghost"
            size="sm"
            className="spreadsheet-link-popup__save h-7 px-2"
            onClick={onEditSubmit}
          >
            Save
          </Button>
        </div>
      ) : (
        <div className="spreadsheet-link-popup__actions flex items-center gap-0.5 p-1">
          <a
            className="spreadsheet-link-popup__url flex items-center gap-1 h-7 px-2 text-primary hover:underline truncate max-w-[200px] cursor-pointer"
            onClick={onOpen}
          >
            <ExternalLink size={12} className="shrink-0" />
            <span className="truncate">{linkHover.linkUrl}</span>
          </a>
          <Button
            variant="ghost"
            size="sm"
            className="spreadsheet-link-popup__btn--copy h-7 w-7 px-0"
            onClick={onCopy}
            title="Copy link"
          >
            <Copy size={13} />
          </Button>
          {onEditStart && (
            <Button
              variant="ghost"
              size="sm"
              className="spreadsheet-link-popup__btn--edit h-7 w-7 px-0"
              onClick={onEditStart}
              title="Edit link"
            >
              <Pencil size={13} />
            </Button>
          )}
          {onRemove && (
            <Button
              variant="ghost"
              size="sm"
              className="spreadsheet-link-popup__btn--remove h-7 w-7 px-0"
              onClick={onRemove}
              title="Remove link"
            >
              <X size={13} />
            </Button>
          )}
        </div>
      )}
    </div>,
    document.body,
  );
}
