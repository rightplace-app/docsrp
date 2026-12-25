// Test only: several open editors, the live channel between them and file sync behind them, on a
// clock of its own. The channel loses, delays and cuts off; it repeats values and expires members
// the way RightPlace's does (100 ms, 15 s, a repeat every 10 s, a new peer id after a reconnect).
import { createHash } from "node:crypto";
import { TextSession, type FileText } from "./text-session.js";
import type { TextValue } from "./text-value.js";

/** Mulberry32: the same run for the same seed. */
export function random(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const fileOf = (text: string): FileText => ({ text, sha: createHash("sha256").update(text).digest("hex") });

export interface Weather { loss: number; least: number; most: number }
const EXPIRES_MS = 15_000;
const REPEAT_MS = 10_000;
const PUBLISH_MS = 20_000;
const STEP = 20;

interface Computer {
  name: string;
  session: TextSession;
  open: boolean;
  online: boolean;
  link: number;
  last: string | null;
  sentAt: number;
  seen: Map<string, { raw: string; order: number; until: number }>;
  disk: FileText;
  /** The server's version this disk comes from. */
  version: number;
  dirty: boolean;
  publishedAt: number;
}

export class World {
  now = 1_000_000;
  readonly computers = new Map<string, Computer>();
  copies: string[] = [];
  saves: { name: string; at: number }[] = [];
  values = 0;
  bytes = 0;
  largest = 0;
  private order = 0;
  private server: FileText;
  private version = 0;
  private due: { at: number; run: () => void }[] = [];

  constructor(readonly next: () => number, text: string, public weather: Weather = { loss: 0, least: 30, most: 120 }) {
    this.server = fileOf(text);
  }

  open(name: string, options: { canWrite?: boolean; disk?: string } = {}): Computer {
    const old = this.computers.get(name);
    const disk = options.disk === undefined ? old?.disk ?? this.server : fileOf(options.disk);
    const id = Math.floor(this.next() * 2 ** 48).toString(16).padStart(12, "0").slice(0, 10);
    const computer: Computer = {
      name, session: new TextSession(id, disk, options.canWrite ?? true, this.now), open: true, online: true, link: 0, last: null, sentAt: 0, seen: new Map(),
      disk, version: old?.version ?? this.version, dirty: old?.dirty ?? false, publishedAt: old?.publishedAt ?? -Infinity,
    };
    this.computers.set(name, computer);
    return computer;
  }
  at(name: string): Computer {
    return this.computers.get(name)!;
  }
  /** Closes the page; RightPlace goes on and still publishes what is on the disk. */
  close(name: string): void {
    const computer = this.at(name);
    const text = computer.session.closing();
    if (text !== null) {
      computer.disk = fileOf(text);
      computer.dirty = true;
      computer.session.saved(text, computer.disk.sha);
    }
    this.send(computer, computer.session.leave());
    computer.open = false;
  }
  /** The computer is gone at once; what it had not published stays there. */
  crash(name: string): void {
    const computer = this.at(name);
    computer.open = false;
    computer.online = false;
  }
  cut(name: string): void {
    this.at(name).online = false;
    this.at(name).session.setOnline(false);
  }
  reconnect(name: string): void {
    const computer = this.at(name);
    computer.online = true;
    computer.session.setOnline(true);
    computer.link++;
    if (computer.last) this.deliver(computer, computer.last);
  }
  /** Another program on this computer writes the file. */
  write(name: string, text: string): void {
    const computer = this.at(name);
    computer.disk = fileOf(text);
    computer.dirty = true;
    this.later(100, () => computer.open && computer.session.file(computer.disk, false));
  }

  private later(ms: number, run: () => void): void {
    this.due.push({ at: this.now + ms, run });
  }

  private send(computer: Computer, value: TextValue): void {
    const raw = JSON.stringify(value);
    this.values++;
    this.bytes += raw.length;
    this.largest = Math.max(this.largest, new TextEncoder().encode(raw).length);
    computer.last = raw;
    this.deliver(computer, raw);
  }

  private deliver(from: Computer, raw: string): void {
    from.sentAt = this.now;
    if (!from.online) return;
    const order = ++this.order;
    const peer = `${from.name}/${from.link}/${from.session.id}`;
    for (const to of this.computers.values()) {
      if (to === from || this.next() < this.weather.loss) continue;
      this.later(this.weather.least + this.next() * (this.weather.most - this.weather.least), () => {
        if (!to.open || !to.online || (to.seen.get(peer)?.order ?? -1) >= order) return;
        to.seen.set(peer, { raw, order, until: this.now + EXPIRES_MS });
        this.show(to);
      });
    }
  }
  private show(to: Computer): void {
    to.session.receive([...to.seen.values()].map(({ raw }) => JSON.parse(raw)));
  }

  /** File sync: one version after another; who publishes over a version it has not seen makes a copy. */
  private sync(computer: Computer): void {
    if (!computer.online || !computer.dirty || this.now - computer.publishedAt < PUBLISH_MS) return;
    computer.publishedAt = this.now;
    computer.dirty = false;
    if (computer.disk.sha === this.server.sha) {
      computer.version = this.version;
      return;
    }
    if (computer.version !== this.version) {
      this.copies.push(computer.disk.text);
      this.arrive(computer);
      return;
    }
    this.server = computer.disk;
    computer.version = ++this.version;
    for (const other of this.computers.values()) if (other !== computer) this.later(300 + this.next() * 1_200, () => this.arrive(other));
  }
  private arrive(computer: Computer): void {
    if (!computer.online || computer.version === this.version || computer.dirty) return;
    computer.version = this.version;
    if (computer.disk.sha === this.server.sha) return;
    computer.disk = this.server;
    if (computer.open) computer.session.file(this.server, true);
  }

  run(ms: number, each?: () => void): void {
    for (const end = this.now + ms; this.now < end;) {
      this.now += STEP;
      const due = this.due.filter((one) => one.at <= this.now).sort((a, b) => a.at - b.at);
      this.due = this.due.filter((one) => one.at > this.now);
      for (const one of due) one.run();
      for (const computer of this.computers.values()) {
        this.sync(computer);
        this.arrive(computer);
        if (!computer.open) continue;
        let gone = false;
        for (const [peer, { until }] of computer.seen) if (until <= this.now) gone = computer.seen.delete(peer);
        if (gone) this.show(computer);
        const { value, save } = computer.session.tick(this.now);
        if (value) this.send(computer, value);
        else if (computer.last && this.now - computer.sentAt >= REPEAT_MS) this.deliver(computer, computer.last);
        if (save) {
          this.later(20, () => {
            if (computer.disk.sha !== save.over) { computer.session.saveRefused(); return; }
            computer.disk = fileOf(save.text);
            computer.dirty = true;
            this.saves.push({ name: computer.name, at: this.now });
            computer.session.saved(save.text, computer.disk.sha);
          });
        }
      }
      each?.();
    }
  }

  texts(): string[] {
    return [...this.computers.values()].filter(({ open }) => open).map(({ session }) => session.text);
  }
  get file(): string {
    return this.server.text;
  }
}

/** People who type letters that exist only once, so that a missing or doubled one is seen. */
export class Typists {
  readonly typed = new Map<string, string>();
  readonly deleted = new Set<string>();
  private readonly carets = new Map<string, string | null>();
  private fresh = 0x4e00;

  constructor(private readonly world: World) {}

  letters(count: number): string {
    if (this.fresh + count > 0x9fff) this.fresh = 0xac00;
    return Array.from({ length: count }, () => String.fromCharCode(this.fresh++)).join("");
  }
  /** One keystroke: goes on behind the last letter, sometimes elsewhere, sometimes deletes. */
  key(name: string): void {
    const { next } = this.world;
    const { session, open } = this.world.at(name);
    if (!open) return;
    const text = session.text;
    if (next() < 0.12 && text.length) {
      const at = Math.floor(next() * text.length);
      if (session.edit(at, at + 1, "")) this.deleted.add(text[at]);
      return;
    }
    const caret = this.carets.get(name);
    const found = caret ? text.indexOf(caret) : -1;
    const at = found < 0 || next() < 0.04 ? Math.floor(next() * (text.length + 1)) : found + 1;
    const letter = this.letters(1);
    if (!session.edit(at, at, letter)) return;
    this.typed.set(letter, name);
    this.carets.set(name, letter);
  }
  /** What is wrong with `text`; letters of `lost` people may be missing. */
  faults(text: string, base: string, lost: readonly string[] = []): string[] {
    const seen = new Map<string, number>();
    for (const letter of text) seen.set(letter, (seen.get(letter) ?? 0) + 1);
    const faults: string[] = [];
    for (const [letter, name] of [...[...base].map((one): [string, string] => [one, "file"]), ...this.typed]) {
      const times = seen.get(letter) ?? 0;
      seen.delete(letter);
      if (times > 1) faults.push(`${name}: a letter ${times} times`);
      if (this.deleted.has(letter) ? times > 0 && !lost.length : times === 0 && !lost.includes(name)) faults.push(`${name}: a letter ${times ? "came back" : "is missing"}`);
    }
    if (seen.size) faults.push(`${seen.size} unknown letters`);
    return faults;
  }
}
