// applets/pdf/src/components/icons.tsx
//
// Custom viewer-toolbar icons (lucide has no exact matches):
//  - FitWidthIcon  : a page with a horizontal double-arrow (fit to width)
//  - FitHeightIcon : a page with a vertical double-arrow (fit to height)
//  - ScrollIcon    : facing brackets = continuous / enable scrolling
// Drawn in the lucide style (24x24, stroke, currentColor) so they sit flush
// next to the lucide icons in the toolbar.

interface IconProps {
  className?: string;
}

function base(children: React.ReactNode, className?: string) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      {children}
    </svg>
  );
}

export function FitWidthIcon({ className }: IconProps) {
  return base(
    <>
      <rect x="4" y="3" width="16" height="18" rx="2" />
      <path d="M7 12h10" />
      <path d="M9 10l-2 2 2 2" />
      <path d="M15 10l2 2-2 2" />
    </>,
    className,
  );
}

export function FitHeightIcon({ className }: IconProps) {
  return base(
    <>
      <rect x="4" y="3" width="16" height="18" rx="2" />
      <path d="M12 7v10" />
      <path d="M10 9l2-2 2 2" />
      <path d="M10 15l2 2 2-2" />
    </>,
    className,
  );
}

export function ScrollIcon({ className }: IconProps) {
  // Top "U" (open up) + bottom "∩" (open down) with a diagonal fold in the
  // bottom-right — the continuous-scroll motif.
  return base(
    <>
      <path d="M7 4v6h10V4" />
      <path d="M7 20v-6h10v6" />
      <path d="M12 14l5 6" />
    </>,
    className,
  );
}
