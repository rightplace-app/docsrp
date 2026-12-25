// Whose marks are shown: at most 10, those who were active last (owner, 2026-12-24).

export const SHOWN = 10;
/** Somebody active gives up the place only after being still this long, or the marks of twelve busy
 *  people would come and go all the time. */
export const HOLD_MS = 3_000;

export interface Roster {
  /** `activity` is the peer's own counter. When it changed is taken from this computer's clock. */
  update(peers: readonly { id: string; activity: number }[], now: number): void;
  /** Ids of the shown peers, in the order they got their place. */
  shown(): readonly string[];
  lastActive(id: string): number;
}

export function createRoster(limit = SHOWN, holdMs = HOLD_MS): Roster {
  let known = new Map<string, { activity: number; at: number }>();
  let shown: string[] = [];
  const at = (id: string) => known.get(id)?.at ?? 0;

  return {
    update(peers, now) {
      const next: typeof known = new Map();
      for (const { id, activity } of peers) {
        const before = known.get(id);
        next.set(id, before?.activity === activity ? before : { activity, at: now });
      }
      known = next;
      shown = shown.filter((id) => known.has(id));
      const waiting = [...known.keys()].filter((id) => !shown.includes(id)).sort((a, b) => at(b) - at(a));
      while (shown.length < limit && waiting.length) shown.push(waiting.shift()!);
      for (const id of waiting) {
        const stillest = shown.reduce((a, b) => (at(b) < at(a) ? b : a));
        if (at(id) <= at(stillest) || now - at(stillest) < holdMs) break;
        shown[shown.indexOf(stillest)] = id;
      }
    },
    shown: () => shown,
    lastActive: at,
  };
}
