import { forwardRef } from "react";
import type { LucideIcon, LucideProps } from "lucide-react";

/** The "Copy context" icon: brackets around a target dot. RightPlace draws this action the same way
 *  everywhere, and nothing else uses it. A host sidebar menu gets it by its name, "CopyContext". */
export const CopyContextIcon: LucideIcon = forwardRef<SVGSVGElement, LucideProps>(
  function CopyContextIcon({ size = 24, color = "currentColor", strokeWidth = 2, absoluteStrokeWidth: _abs, ...rest }, ref) {
    return (
      <svg ref={ref} xmlns="http://www.w3.org/2000/svg" width={size} height={size} viewBox="0 0 24 24"
        fill="none" stroke={color} strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round"
        aria-hidden="true" {...rest}>
        <path d="M8 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h3" />
        <path d="M16 3h3a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-3" />
        <circle cx="12" cy="12" r="4" fill="#16a34a" stroke="none" />
      </svg>
    );
  },
);
CopyContextIcon.displayName = "CopyContext";
