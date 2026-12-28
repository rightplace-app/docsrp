// Several people in one text file: every open editor holds the same text, a change reaches the
// others at once, and one computer, the saver, writes the file for all.
//
// The text is a Yjs text. Everybody builds the same first document from the file, so nothing has
// to be sent for the usual start; who has another version of the file asks for the state and takes
// its own unsaved changes along. The session lives in the open pages only: nothing is stored.
//
// No clock, timer, file or network in here. The page gives it what arrives (`receive`, `file`) and
// the time (`tick`), and does what `tick` returns: a value to send, a text to save.
// `shared-note.ts` joins it to the note editor and the file. Design: rightplace-project
// docs/proposals/2026-12-24-live-cursors-and-co-editing.md 6.

import * as Y from "yjs";
import { shortHash } from "./live-value.js";
import { ReliableStream } from "./stream.js";
import { TEXT_BYTES, readTextValue, type TextValue } from "./text-value.js";
import { applyEdits, diffText, mergeInto, type TextEdit } from "./text-merge.js";

export const MAX_MEMBERS = 10;
/** The file is written after this long without a change, or this long after the first one. */
export const SAVE_QUIET_MS = 1_000;
export const SAVE_AT_LEAST_MS = 5_000;
/** A new saver waits this long for the file the last one wrote to reach its disk. */
export const HANDOVER_MS = 30_000;
/** A file that came through sync: this long for somebody to say that its text is in the session. */
export const UNKNOWN_FILE_MS = 3_000;
/** Stands for "the others are gone": such a session gives way to every other one. */
const LEFT_OVER = Number.MAX_SAFE_INTEGER;
const FLUSH_TOGETHER_MS = 8_000;
/** From somebody's joining until the text it brought has reached everybody. */
const TURN_MS = 1_500;
const ASK_AGAIN_MS = 4_000;
const DIFFERENT_MS = 2_000;
const LEFT_ALONE_MS = 5_000;
/** Said again this often, so that one lost value does not make a member disappear (15 s). */
const HERE_MS = 6_000;
/** Back in the network, or the last one vanished: this long until the others would have been heard. */
const NOBODY_MS = 8_000;
/** Texts this file had: an outside change was made to one of them, not always to the newest. */
const HISTORY = 24;
const HISTORY_CHARS = 4_000_000;
const HASHES = 24;
/** The author of the text the session starts from; the same on every computer. */
const FILE_CLIENT = 1;

export interface FileText { text: string; sha: string }

export interface TickResult {
  value: TextValue | null;
  /** Written only when the file still has the hash `over`; else `saveRefused`. */
  save: { text: string; over: string } | null;
}

interface Seen extends TextValue { digAt: number }
/** What is known about files of a session: their first 16 letters. */
interface Files { known: Set<string>; lastSaved: string | null }
interface Move extends Files {
  sid: string;
  doc: Y.Doc;
  askedAt: number;
  progress: string;
  startedAt: number;
  complete: boolean;
  /** Who takes the old session's changes along, and the last text we both had. */
  leader: string | null;
  agreed: string;
  carried: boolean;
}

const toText = (bytes: Uint8Array): string => {
  let raw = "";
  for (let i = 0; i < bytes.length; i += 8_192) raw += String.fromCharCode(...bytes.subarray(i, i + 8_192));
  return btoa(raw);
};
const toBytes = (text: string): Uint8Array => Uint8Array.from(atob(text), (char) => char.charCodeAt(0));

const distance = (a: string, b: string): number => diffText(a, b).reduce((sum, edit) => sum + edit.to - edit.from + edit.text.length, 0);

function documentOf(text: string): Y.Doc {
  const doc = new Y.Doc();
  if (text) {
    const file = new Y.Doc();
    file.clientID = FILE_CLIENT;
    file.getText("t").insert(0, text);
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(file), "file");
  }
  return doc;
}

/** What nobody has deleted yet of the text a document was begun with. */
function beginningOf(doc: Y.Doc): string {
  let text = "";
  for (let item = doc.getText("t")._start; item; item = item.right) {
    if (!item.deleted && item.id.client === FILE_CLIENT && item.content instanceof Y.ContentString) text += item.content.str;
  }
  return text;
}

export class TextSession {
  private readonly stream: ReliableStream;
  private doc: Y.Doc | null = null;
  /** The text while there is no document: nobody else was here yet. */
  private plain: string;
  private documents = 0;
  private cached: string | null = null;
  private digest: string | null = null;
  private sid: string;
  private born = 0;
  private since = 0;
  private full = false;
  private move: Move | null = null;
  private peers = new Map<string, Seen>();
  private vanished = false;
  private aloneAt = 0;

  private unsent: Uint8Array[] = [];
  private asks = new Map<string, { at: number; state: Map<number, number> }>();
  private asked = new Map<string, number>();
  private doubt = new Set<string>();
  private lastNet = -Infinity;
  private pendingAt: number | null = null;

  /** Files whose text is in the session, and those of them that this computer told about. */
  private files: Files = { known: new Set(), lastSaved: null };
  private told: string[] = [];
  /** Files that others say are in the session: true here as soon as all they sent is here. */
  private claims = new Map<string, Set<string>>();
  private history: (FileText & { synced: boolean })[] = [];
  /** Somebody came, went or missed something: who holds what is not clear for a moment. */
  private unclearAt = -Infinity;
  private saverSince: number | null = null;
  private saving = false;
  private changedAt = -Infinity;
  private unsavedAt: number | null = null;
  /** `joined`: not new, but the session that this page joined does not know it. */
  private arrived: (FileText & { at: number; remote: boolean; joined?: boolean })[] = [];
  /** What is left of the text that a joined session began with, when it and this page know no file in common. */
  private origin: string | null = null;
  private header = "";
  private digestSent = { text: "", at: 0 };
  private online = true;
  private canSave = true;
  /** This computer has the file open in another view, which is the one in the session. */
  private second = false;
  private ignored: string[] = [];
  /** The person changed something since the session began. */
  private typed = false;
  private silent = false;
  /** Text that changed by somebody else, as edits of the text before. Set by whoever shows it. */
  onChange: ((edits: TextEdit[]) => void) | null = null;

  constructor(readonly id: string, private disk: FileText, private canWrite: boolean, private now: number) {
    this.stream = new ReliableStream(id);
    this.plain = disk.text;
    this.sid = disk.sha.slice(0, 16);
    this.files.known.add(this.sid);
    this.history = [{ ...disk, synced: true }];
    this.born = now;
  }

  get text(): string {
    this.cached ??= this.doc ? this.doc.getText("t").toString() : this.plain;
    return this.cached;
  }
  /** "joining": the others' text is on its way. What is typed meanwhile is taken along. */
  get state(): "alone" | "together" | "joining" {
    if (this.move) return "joining";
    return this.doc && this.together().length ? "together" : "alone";
  }
  get isSaver(): boolean {
    return this.saver() === this.id;
  }

  /** The session decides when the file is written, and by whom. Otherwise the page does, as ever. */
  get managed(): boolean {
    return this.doc !== null;
  }

  /** A change of this person. False when this person cannot change the file. */
  edit(from: number, to: number, text: string): boolean {
    return this.type([{ from, to, text }]);
  }
  /** Several at once, in order, in positions of the text before. */
  type(edits: readonly TextEdit[]): boolean {
    if (!this.canWrite) return false;
    this.typed = true;
    this.apply(edits, true, "typed");
    return true;
  }

  setCanWrite(canWrite: boolean): void {
    this.canWrite = canWrite;
  }
  /** Writing the file fails here: somebody else saves, if there is one. */
  setCanSave(canSave: boolean): void {
    this.canSave = canSave;
  }

  /** Whether the channel is connected. Who comes back alone joins the others, not they it. */
  setOnline(online: boolean): void {
    if (online && !this.online && !this.doc) this.born = this.now;
    // The others may go on without us: coming back alone, this one gives way to them.
    if (!online && this.doc) this.vanished = true;
    if (online !== this.online) this.unclearAt = this.now;
    this.online = online;
  }

  /** What has to be written before the page closes, because nobody else is known to have it. */
  closing(): string | null {
    if (!this.canWrite || this.held()) return null;
    this.move = null;
    this.takeFiles(true);
    return this.text !== this.disk.text ? this.text : null;
  }

  /** Somebody who can write has said that everything of ours is there. */
  private held(): boolean {
    return this.online && !this.unsent.length && this.together().some((peer) => peer.w && this.stream.hasAll(peer.id));
  }
  /** Closing now would lose something if it were not written first. */
  get needsSave(): boolean {
    return this.canWrite && this.text !== this.disk.text && !this.held();
  }

  /** The last value of a page that closes, so that the others need not wait for it to run out. */
  leave(): TextValue {
    return { ...this.head(), bye: true, s: { t: Number.MAX_SAFE_INTEGER, b: 0, f: 0, parts: [], ack: {} } };
  }

  // ── The file ──

  saved(text: string, sha: string): void {
    this.saving = false;
    this.onDisk({ text, sha }, false);
    this.remember(sha);
    this.files.lastSaved = sha.slice(0, 16);
    this.unsavedAt = text === this.text ? null : this.now;
    if (this.doc) this.tell("S", this.files.lastSaved);
  }
  /** Nothing was written: the file holds something else, which `file` brings. */
  saveRefused(): void {
    this.saving = false;
  }

  /** The file has another text: `remote` when it came through sync, else a program here wrote it. */
  file(next: FileText, remote: boolean): void {
    if (next.sha === this.disk.sha) return;
    // A file that is not in the session yet was changed here: together they are still one that it does not know.
    const joined = !remote && this.arrived.some((file) => file.joined);
    this.arrived.push({ ...next, at: this.now, remote: remote || joined, joined });
    this.onDisk(next, remote);
  }

  private onDisk(file: FileText, synced: boolean): void {
    this.disk = file;
    this.history = [...this.history.filter(({ sha }) => sha !== file.sha), { ...file, synced }];
    let chars = this.history.reduce((sum, { text }) => sum + text.length, 0);
    while (this.history.length > 2 && (this.history.length > HISTORY || chars > HISTORY_CHARS)) {
      // The last one from sync whose text is in this page stays: it is what everybody has in common.
      const common = (one: FileText & { synced: boolean }) => one.synced && this.files.known.has(one.sha.slice(0, 16));
      const oldest = this.history.findIndex((one, i) => !common(one) || this.history.slice(i + 1).some(common));
      chars -= this.history.splice(oldest, 1)[0].text.length;
    }
  }

  /** The newest file whose text is in what this page holds; a file that only just arrived is not. */
  private base(): FileText {
    return [...this.history].reverse().find(({ sha }) => this.files.known.has(sha.slice(0, 16))) ?? this.disk;
  }

  /** The file that a program on this computer changed: of those before it, the one it differs least from. */
  private before(file: FileText): string {
    const earlier = this.history.slice(0, Math.max(0, this.history.findIndex(({ sha }) => sha === file.sha))).reverse();
    let best = (earlier[0] ?? this.base()).text;
    let least = distance(best, file.text);
    for (const { text } of earlier.slice(1)) {
      const size = distance(text, file.text);
      if (size < least) [best, least] = [text, size];
    }
    return best;
  }

  /**
   * The newest file that the other side surely had too: one it names, or one that came through
   * sync, where every version follows from the one before. What was written here since then and is
   * not there is taken along, saved or not. `since`: the files that this makes part of theirs.
   */
  private common(theirs?: Set<string>, before?: FileText): { text: string; since: string[] } {
    const upTo = before ? Math.max(0, this.history.findIndex(({ sha }) => sha === before.sha)) : this.history.length;
    const both = this.history.slice(0, upTo).reverse().find(({ sha, synced }) => this.files.known.has(sha.slice(0, 16)) && (synced || theirs?.has(sha.slice(0, 16))));
    const own = both ?? [...this.history].reverse().find(({ sha }) => this.files.known.has(sha.slice(0, 16)));
    if (!own && this.origin !== null) return { text: this.origin, since: [] };
    const from = own ?? this.base();
    // Only from a file they name is it sure that everything up to these is there.
    if (!theirs?.has(from.sha.slice(0, 16))) return { text: from.text, since: [] };
    const later = this.history.slice(this.history.findIndex(({ sha }) => sha === from.sha) + 1).map(({ sha }) => sha.slice(0, 16));
    return { text: from.text, since: later.filter((sha) => this.files.known.has(sha)) };
  }

  private tell(kind: string, sha: string): void {
    this.told = [...this.told, sha].slice(-HASHES);
    this.say(kind, sha);
  }

  private takeFiles(now = false): void {
    if (this.move) return;
    const later: typeof this.arrived = [];
    for (const file of this.arrived) {
      const sha = file.sha.slice(0, 16);
      if (this.files.known.has(sha)) continue;
      // Sync or a program here has replaced it.
      if (file.joined && file.sha !== this.disk.sha) continue;
      const others = this.together().length > 0 || [...this.peers.values()].some((peer) => peer.mv === this.sid);
      if (file.remote && !now && (others || this.vanished)) {
        // Who is just joining may be about to bring this very text.
        const unclear = this.doubt.size > 0 || [...this.peers.values()].some((peer) => peer.mv);
        // Of two files without anything in common either can be the newer one. Sync settles that: the older one is replaced.
        const wait = file.joined ? HANDOVER_MS : others ? UNKNOWN_FILE_MS : NOBODY_MS;
        if (this.now - Math.max(file.at, this.unclearAt) < wait || (unclear && this.now - file.at < HANDOVER_MS)) { later.push(file); continue; }
        // Kept: should this one become the saver first, it must not write over it.
        if (!this.isSaver) { later.push(file); continue; }
      }
      if (file.remote && (!others || now)) {
        this.startAgain(file);
        continue;
      }
      this.apply(mergeInto(file.remote ? this.common(undefined, file).text : this.before(file), this.text, file.text));
      this.remember(sha);
      if (this.doc) this.tell("H", sha);
    }
    this.arrived = later;
  }

  /** Nobody to share with: the file is what counts, as without a session, and what the others never got is put into it. */
  private startAgain(file: FileText): void {
    const mine = mergeInto(this.common().text, file.text, this.text);
    this.swap(() => {
      this.doc?.destroy();
      this.doc = null;
      this.plain = applyEdits(file.text, mine);
      this.cached = null;
    });
    this.since = 0;
    this.born = this.now;
    this.vanished = false;
    this.unsent = [];
    this.told = [];
    this.files.lastSaved = null;
    this.remember(file.sha);
    this.touched(mine.length > 0);
    if (this.peers.size) this.begin();
  }

  private claim(id: string, sha: string): void {
    if (!this.claims.has(id)) this.claims.set(id, new Set());
    this.claims.get(id)!.add(sha);
  }
  private believe(id: string): void {
    if (this.move || this.doubt.has(id) || !this.stream.complete(id) || !this.doc) return;
    if (this.peers.get(id) && this.peers.get(id)!.sid !== this.sid) return;
    for (const sha of this.claims.get(id) ?? []) this.files.known.add(sha);
    this.claims.delete(id);
  }

  private remember(sha: string): void {
    this.files.known.add(sha.slice(0, 16));
  }

  // ── What arrives ──

  /** All values that are there now. `devices`: which computer each one is from. */
  receive(raw: readonly unknown[], devices: readonly string[] = []): void {
    const read = raw.flatMap((one, i) => {
      const value = readTextValue(one);
      return value && value.id !== this.id ? [{ value, device: devices[i] as string | undefined }] : [];
    });
    const latest = new Map<string, TextValue>();
    const deviceOf = new Map<string, string | undefined>();
    for (const { value, device } of read) {
      if ((latest.get(value.id)?.s.t ?? -1) >= value.s.t) continue;
      latest.set(value.id, value);
      deviceOf.set(value.id, device);
    }
    // Two views on one computer do not see each other, so only one of them can take part.
    const order = (value: TextValue) => value.since || Infinity;
    const one = new Map<string, TextValue>();
    for (const value of latest.values()) {
      const device = deviceOf.get(value.id);
      const other = device === undefined || value.bye ? undefined : one.get(device);
      if (device !== undefined && !value.bye && (!other || order(value) < order(other) || (order(value) === order(other) && value.id < other.id))) one.set(device, value);
    }
    this.ignored = [...latest.values()].filter((value) => {
      const device = deviceOf.get(value.id);
      return device !== undefined && !value.bye && one.get(device) !== value;
    }).map(({ id }) => id).slice(0, 8);
    for (const id of this.ignored) latest.delete(id);
    const values = read.map(({ value }) => value).filter(({ id }) => latest.has(id));
    this.second = [...latest.values()].some((value) => value.no?.includes(this.id));
    const saver = this.saver();
    const before = this.peers;
    this.peers = new Map();
    for (const [id, value] of latest) {
      if (value.sv && this.doc && value.sid === this.sid) {
        this.claim(id, value.sv);
        if (value.bye && id === saver) this.files.lastSaved = value.sv;
        // Its last word: what it said counts if nothing is missing.
        if (value.bye) this.believe(id);
      }
      if (value.bye) continue;
      const old = before.get(id);
      if (old && (old.sid !== value.sid || old.mv !== value.mv)) this.unclearAt = this.now;
      if (old && old.sid !== value.sid) this.claims.delete(id);
      this.peers.set(id, { ...value, digAt: old?.dig === value.dig ? old.digAt : this.now });
    }
    for (const [id, peer] of before) {
      if (this.peers.has(id)) continue;
      if (!latest.get(id)?.bye && peer.since > 0) this.vanished = true;
      if (!this.together().length) this.aloneAt = this.now;
      this.doubt.delete(id);
      this.asks.delete(id);
      this.asked.delete(id);
      this.claims.delete(id);
      this.unclearAt = this.now;
    }
    const came = [...this.peers.keys()].some((id) => !before.has(id));
    if (came) this.unclearAt = this.now;
    if (this.second && this.doc) this.stepOut();
    if (!this.doc && this.peers.size) this.begin();
    if (!this.doc) return;

    const heard = this.stream.receive(values.filter((value) => !value.bye && !value.full).map((value) => ({ id: value.id, stream: value.s })), this.now);
    if (came && this.told.length && !this.move) this.say("H", this.told.join(","));
    for (const id of heard.gaps) {
      this.doubt.add(id);
      this.unclearAt = this.now;
    }
    for (const { from, text } of heard.messages) this.read(from, text);
    for (const id of [...this.claims.keys()]) this.believe(id);
    this.choose();
  }

  /** The first other person is here: from now on the text is a shared document. */
  private begin(): void {
    if (this.second) return;
    const base = this.base();
    const sid = base.sha.slice(0, 16);
    const there = [...this.peers.values()].filter((peer) => peer.sid === sid && peer.since > 0);
    if (there.length >= MAX_MEMBERS) { this.full = true; return; }
    this.full = false;
    this.sid = sid;
    this.since = 1 + Math.max(0, ...there.map((peer) => peer.since));
    const mine = this.plain;
    this.files.lastSaved = null;
    this.told = [];
    this.typed = false;
    this.swap(() => {
      this.use(documentOf(base.text));
      this.apply(diffText(base.text, mine), false);
    });
  }

  /** Another document takes the place of this one: what differs is told as edits. */
  private swap(change: () => void): void {
    const before = this.text;
    this.silent = true;
    try {
      change();
    } finally {
      this.silent = false;
    }
    if (this.text !== before) this.onChange?.(diffText(before, this.text));
  }

  private use(doc: Y.Doc): void {
    this.doc?.destroy();
    this.doc = doc;
    // A new author number for every document: one that was used says "you have my first letters".
    doc.clientID = Math.max(FILE_CLIENT + 1, parseInt(shortHash(`${this.id}/${++this.documents}`), 16));
    this.unsent = [];
    this.touched(false);
    doc.on("update", (update: Uint8Array, origin: unknown) => {
      if (this.doc !== doc) return;
      this.touched(true);
      if (origin === "mine" || origin === "typed") this.unsent.push(update);
    });
    doc.getText("t").observe((event) => {
      if (this.doc !== doc || this.silent || event.transaction.origin === "typed") return;
      this.cached = null;
      let at = 0;
      const edits: TextEdit[] = [];
      for (const { retain, insert, delete: gone } of event.delta) {
        if (retain) at += retain;
        const last = edits[edits.length - 1];
        if (typeof insert === "string") {
          if (last?.to === at && last.from < at && !last.text) last.text = insert;
          else edits.push({ from: at, to: at, text: insert });
        }
        if (gone) {
          if (last?.from === at && last.to === at) last.to = at + gone;
          else edits.push({ from: at, to: at + gone, text: "" });
          at += gone;
        }
      }
      if (edits.length) this.onChange?.(edits);
    });
  }

  private touched(changed: boolean): void {
    this.cached = null;
    this.digest = null;
    if (!changed) return;
    this.changedAt = this.now;
    this.unsavedAt ??= this.now;
  }

  private apply(edits: readonly TextEdit[], changed = true, origin: "mine" | "typed" = "mine"): void {
    if (!edits.length) return;
    if (!this.doc) {
      for (const { from, to, text } of [...edits].reverse()) this.plain = this.plain.slice(0, from) + text + this.plain.slice(to);
      this.touched(changed);
      if (origin === "mine" && !this.silent) this.onChange?.([...edits]);
      return;
    }
    const text = this.doc.getText("t");
    this.doc.transact(() => {
      for (const { from, to, text: put } of [...edits].reverse()) {
        if (to > from) text.delete(from, to - from);
        if (put) text.insert(from, put);
      }
    }, origin);
  }

  // ── Messages: the session's first 8 letters, a kind, the content ──

  private say(kind: string, content: string, sid = this.sid): void {
    this.stream.push(sid.slice(0, 8) + kind + content);
  }

  private read(from: string, message: string): void {
    const sid = message.slice(0, 8);
    const kind = message[8];
    const content = message.slice(9);
    const doc = this.move?.sid.startsWith(sid) ? this.move.doc : this.sid.startsWith(sid) ? this.doc : null;
    if (!doc) return;
    const into: Files = this.move && doc === this.move.doc ? this.move : this.files;
    try {
      if (kind === "U") Y.applyUpdate(doc, toBytes(content), from);
      else if (kind === "S" || kind === "H") {
        for (const sha of content.split(",")) this.claim(from, sha);
        if (kind === "S") into.lastSaved = content;
      }
      else if (kind === "Q") {
        const [to, state] = content.split("|");
        if (to === this.id && doc === this.doc) this.asks.set(from, { at: this.now, state: Y.decodeStateVector(toBytes(state)) });
      } else if (kind === "A") {
        const [to, hashes, update] = content.split("|");
        Y.applyUpdate(doc, toBytes(update), from);
        for (const sha of hashes.split(",").filter(Boolean)) into.known.add(sha);
        if (!to.split(",").includes(this.id)) return;
        if (this.doubt.delete(from)) this.unclearAt = this.now;
        this.asked.delete(from);
        if (this.move && doc === this.move.doc) {
          this.move.complete = true;
          this.move.lastSaved = hashes.split(",").pop() || null;
        }
      }
    } catch { /* Not a message of ours: the comparison of what we hold finds what is missing. */ }
  }

  private ask(id: string, doc: Y.Doc, sid: string): void {
    if (this.now - (this.asked.get(id) ?? -Infinity) < ASK_AGAIN_MS) return;
    this.asked.set(id, this.now);
    this.say("Q", `${id}|${toText(Y.encodeStateVector(doc))}`, sid);
  }

  /** Several that ask at once get one answer: what the one that knows least lacks. */
  private answer(): void {
    if (!this.doc || !this.asks.size || this.now - Math.min(...[...this.asks.values()].map((ask) => ask.at)) < 150) return;
    const [first, ...rest] = [...this.asks.values()].map((ask) => ask.state);
    const least = new Map([...first].map(([client, clock]) => [client, Math.min(clock, ...rest.map((state) => state.get(client) ?? 0))]));
    const update = Y.encodeStateAsUpdate(this.doc, Y.encodeStateVector(least));
    const hashes = [...this.files.known].filter((sha) => sha !== this.files.lastSaved).slice(-HASHES);
    this.say("A", `${[...this.asks.keys()].join(",")}|${[...hashes, this.files.lastSaved ?? ""].join(",")}|${toText(update)}`);
    this.asks.clear();
  }

  // ── Who is in it ──

  /** The others in this session, first come first. */
  private together(): Seen[] {
    return [...this.peers.values()]
      .filter((peer) => !peer.full && peer.sid === this.sid && peer.since > 0)
      .sort((a, b) => a.since - b.since || (a.id < b.id ? -1 : 1));
  }

  private saver(): string | null {
    const all = [...this.together().filter((peer) => peer.w && !peer.mv), ...(this.canWrite && this.canSave && !this.move ? [{ id: this.id, since: this.since }] : [])];
    return all.sort((a, b) => a.since - b.since || (a.id < b.id ? -1 : 1))[0]?.id ?? null;
  }

  private age(): number {
    return this.doc && this.vanished && !this.together().length ? LEFT_OVER : this.born;
  }

  /** Two sessions on one file: the one with several people stays, then the older one. The others move there. */
  private choose(): void {
    if (!this.doc) return;
    const there = (sid: string) => [...this.peers.values()].filter((peer) => peer.sid === sid && !peer.full && !peer.mv && peer.since > 0
      // Back after a break, a page still shows its value from before: only who has seen us counts.
      && (sid === this.sid || this.id in peer.s.ack));
    for (const peer of this.together()) this.born = Math.min(this.born, peer.born);
    // Where nobody can write nothing was changed, and nobody would take in a newer file.
    let best = { sid: this.sid, born: this.age(), company: there(this.sid).length > 0, writer: this.canWrite || this.together().some((peer) => peer.w) };
    for (const { sid } of this.peers.values()) {
      const members = there(sid);
      if (!members.length || sid === this.sid) continue;
      const other = { sid, born: Math.min(...members.map((peer) => peer.born)), company: members.length > 1, writer: members.some((peer) => peer.w) };
      const better = other.writer !== best.writer ? other.writer : other.company !== best.company ? other.company : other.born !== best.born ? other.born < best.born : other.sid < best.sid;
      if (better) best = other;
    }
    if (best.sid === this.sid) {
      this.move = null;
      if (this.together().filter((peer) => peer.since < this.since || (peer.since === this.since && peer.id < this.id)).length >= MAX_MEMBERS) this.stepOut();
      return;
    }
    if (this.move?.sid === best.sid) return;
    if (there(best.sid).length >= MAX_MEMBERS) { this.stepOut(); return; }
    this.move = {
      sid: best.sid, doc: new Y.Doc(), askedAt: -Infinity, progress: "", known: new Set(), lastSaved: null, startedAt: this.now, complete: false,
      leader: this.move?.leader ?? null, agreed: this.move?.agreed ?? this.base().text, carried: this.move?.carried ?? false,
    };
  }

  /** Ten are in it already, or another view of this computer is: this one follows through the file, as without a session. */
  private stepOut(): void {
    if (!this.second) this.full = true;
    this.swap(() => {
      this.plain = this.typed ? this.text : this.disk.text;
      this.doc?.destroy();
      this.doc = null;
      this.cached = null;
    });
    this.move = null;
    this.since = 0;
    this.unsent = [];
    this.touched(false);
  }

  private moving(): void {
    const move = this.move;
    if (!move || !this.doc) return;
    const there = [...this.peers.values()].filter((peer) => peer.sid === move.sid && !peer.mv && peer.since > 0).sort((a, b) => a.since - b.since || (a.id < b.id ? -1 : 1));
    if (!there.length) { this.choose(); return; }

    if (!move.complete) {
      const progress = there.map((peer) => `${peer.id}:${this.stream.received(peer.id)}`).join();
      if (progress !== move.progress) {
        move.progress = progress;
        if (move.askedAt > -Infinity) move.askedAt = this.now;
      }
      if (this.now - move.askedAt > ASK_AGAIN_MS) {
        // The first one, and the next when it does not answer.
        const helper = there[move.askedAt === -Infinity ? 0 : Math.floor((this.now - move.startedAt) / ASK_AGAIN_MS) % there.length];
        move.askedAt = this.now;
        this.asked.delete(helper.id);
        this.ask(helper.id, move.doc, move.sid);
      }
    }

    // One of the old session takes its changes along; the others only what that one never had.
    const left = this.together();
    const writers = [...left.filter((peer) => peer.w), ...(this.canWrite ? [{ id: this.id, since: this.since }] : [])].sort((a, b) => a.since - b.since || (a.id < b.id ? -1 : 1));
    if (move.leader && this.peers.get(move.leader)?.sid === move.sid) move.carried = true;
    if (!move.carried) {
      const leader = writers[0]?.id ?? null;
      if (leader !== move.leader) {
        move.leader = leader;
        move.agreed = this.base().text;
      }
    }
    if (move.leader && move.leader !== this.id && this.peers.get(move.leader)?.dig === this.dig()) move.agreed = this.text;
    const waited = this.now - move.startedAt > FLUSH_TOGETHER_MS;
    const ready = move.leader === this.id
      ? waited || (!this.unsent.length && left.every((peer) => peer.mv && peer.dig === this.dig()))
      : move.carried || !move.leader;
    if (!move.complete || !ready) return;
    // Taken along is everything that is only here, saved or not.
    const leads = move.leader === this.id;
    const from = leads ? this.common(move.known) : { text: move.agreed, since: [] };
    const mine = this.text;
    // Two that come back at once may bring the same: one after the other, so that the second sees it.
    const first = [...this.peers.values()].some((peer) => peer.mv === move.sid && peer.id < this.id && peer.sid !== move.sid);
    if (!waited && mine !== from.text && (first || this.now - this.unclearAt < TURN_MS)) return;

    this.move = null;
    this.sid = move.sid;
    this.since = 1 + Math.max(...there.map((peer) => peer.since));
    this.born = Math.min(...there.map((peer) => peer.born));
    this.files = { known: move.known, lastSaved: move.lastSaved };
    // Its own file is in no text of the session: it is taken in like one that came through sync, and until then
    // nothing is written over it.
    const strange = !move.known.has(this.disk.sha.slice(0, 16));
    this.origin = strange ? beginningOf(move.doc) : null;
    if (strange && !this.arrived.some(({ sha }) => sha === this.disk.sha)) this.arrived.push({ ...this.disk, at: this.now, remote: true, joined: true });
    this.told = [];
    this.vanished = false;
    this.unclearAt = this.now;
    this.swap(() => {
      this.use(move.doc);
      this.touched(true);
      if (this.canWrite && move.leader) this.apply(mergeInto(from.text, this.text, mine));
    });
    if (!from.since.length) return;
    for (const sha of from.since) this.remember(sha);
    this.told = from.since;
    this.say("H", this.told.join(","));
  }

  // ── Comparing ──

  private dig(): string {
    this.digest ??= this.doc ? shortHash(this.text) + shortHash(toText(Y.encodeStateVector(this.doc))) : "";
    return this.digest;
  }

  /** Finds what no message brought. In the ordinary run it finds nothing. */
  private compare(): void {
    if (!this.doc || this.move) return;
    const others = this.together().filter((peer) => !peer.mv);
    for (const id of this.doubt) if (others.some((peer) => peer.id === id)) this.ask(id, this.doc, this.sid);
    if (!others.length || this.now - this.lastNet < ASK_AGAIN_MS) return;

    const waiting = this.doc.store.pendingStructs !== null || this.doc.store.pendingDs !== null;
    this.pendingAt = waiting ? this.pendingAt ?? this.now : null;
    const rank = others.filter((peer) => peer.since < this.since).length;
    const quiet = DIFFERENT_MS + rank * 400;
    const other = this.pendingAt !== null && this.now - this.pendingAt > DIFFERENT_MS
      ? others[0]
      : others.find((peer) => peer.dig !== this.dig() && this.now - peer.digAt > quiet && this.now - this.changedAt > quiet);
    if (!other) return;
    this.lastNet = this.now;
    this.asked.delete(other.id);
    this.ask(other.id, this.doc, this.sid);
  }

  // ── Time ──

  private head(): Omit<TextValue, "s"> {
    return {
      id: this.id, sid: this.doc ? this.sid : this.base().sha.slice(0, 16), born: this.age(), since: this.doc ? this.since : 0,
      w: this.canWrite && this.canSave, mv: this.move?.sid ?? null, sv: this.told[this.told.length - 1] ?? null, dig: this.dig(), ...(this.full ? { full: true as const } : {}), ...(this.ignored.length ? { no: this.ignored } : {}),
    };
  }

  private toSave(): string | null {
    if (this.saving || !this.canWrite || !this.canSave || this.move || this.arrived.length) return null;
    if (this.doc && !this.isSaver) {
      this.saverSince = null;
      return null;
    }
    this.saverSince ??= this.now;
    if (this.text === this.disk.text) {
      this.unsavedAt = null;
      return null;
    }
    this.unsavedAt ??= this.now;
    if (this.now - this.changedAt < SAVE_QUIET_MS && this.now - this.unsavedAt < SAVE_AT_LEAST_MS) return null;
    // Written over an older file, the text would become a second copy when it reaches the others.
    if (this.doc && this.online && this.files.lastSaved && !this.disk.sha.startsWith(this.files.lastSaved) && this.now - this.saverSince < HANDOVER_MS) return null;
    this.saving = true;
    return this.text;
  }

  tick(now: number): TickResult {
    this.now = now;
    if (this.full && !this.doc && this.peers.size) this.begin();
    this.moving();
    this.takeFiles();
    this.compare();
    this.answer();
    if (this.unsent.length && this.stream.idle) {
      const update = this.unsent.length > 1 ? Y.mergeUpdates(this.unsent) : this.unsent[0];
      this.say("U", toText(update));
      this.unsent = [];
    }
    // Everybody closed the file: as if nobody had been here, so that the next one can start from the file.
    if (this.doc && !this.move && !this.peers.size && !this.vanished && this.text === this.disk.text && now - this.aloneAt > LEFT_ALONE_MS) {
      this.plain = this.text;
      this.doc.destroy();
      this.doc = null;
      this.files.lastSaved = null;
      this.touched(false);
    }
    const text = this.toSave();
    const save = text === null ? null : { text, over: this.disk.sha };
    // Alone, "here" is said once; what this page holds is told when somebody comes.
    if (!this.doc && !this.peers.size && this.header) return { value: null, save };

    const head = this.head();
    const { dig, ...rest } = head;
    const header = JSON.stringify(rest);
    if (header !== this.header || (this.doc && now - this.digestSent.at > HERE_MS) || (dig !== this.digestSent.text && now - this.digestSent.at > SAVE_QUIET_MS * 1.5)) this.stream.touch();
    const stream = this.stream.tick(now, TEXT_BYTES - header.length - dig.length - 60);
    if (!stream) return { value: null, save };
    this.header = header;
    this.digestSent = { text: dig, at: now };
    return { value: { ...head, s: stream }, save };
  }
}
