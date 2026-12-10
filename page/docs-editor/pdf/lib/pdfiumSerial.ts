// applets/pdf/src/lib/pdfiumSerial.ts
//
// Single-flight queue for every PDFium-backed call (renderPage / pageCount)
// across BOTH the viewer and the pages widget. PDFium is not safe under
// concurrent operations (see the reference_pdfium_singleton_exactly_once_init
// note + the Rust PDFIUM_OP_LOCK): overlapping render calls segfault the host.
// This module-level chain serializes them in the (trusted, same-document)
// bundle so the viewer's main render and the widget's thumbnail renders never
// overlap; the Rust op-lock is the cross-process backstop for agent callers.

let chain: Promise<unknown> = Promise.resolve();

export function pdfiumSerial<T>(fn: () => Promise<T>): Promise<T> {
  const run = chain.then(fn, fn);
  chain = run.then(
    () => undefined,
    () => undefined,
  );
  return run as Promise<T>;
}
