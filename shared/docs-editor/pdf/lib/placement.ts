// applets/pdf/src/lib/placement.ts
//
// Types for the interactive stamp-placement editor. The Utilities menu starts a
// placement with a lightweight payload (bytes / text); the viewer expands it
// into a full Placement with live position/size fractions (0..1 of the page
// box, so they survive zoom/fit), then commits it to PDF points on Apply.

/** Menu → viewer: begin placing an image/text stamp, or drawing a crop box. */
export type PdfPlacePayload =
  | { kind: "image"; imageBytes: number[]; imageName: string }
  | { kind: "text"; text: string }
  | { kind: "crop" };

export interface ImagePlacement {
  kind: "image";
  imageBytes: number[];
  imageName: string;
  url: string; // object URL for the live preview
  naturalW: number; // intrinsic pixels (for the pdf-lib drawImage scale)
  naturalH: number;
  xF: number; // top-left, fraction of page box
  yF: number;
  wF: number; // width, fraction of page box
}

export type PdfFontFamily = "helvetica" | "times" | "courier";

export interface TextPlacement {
  kind: "text";
  text: string;
  color: string;
  sizePt: number;
  font: PdfFontFamily;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  xF: number;
  yF: number;
}

export interface CropPlacement {
  kind: "crop";
  xF: number; // top-left + size, fraction of page box
  yF: number;
  wF: number;
  hF: number;
}

export type Placement = ImagePlacement | TextPlacement | CropPlacement;
