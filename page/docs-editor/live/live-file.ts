// One open file, seen together: sends what this person does and keeps who else is there.
// It never touches the document, a save, undo or the content cache. Without a stream (sync off,
// offline, no permission, a fifth open file, an older app) nothing is shown and nothing fails.

import type { EphemeralSnapshot, EphemeralStream } from "@rightplace/applet-sdk/v2";
import { cleanText, fitValue, readValue, shortHash, type LivePart, type LiveValue } from "./live-value.js";
import { letterOf, pictureOf, type PeerLabel } from "./peer-label.js";
import { createRoster } from "./roster.js";
import type { TextValue } from "./text-value.js";

/** Pointers and selections; the stream itself takes no more than this. */
export const MOVE_MS = 100;
/** Text that is being typed. */
export const TYPE_MS = 200;
const COLORS = 7;

export interface LivePerson { accountId: string; name: string; picture?: string | null; me?: boolean }
export interface LivePeer extends PeerLabel {
  /** One open file on one computer. */
  id: string;
  /** 0 to 6; a person has the same one everywhere. */
  color: number;
  lastActiveAt: number;
  /** The same object until the peer says something new. */
  value: LiveValue;
}

/** The shared text of the file, which travels in the same value as the cursor. */
export interface LiveText {
  /** The next value of its own, or null when the last one still says it all. */
  tick(now: number): TextValue | null;
  /** Everybody's text that is there now, and which computer each one is from. */
  receive(values: readonly TextValue[], devices: readonly string[], online: boolean): void;
  /** Its last word. */
  leave(): TextValue;
}
const TEXT_TICK_MS = 50;
/** The last word gets this long to go out before the stream is closed. */
const BYE_MS = 300;

/** One's own other computer, where RightPlace does not say its name. */
export const OTHER_COMPUTER = "You, on another computer";
export const SOMEONE = "Someone";

interface Known { deviceId: string; deviceName: string | null; raw: string; value: LiveValue }

/** RightPlace names only the devices of this person's own account, from its own list. */
function deviceNameOf(peer: object): string | null {
  const { deviceName } = peer as { deviceName?: unknown };
  return typeof deviceName === "string" ? cleanText(deviceName).trim().slice(0, 80) || null : null;
}


export class LiveFile {
  private stream: EphemeralStream | null = null;
  private stops: (() => void)[] = [];
  private closed = false;
  private part: LivePart = {};
  private partKey = "{}";
  private activity = 0;
  private sentAt = -Infinity;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private people: readonly LivePerson[] = [];
  private known = new Map<string, Known>();
  private roster = createRoster();
  private shown: readonly LivePeer[] = [];
  private listeners = new Set<() => void>();
  private text: LiveText | null = null;
  private textValue: TextValue | null = null;
  private textTimer: ReturnType<typeof setInterval> | null = null;

  constructor(open: () => Promise<EphemeralStream>, private readonly now: () => number = Date.now) {
    open().then(
      (stream) => {
        if (this.closed) {
          void stream.close().catch(() => undefined);
          return;
        }
        this.stream = stream;
        this.stops.push(stream.subscribe((snapshot) => this.receive(snapshot)));
        // "Here": the others learn that somebody is watching, and begin to send.
        this.send();
      },
      () => undefined,
    );
  }

  /** What this person points at now. Goes out at most every 100 ms, the newest wins. */
  publish(part: LivePart): void {
    const key = JSON.stringify(part);
    if (this.closed || key === this.partKey) return;
    this.part = part;
    this.partKey = key;
    this.activity++;
    if (this.known.size > 0) this.schedule();
  }

  /** From now on the file's text is shared too; null ends that. */
  setText(text: LiveText | null): void {
    if (this.closed || text === this.text) return;
    if (this.textTimer) clearInterval(this.textTimer);
    this.textTimer = null;
    // Whoever replaces it says something new; without one, the others need not wait for this to run out.
    this.textValue = text ? null : this.text?.leave() ?? null;
    this.text = text;
    if (!text) {
      if (this.textValue && this.stream) this.send();
      return;
    }
    this.textTimer = setInterval(() => this.beat(), TEXT_TICK_MS);
    this.hear();
    this.beat();
  }

  private beat(): void {
    if (!this.stream || !this.text) return;
    const value = this.text.tick(this.now());
    if (!value) return;
    this.textValue = value;
    this.send();
  }

  private hear(): void {
    if (!this.text || !this.stream) return;
    const peers = [...this.known.values()].filter(({ value }) => value.text);
    this.text.receive(peers.map(({ value }) => value.text!), peers.map(({ deviceId }) => deviceId), this.stream.snapshot().status === "ready");
  }

  /** Who can use this Resource. Names are taken from here only, never from a received value. */
  setPeople(people: readonly LivePerson[]): void {
    const before = this.who();
    this.people = people;
    if (this.stream && this.who() !== before) this.schedule();
    this.refresh(true);
  }

  /** The peers whose marks are drawn, at most 10. A stable array between notifications. */
  readonly peers = (): readonly LivePeer[] => this.shown;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  close(): void {
    if (this.closed) return;
    this.closed = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.stops.splice(0).forEach((stop) => stop());
    if (this.textTimer) clearInterval(this.textTimer);
    const stream = this.stream;
    this.stream = null;
    const end = () => void stream?.close().catch(() => undefined);
    const bye = this.text?.leave() ?? this.textValue;
    this.text = null;
    if (stream && bye && this.known.size > 0) {
      void stream.set({ v: 1, who: this.who(), n: this.activity, text: bye }).catch(() => undefined);
      setTimeout(end, BYE_MS);
    } else end();
    this.known.clear();
    this.refresh(false);
    this.listeners.clear();
  }

  private who(): string | null {
    return this.people.find((person) => person.me)?.accountId ?? null;
  }

  private schedule(): void {
    if (this.timer || this.closed || !this.stream) return;
    const gap = this.part.sheet?.edit ? TYPE_MS : MOVE_MS;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.send();
    }, Math.max(0, this.sentAt + gap - this.now()));
  }

  private send(): void {
    if (this.closed || !this.stream) return;
    this.sentAt = this.now();
    const alone = this.known.size === 0;
    const value = fitValue({ v: 1, who: this.who(), n: this.activity, ...(alone ? {} : this.part), ...(this.textValue ? { text: this.textValue } : {}) });
    void this.stream.set(value).catch(() => undefined);
  }

  private receive(snapshot: EphemeralSnapshot): void {
    if (this.closed) return;
    const wasAlone = this.known.size === 0;
    const next = new Map<string, Known>();
    for (const peer of snapshot.peers) {
      if (typeof peer?.peerId !== "string" || next.has(peer.peerId)) continue;
      const raw = JSON.stringify(peer.state) ?? "";
      const before = this.known.get(peer.peerId);
      const deviceName = deviceNameOf(peer);
      if (before?.raw === raw && before.deviceName === deviceName) {
        next.set(peer.peerId, before);
        continue;
      }
      const value = before?.raw === raw ? before.value : readValue(peer.state);
      if (value) next.set(peer.peerId, { deviceId: String(peer.deviceId ?? ""), deviceName, raw, value });
    }
    const renamed = [...next].some(([id, peer]) => this.known.get(id)?.deviceName !== peer.deviceName);
    const changed = next.size !== this.known.size || [...next].some(([id, peer]) => this.known.get(id) !== peer);
    this.known = next;
    if (wasAlone && next.size > 0) this.schedule();
    if (changed) this.refresh(renamed);
    this.hear();
  }

  private refresh(renamed: boolean): void {
    this.roster.update([...this.known].map(([id, { value }]) => ({ id, activity: value.n })), this.now());
    const before = new Map(this.shown.map((peer) => [peer.id, peer]));
    const next = this.roster.shown().map((id): LivePeer => {
      const { deviceId, deviceName, value } = this.known.get(id)!;
      const old = before.get(id);
      if (old && old.value === value && !renamed) return old;
      return { id, ...this.labelOf(value.who, deviceName), color: parseInt(shortHash(value.who ?? deviceId), 16) % COLORS, lastActiveAt: this.roster.lastActive(id), value };
    });
    if (next.length === this.shown.length && next.every((peer, i) => peer === this.shown[i])) return;
    this.shown = next;
    for (const listener of [...this.listeners]) listener();
  }

  private labelOf(who: string | null, deviceName: string | null): PeerLabel {
    const person = who ? this.people.find(({ accountId }) => accountId === who) : undefined;
    // The device decides: only this account's own ones have a name.
    if (deviceName || person?.me) return { name: deviceName ?? OTHER_COMPUTER };
    const name = (person && cleanText(person.name).trim().slice(0, 80)) || SOMEONE;
    return { name, picture: pictureOf(person?.picture), letter: letterOf(name) };
  }
}
