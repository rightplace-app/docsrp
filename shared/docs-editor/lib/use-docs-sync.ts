// Reads the folder's sync status and per-file states for the Docs sync screens, and re-reads
// them on `resource-sync-changed` (changes since the last revision; a reset or a new epoch reads
// the listing in full). Absent client (no K5 surface, no grant) means no sync UI.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  EMPTY_FILE_STATES,
  docsSyncClient,
  readAllFileStates,
  readFileStateChanges,
  type DocsSyncClient,
  type DeclineOutcome,
  type FolderOccupancy,
  type MergeOutcome,
  type FileStatesView,
  type MassDeleteDecision,
  type RepairOutcome,
  type SyncStatus,
} from "./docs-sync.js";

export interface DocsSync {
  status: SyncStatus;
  files: FileStatesView;
  busy: boolean;
  enable(): Promise<void>;
  disable(): Promise<void>;
  resolveMassDelete(decision: MassDeleteDecision): Promise<void>;
  /** Folder placement (§ P): the host has folderOccupancy and requestMerge. Without them no banner is shown. */
  canAdopt: boolean;
  folderOccupancy(): Promise<FolderOccupancy | null>;
  /** Core draws the confirm and merges on OK. */
  requestMerge(): Promise<MergeOutcome>;
  /** The host can relocate a held Resource to a folder of its own ("Use a separate folder"). */
  canDecline: boolean;
  declineAdopt(): Promise<DeclineOutcome>;
  /** The host can repair sync from this device (Core draws the confirm). */
  canRepair: boolean;
  repair(): Promise<RepairOutcome>;
  /** Reads the file-state changes now (one read at a time, as for an event). */
  refresh(): Promise<void>;
}

export function useDocsSync(sdk: unknown, resourceId: string | undefined): DocsSync | null {
  const [client, setClient] = useState<DocsSyncClient | null>(null);
  const [status, setStatus] = useState<SyncStatus | null>(null);
  const [files, setFiles] = useState<FileStatesView>(EMPTY_FILE_STATES);
  const [busy, setBusy] = useState(false);
  const filesRef = useRef(files);
  filesRef.current = files;
  const readingRef = useRef<Promise<void> | null>(null);
  const againRef = useRef(false);

  useEffect(() => {
    let live = true;
    setClient(null);
    setStatus(null);
    setFiles(EMPTY_FILE_STATES);
    if (!resourceId) return;
    void docsSyncClient(sdk).then((c) => {
      if (live) setClient(c);
    });
    return () => {
      live = false;
    };
  }, [sdk, resourceId]);

  const read = useCallback(
    async (full: boolean) => {
      if (!client) return;
      // One read at a time; events during a read cause one more read after it.
      if (readingRef.current) {
        againRef.current = true;
        return readingRef.current;
      }
      const run = (async () => {
        try {
          const next = await client.status();
          setStatus(next);
          if (!next.enabled) {
            setFiles(EMPTY_FILE_STATES);
          } else {
            setFiles(full ? await readAllFileStates(client) : await readFileStateChanges(client, filesRef.current));
          }
        } catch (error) {
          // Not granted or not available on this host: no sync UI, nothing else changes.
          console.warn("[docs-sync] read failed", error instanceof Error ? error.message : String(error));
          setStatus(null);
        } finally {
          readingRef.current = null;
          if (againRef.current) {
            againRef.current = false;
            void read(false);
          }
        }
      })();
      readingRef.current = run;
      return run;
    },
    [client],
  );

  useEffect(() => {
    if (!client) return;
    let dispose: (() => void) | null = null;
    let live = true;
    void read(true);
    void client.onChanged(() => void read(false)).then((d) => {
      if (live) dispose = d;
      else d();
    });
    return () => {
      live = false;
      dispose?.();
    };
  }, [client, read]);

  const act = useCallback(
    async <T,>(fn: (c: DocsSyncClient) => Promise<T>): Promise<T | undefined> => {
      if (!client) return undefined;
      setBusy(true);
      try {
        return await fn(client);
      } finally {
        setBusy(false);
        await read(true);
      }
    },
    [client, read],
  );

  const enable = useCallback(async (): Promise<void> => {
    await act((c) => c.enable());
  }, [act]);
  const disable = useCallback(async (): Promise<void> => {
    await act((c) => c.disable());
  }, [act]);
  const resolveMassDelete = useCallback(
    (decision: MassDeleteDecision) =>
      act(async (c) => {
        const token = status?.massDelete?.reviewToken;
        if (token) await c.resolveMassDelete(token, decision);
      }),
    [act, status],
  );

  const canAdopt = !!(client?.folderOccupancy && client.requestMerge);
  const canDecline = !!client?.declineAdopt;
  const declineAdopt = useCallback(
    async (): Promise<DeclineOutcome> =>
      (await act(async (c) => (c.declineAdopt ? (await c.declineAdopt()).outcome : "none"))) ?? "none",
    [act],
  );
  const folderOccupancy = useCallback(async () => (client?.folderOccupancy ? client.folderOccupancy() : null), [client]);
  const requestMerge = useCallback(
    async (): Promise<MergeOutcome> =>
      (await act(async (c) => (c.requestMerge ? (await c.requestMerge()).outcome : "none"))) ?? "none",
    [act],
  );

  const canRepair = !!client?.repair;
  const repair = useCallback(
    async (): Promise<RepairOutcome> =>
      (await act(async (c) => (c.repair ? (await c.repair()).outcome : "unavailable"))) ?? "unavailable",
    [act],
  );

  const refresh = useCallback(async (): Promise<void> => {
    await read(false);
  }, [read]);

  return useMemo(
    () =>
      client && status
        ? { status, files, busy, enable, disable, resolveMassDelete, canAdopt, folderOccupancy, requestMerge, canDecline, declineAdopt, canRepair, repair, refresh }
        : null,
    [client, status, files, busy, enable, disable, resolveMassDelete, canAdopt, folderOccupancy, requestMerge, canDecline, declineAdopt, canRepair, repair, refresh],
  );
}
