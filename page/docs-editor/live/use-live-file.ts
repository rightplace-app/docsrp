import { createContext, useEffect, useState, useSyncExternalStore } from "react";
import { useAppletVisibility, type AppletCtx } from "@rightplace/applet-sdk/v2";
// Namespace import: an older RightPlace has no `usePeople`, and a named import would keep the page from loading.
import * as RPUI from "@rightplace/ui";
import { LiveFile, type LivePeer, type LivePerson } from "./live-file.js";
import { streamName } from "./live-value.js";

interface People { people: readonly LivePerson[] }
const NOBODY: People = { people: [] };
const usePeople = (RPUI as { usePeople?: (ctx: object) => People }).usePeople ?? (() => NOBODY);

/**
 * The file this view shows, seen together with whoever else has it open. `relativePath` is its path
 * inside the Docs folder; null while no such file is shown. A hidden view leaves: a computer has room
 * for four of these streams in one Resource.
 */
export function useLiveFile(ctx: AppletCtx, relativePath: string | null): LiveFile | null {
  const visible = useAppletVisibility() === "visible";
  const { people } = usePeople(ctx);
  const [live, setLive] = useState<LiveFile | null>(null);
  const ephemeral = ctx.sdk?.ephemeral;

  useEffect(() => {
    if (!ephemeral || !relativePath || !visible) return;
    const file = new LiveFile(async () => ephemeral.open(await streamName(relativePath)));
    setLive(file);
    return () => {
      file.close();
      setLive(null);
    };
  }, [ephemeral, relativePath, visible]);

  useEffect(() => { live?.setPeople(people); }, [live, people]);
  return live;
}

const NO_PEERS: readonly LivePeer[] = [];
const noPeers = () => NO_PEERS;
const never = () => () => undefined;

export function useLivePeers(live: LiveFile | null): readonly LivePeer[] {
  return useSyncExternalStore(live?.subscribe ?? never, live?.peers ?? noPeers, noPeers);
}

/** The open sheet's file, for the grid deep inside the spreadsheet page. */
export const LiveSheetFile = createContext<LiveFile | null>(null);
