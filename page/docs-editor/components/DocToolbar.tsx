// Shared header/toolbar shell for every doc-type panel (Markdown, DBML, HTML,
// Docx, PDF, CSV, Excel). Before this, each panel hand-rolled its own bar with
// its own height, border token, and button styling, so the six viewers looked
// visibly different. This is the single place that shape is defined now.
//
// Height: var(--toolbar-height) per CLAUDE.md rule #15 (never hardcode h-8/etc).
// Border: border-b-[0.5px] border-header-border per
// docs/design/frontend/ui-guidelines.md "Horizontal Bar Height".

import type { ReactNode } from "react";

interface DocToolbarProps {
  children: ReactNode;
  className?: string;
}

export function DocToolbar({ children, className = "" }: DocToolbarProps) {
  return (
    <div
      className={`comp-doc-toolbar flex items-center gap-2 px-2.5 shrink-0 border-b-[0.5px] border-header-border ${className}`}
      style={{ height: "var(--toolbar-height)" }}
    >
      {children}
    </div>
  );
}

interface DocToolbarButtonProps {
  onClick?: () => void;
  active?: boolean;
  disabled?: boolean;
  title?: string;
  className?: string;
  children: ReactNode;
}

/** Standard 28px icon button for toolbar actions (zoom, toggle, find…). */
export function DocToolbarButton({
  onClick,
  active = false,
  disabled = false,
  title,
  className = "",
  children,
}: DocToolbarButtonProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={title}
      className={`comp-doc-toolbar__btn flex items-center justify-center w-7 h-7 rounded shrink-0 hover:bg-foreground/[0.06] disabled:opacity-70 disabled:pointer-events-none ${
        active ? "opacity-100 bg-foreground/[0.08]" : "opacity-70 hover:opacity-100"
      } ${className}`}
    >
      {children}
    </button>
  );
}

/** Vertical hairline between button groups. */
export function DocToolbarSeparator() {
  return <div className="comp-doc-toolbar__sep w-px h-4 bg-border mx-0.5 shrink-0" />;
}

/** Pushes everything after it to the right edge of the bar. */
export function DocToolbarSpacer() {
  return <div className="comp-doc-toolbar__spacer flex-1" />;
}

/** Filename label with the standard icon, used at the left of most headers.
 *  Capped at 40% of the bar so a long filename never crowds out the tools —
 *  the full name stays available via the hover title. */
export function DocToolbarTitle({
  icon,
  name,
  fullPath,
}: {
  icon?: ReactNode;
  name: string;
  fullPath?: string;
}) {
  return (
    <div
      className="comp-doc-toolbar__title-box flex items-center gap-2 min-w-0 shrink-0"
      style={{ maxWidth: "40%" }}
    >
      {icon}
      <span className="comp-doc-toolbar__title min-w-0 truncate font-medium" title={fullPath ?? name}>
        {name}
      </span>
    </div>
  );
}
