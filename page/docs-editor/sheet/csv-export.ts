import { callMethod } from "../../host.js";
import { pathBasename } from "../lib/path-utils.js";

export interface CsvExportPacket {
  text: string;
  next: number;
  total: number;
  revision: string;
  done: boolean;
}

type ReadCsvPacket = (offset: number, revision?: string) => Promise<CsvExportPacket>;

async function transferCsv(read: ReadCsvPacket, write: (text: string, end: number) => void | Promise<void>) {
  const encoder = new TextEncoder();
  let revision: string | undefined;
  let total: number | undefined;
  let offset = 0;
  for (;;) {
    const packet = await read(offset, revision);
    if (revision && (packet.revision !== revision || packet.total !== total)) {
      throw new Error("The CSV changed during export.");
    }
    const size = typeof packet.text === "string" ? encoder.encode(packet.text).byteLength : -1;
    if (!packet.revision || !Number.isSafeInteger(packet.total) || !Number.isSafeInteger(packet.next)
      || size < 0 || packet.next !== offset + size || packet.next > packet.total
      || packet.done !== (packet.next === packet.total) || (!packet.done && size === 0)) {
      throw new Error("The CSV export returned an incomplete packet.");
    }
    revision = packet.revision;
    total = packet.total;
    if (size > 0) await write(packet.text, packet.next);
    if (packet.done) return packet.total;
    offset = packet.next;
  }
}

/**
 * Save the export where the user chooses (the system Save dialog, backend `saveTextAs`); `path`
 * names the suggested file. A frame cannot write to a path it was only given.
 */
export async function saveCsvExport(_manifestId: string, path: string, read: ReadCsvPacket) {
  const blob = await downloadCsvBlob(read);
  const saved = await callMethod<{ path?: string } | null>("@rightplace/docs.saveTextAs", {
    text: await blob.text(),
    defaultFileName: pathBasename(path),
    filters: [{ name: "CSV Files", extensions: ["csv"] }],
  });
  return saved?.path ? { savedTo: saved.path } : null;
}

export async function downloadCsvBlob(read: ReadCsvPacket) {
  const parts: string[] = [];
  await transferCsv(read, (part) => { parts.push(part); });
  return new Blob(parts, { type: "text/csv;charset=utf-8" });
}
