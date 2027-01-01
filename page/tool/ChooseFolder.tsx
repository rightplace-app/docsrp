// The start of a tool tab: the person chooses a folder, or drops one on the page. It opens for this tab
// only; nothing is added to the project (`ctx.sdk.toolFolder`, kept by RightPlace). Local Folder, Code and
// Docs each carry this file.

import { useCallback, useEffect, useState } from "react";
import type { AppletCtx, ToolFolder } from "@rightplace/applet-sdk/v2";
import { Button } from "@rightplace/ui";
import { FolderOpen } from "lucide-react";

const words = (error: unknown) => (error instanceof Error ? error.message : String((error as { message?: unknown } | null)?.message ?? error));

/** `undefined` until RightPlace said whether this tab has a folder open already. */
export function useToolFolder(ctx: AppletCtx, profileId: string) {
  const [folder, setFolder] = useState<ToolFolder | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const api = ctx.sdk.toolFolder;
  useEffect(() => {
    if (!api) { setFolder(null); return; }
    let live = true;
    api.current().catch(() => null).then((open) => { if (live) setFolder((chosen) => chosen ?? open); });
    return () => { live = false; };
  }, [api]);
  const open = useCallback((asked: Promise<ToolFolder | null>) => {
    setError(null);
    asked.then((chosen) => { if (chosen) setFolder(chosen); }, (failed) => {
      const text = words(failed);
      setError(text.includes("drop_one_folder") ? "Drop one folder here, not files or several folders." : text);
    });
  }, []);
  const choose = () => {
    if (api) open(api.choose({ profileId }));
    else setError("This RightPlace cannot open a folder here yet. Update RightPlace.");
  };
  const waiting = folder === null;
  useEffect(() => {
    if (!waiting || !api) return;
    return ctx.sdk.drops?.on((drop) => open(api.drop({ profileId, receiptId: drop.receiptId })));
  }, [api, ctx, open, profileId, waiting]);
  return { folder, error, choose };
}

export function ChooseFolder({ ctx, title, note, error, onChoose }: {
  ctx: AppletCtx;
  title: string;
  note: string;
  error: string | null;
  onChoose(): void;
}) {
  const [over, setOver] = useState(false);
  useEffect(() => ctx.sdk.drops?.onOver?.((point) => setOver(point !== null)), [ctx]);
  return (
    <div className={`comp-choose-folder flex h-full w-full flex-col items-center justify-center gap-3 bg-background p-6 text-center ${over ? "comp-choose-folder--over outline-2 -outline-offset-8 outline-dashed outline-primary" : ""}`}>
      <FolderOpen className="comp-choose-folder__icon size-8 opacity-70" aria-hidden />
      <h2 className="comp-choose-folder__title text-lg font-medium">{title}</h2>
      <p className="comp-choose-folder__note max-w-md opacity-70">{note}</p>
      <Button className="comp-choose-folder__button" onClick={onChoose}>Choose folder</Button>
      {error && <p role="alert" className="comp-choose-folder__error max-w-md break-words text-destructive">{error}</p>}
    </div>
  );
}
