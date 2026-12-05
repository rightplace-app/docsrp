import { hostInvoke } from "@rightplace/applet-host-compat/host-invoke";
import { pathDirname } from "../lib/path-utils.js";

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

export async function saveCsvExport(manifestId: string, path: string, read: ReadCsvPacket) {
  const parent = pathDirname(path);
  const basePath = /^[a-z]:$/i.test(parent) ? parent + path[2] : parent;
  const { sessionId } = await hostInvoke<{ sessionId: string }>("cmd_fs_stream_begin_write", {
    path,
    basePath,
    manifestId,
    overwrite: true,
  });
  try {
    const total = await transferCsv(read, async (content, end) => {
      const { bytesWritten } = await hostInvoke<{ bytesWritten: number }>("cmd_fs_stream_append_text", {
        sessionId, manifestId, content,
      });
      if (bytesWritten !== end) throw new Error("Could not write the complete CSV export.");
    });
    const saved = await hostInvoke<{ bytesWritten: number; path: string }>("cmd_fs_stream_commit_write", {
      sessionId, manifestId,
    });
    if (saved.bytesWritten !== total) throw new Error("The saved CSV size did not match the export.");
    return { savedTo: saved.path };
  } catch (error) {
    await hostInvoke("cmd_fs_stream_abort_write", { sessionId, manifestId }).catch(() => {});
    throw error;
  }
}

export async function downloadCsvBlob(read: ReadCsvPacket) {
  const parts: string[] = [];
  await transferCsv(read, (part) => { parts.push(part); });
  return new Blob(parts, { type: "text/csv;charset=utf-8" });
}
