// applets/pdf/src/lib/pdfjs.ts
//
// pdf.js (v6) setup for the CEF webview. The worker is bundled via Vite's
// ?url import. Rendering is the alpha path; PDFium (native) is the documented
// post-alpha upgrade for large-PDF rendering perf.

import * as pdfjsLib from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";

pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl;

export { pdfjsLib };
