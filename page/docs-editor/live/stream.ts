// Messages that arrive, over a channel that only keeps each sender's latest value.
//
// A value can be missed, so a sender keeps its messages in the value, cut into numbered pieces,
// until everybody has said they arrived. A long message does not hold up a short one: their
// pieces take turns, and a message is delivered when its last piece is there. Whoever misses
// pieces that nobody keeps any more is told so (`gap`) and asks for the whole state instead.
//
// No clock, timer or network in here: `tick` is given the time and returns what to send.
// Design: rightplace-project
// docs/proposals/2026-12-24-live-cursors-and-co-editing.md 6.2.

/** What a sender puts into its live value. */
export interface StreamValue {
  /** Goes up with every value sent; a repeated value has the same one. */
  t: number;
  /** The oldest piece the sender still keeps. */
  b: number;
  /** Number of `parts[0]`. */
  f: number;
  parts: string[];
  /** For each member: the piece expected next from it. */
  ack: Record<string, number>;
}

export interface Received { from: string; text: string }
export interface StreamEvents {
  messages: Received[];
  /** Members whose earlier pieces are gone: their state has to be asked for. */
  gaps: string[];
}

/** The fastest a value may be replaced. */
export const SEND_MS = 100;
/** An answer that has nothing else to travel with waits this long. */
export const ACK_MS = 1_000;
/** No answer for this long: the pieces are sent again. */
export const RETRY_MS = 1_600;
/** The same for full values, which are answered at once. */
export const RETRY_FULL_MS = 700;
/** A member that confirms nothing for this long is no longer waited for. It will see a gap. */
export const LAG_MS = 4_000;
const PIECE_CHARS = 700;
/** Pieces sent and not yet confirmed, at most: what one lost value can hold up. */
const OPEN_CHARS = 8_000;
/** Pieces kept from a sender while an earlier one is missing. */
const AHEAD = 400;

const MIDDLE = "-";
const LAST = ".";

interface Piece { text: string; sentAt: number; full: boolean }
interface Outgoing { no: number; rest: string; started: boolean }
interface Peer {
  /** Expected next from it. */
  next: number;
  ahead: Map<number, string>;
  open: Map<string, string>;
  /** The end of what it has sent, as far as was seen. */
  end: number;
  t: number;
  /** What it confirmed of ours, and since when that has not moved although something was open. */
  acked: number | null;
  waitingSince: number;
  ackDueAt: number;
}

const length = (parts: readonly string[]): number => parts.reduce((sum, part) => sum + part.length + 3, 0);

export class ReliableStream {
  private t = 0;
  private base = 0;
  /** `pieces[i]` has the number `base + i`. */
  private pieces: Piece[] = [];
  private short: Outgoing[] = [];
  private long: Outgoing[] = [];
  private turn = false;
  private messages = 0;
  private sentAt = -Infinity;
  private dirty = true;
  private peers = new Map<string, Peer>();

  constructor(readonly id: string) {}

  /** No short message waits: a good moment to hand over what was typed meanwhile. */
  get idle(): boolean {
    return !this.short.length;
  }
  /** This member has said that it has everything of ours. */
  hasAll(id: string): boolean {
    return !this.short.length && !this.long.length && (this.peers.get(id)?.acked ?? -1) >= this.base + this.pieces.length;
  }

  /** Everything this member has sent, as far as was seen, is here. */
  complete(id: string): boolean {
    const peer = this.peers.get(id);
    return !!peer && peer.next >= peer.end;
  }

  /** How far a member's pieces have come. */
  received(id: string): number {
    const peer = this.peers.get(id);
    return peer ? peer.next + peer.ahead.size : 0;
  }

  /** Returns the message's number. */
  push(text: string): number {
    const message = { no: this.messages++, rest: text, started: false };
    (text.length <= PIECE_CHARS ? this.short : this.long).push(message);
    return message.no;
  }

  /** Something else in the value changed: it goes out with the next `tick`. */
  touch(): void {
    this.dirty = true;
  }

  /** The values that are there now, one or more of each member. Who is not in it has left. */
  receive(values: readonly { id: string; stream: StreamValue }[], now: number): StreamEvents {
    const events: StreamEvents = { messages: [], gaps: [] };
    const present = new Set(values.map(({ id }) => id));
    for (const id of [...this.peers.keys()]) if (!present.has(id)) this.peers.delete(id);
    // An old connection's value can still lie beside the new one's: the older first.
    for (const { id, stream } of [...values].sort((a, b) => a.stream.t - b.stream.t)) {
      if (id === this.id) continue;
      let peer = this.peers.get(id);
      if (!peer) {
        peer = { next: 0, ahead: new Map(), open: new Map(), end: 0, t: -1, acked: null, waitingSince: now, ackDueAt: Infinity };
        this.peers.set(id, peer);
        this.dirty = true;
      }
      if (stream.t <= peer.t) continue;
      peer.t = stream.t;
      this.confirmed(peer, stream.ack[this.id], now);
      this.take(id, peer, stream, now, events);
    }
    this.trim(now);
    return events;
  }

  private confirmed(peer: Peer, upTo: number | undefined, now: number): void {
    if (upTo === undefined || upTo > this.base + this.pieces.length || (peer.acked !== null && upTo <= peer.acked)) return;
    peer.acked = upTo;
    peer.waitingSince = now;
  }

  private take(id: string, peer: Peer, stream: StreamValue, now: number, events: StreamEvents): void {
    if (stream.b > peer.next) {
      peer.next = stream.b;
      for (const no of [...peer.ahead.keys()]) if (no < peer.next) peer.ahead.delete(no);
      peer.open.clear();
      events.gaps.push(id);
    }
    peer.end = Math.max(peer.end, stream.b, stream.f + stream.parts.length);
    stream.parts.forEach((part, i) => {
      const no = stream.f + i;
      if (no >= peer.next && no < peer.next + AHEAD) peer.ahead.set(no, part);
    });
    for (let part = peer.ahead.get(peer.next); part !== undefined; part = peer.ahead.get(peer.next)) {
      peer.ahead.delete(peer.next++);
      const text = this.join(peer, part);
      if (text !== null) events.messages.push({ from: id, text });
    }
    if (!stream.parts.length) return;
    // Pieces came, also ones we had: our answer may be what got lost.
    const full = length(stream.parts) > PIECE_CHARS / 2;
    peer.ackDueAt = Math.min(peer.ackDueAt, full ? now : now + ACK_MS);
  }

  /** `<message>-text` or, for the last piece, `<message>.text`. The first is marked with `+`. */
  private join(peer: Peer, part: string): string | null {
    const found = /^(\+?)([0-9a-z]+)([-.])/.exec(part);
    if (!found) return null;
    const [head, first, message, kind] = found;
    const before = first ? "" : peer.open.get(message);
    if (before === undefined) return null; // its start is in the gap
    const text = before + part.slice(head.length);
    if (kind === MIDDLE) {
      peer.open.set(message, text);
      return null;
    }
    peer.open.delete(message);
    return text;
  }

  /** Lets go of what every member has, except those that stopped answering. */
  private trim(now: number): void {
    const unsent = this.pieces.findIndex((piece) => piece.sentAt === -Infinity);
    const sent = this.base + (unsent < 0 ? this.pieces.length : unsent);
    let upTo = sent;
    for (const peer of this.peers.values()) {
      const acked = peer.acked ?? 0;
      if (acked >= sent) peer.waitingSince = now;
      else if (now - peer.waitingSince <= LAG_MS) upTo = Math.min(upTo, Math.max(acked, this.base));
    }
    this.pieces.splice(0, upTo - this.base);
    this.base = upTo;
  }

  private open(): number {
    return this.pieces.reduce((sum, piece) => sum + piece.text.length, 0);
  }

  /** Cuts the next piece; short messages and the long one take turns. */
  private cut(): boolean {
    const queue = this.short.length && (!this.long.length || !this.turn) ? this.short : this.long;
    this.turn = queue === this.short;
    const message = queue[0];
    if (!message) return false;
    const text = message.rest.slice(0, PIECE_CHARS);
    message.rest = message.rest.slice(PIECE_CHARS);
    if (!message.rest) queue.shift();
    this.pieces.push({ text: `${message.started ? "" : "+"}${message.no.toString(36)}${message.rest ? MIDDLE : LAST}${text}`, sentAt: -Infinity, full: false });
    message.started = true;
    return true;
  }

  /** The next value to send, or null when there is nothing to say or it is too soon. */
  tick(now: number, chars: number): StreamValue | null {
    if (now - this.sentAt < SEND_MS) return null;
    this.trim(now);
    if (!this.peers.size) {
      // Nobody listens. Who comes later asks for the state.
      this.short = [];
      this.long = [];
      this.base += this.pieces.length;
      this.pieces = [];
    }
    // No more than the next value takes, so that a short message need not wait behind a long one.
    const waiting = () => this.pieces.reduce((sum, piece) => (piece.sentAt === -Infinity ? sum + piece.text.length : sum), 0);
    while (this.open() < OPEN_CHARS && waiting() < chars && this.cut());

    const late = (piece: Piece) => now - piece.sentAt > (piece.full ? RETRY_FULL_MS : RETRY_MS);
    const unsent = this.pieces.findIndex((piece) => piece.sentAt === -Infinity);
    const again = this.pieces.length > 0 && this.pieces[0].sentAt > -Infinity && late(this.pieces[0]);
    const ackDue = [...this.peers.values()].some((peer) => peer.ackDueAt <= now);
    if (!this.dirty && !again && unsent < 0 && !ackDue) return null;

    const ack: Record<string, number> = {};
    for (const [id, peer] of this.peers) ack[id] = peer.next;
    let room = chars - JSON.stringify(ack).length;
    const fits = (piece: Piece | undefined): boolean => {
      if (!piece || piece.text.length + 3 > room) return false;
      room -= piece.text.length + 3;
      return true;
    };
    // The new ones, and before them as many unconfirmed ones as there is room for.
    let from = again ? 0 : unsent < 0 ? this.pieces.length : unsent;
    let to = from;
    while (fits(this.pieces[to])) to++;
    while (from > 0 && fits(this.pieces[from - 1])) from--;
    const chosen = this.pieces.slice(from, to);
    const full = length(chosen.map((piece) => piece.text)) > PIECE_CHARS / 2;
    for (const piece of chosen) {
      piece.sentAt = now;
      piece.full = full;
    }
    for (const peer of this.peers.values()) peer.ackDueAt = Infinity;
    this.sentAt = now;
    this.dirty = false;
    return { t: ++this.t, b: this.base, f: this.base + from, parts: chosen.map((piece) => piece.text), ack };
  }
}
