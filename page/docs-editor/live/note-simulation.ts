// Test only: the live channel, and a computer that has a note open in a real CodeMirror editor
// with a disk of its own. What the Docs page does around the editor is played here.

import { history } from "@codemirror/commands";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import type { EphemeralPeer, EphemeralSnapshot, EphemeralStream } from "@rightplace/applet-sdk/v2";
import { splitFrontmatter } from "../lib/frontmatter.js";
import { LiveFile } from "./live-file.js";
import { byteLength } from "./live-value.js";
import { createNoteBinding } from "./note-binding.js";
import { SharedNotes } from "./shared-notes.js";

/** RightPlace's live channel: the latest value of every other device's stream, a moment later. */
export class Channel {
  private open = new Map<string, { device: string; state: unknown; tell(): void }>();
  private count = 0;
  largest = 0;
  stream(device: string): EphemeralStream {
    const id = `peer-${++this.count}`;
    const listeners = new Set<(snapshot: EphemeralSnapshot) => void>();
    let shown: EphemeralSnapshot = { status: "ready", failure: null, peers: [] };
    const look = (): EphemeralSnapshot => ({
      status: "ready", failure: null,
      peers: [...this.open].filter(([, one]) => one.device !== device && one.state !== null)
        .map(([peerId, one]): EphemeralPeer => ({ peerId, deviceId: one.device, surfaceId: "s", state: one.state })),
    });
    const mine = { device, state: null as unknown, tell: () => { shown = look(); listeners.forEach((listener) => listener(shown)); } };
    this.open.set(id, mine);
    const change = (state: unknown) => {
      const copy = JSON.parse(JSON.stringify(state));
      this.largest = Math.max(this.largest, byteLength(JSON.stringify(copy)));
      setTimeout(() => {
        mine.state = copy;
        for (const one of this.open.values()) if (one !== mine) one.tell();
      }, 60);
    };
    return {
      set: async (value) => change(value),
      subscribe: (listener) => {
        listeners.add(listener as never);
        shown = look();
        listener(shown as never);
        return () => { listeners.delete(listener as never); };
      },
      snapshot: () => shown as never,
      close: async () => { change(null); listeners.clear(); },
    };
  }
}

export class Computer {
  view: EditorView;
  prefix = "";
  /** What the page last read or wrote, and what the file holds. */
  saved = "";
  writes: string[] = [];
  held: string[] = [];
  live: LiveFile | null = null;
  readonly notes: SharedNotes;
  private readonly binding = createNoteBinding({ prefix: () => this.prefix, setPrefix: (prefix) => { this.prefix = prefix; } });

  constructor(readonly channel: Channel, readonly device: string, public disk: string, public canWrite = true, public path = "/docs/note.md") {
    this.view = new EditorView({ state: this.state("") });
    this.notes = new SharedNotes(this.binding, {
      text: () => this.text,
      canWrite: () => this.canWrite,
      write: async (_path, text) => {
        if (this.disk !== this.saved) return "changed";
        this.disk = this.saved = text;
        this.writes.push(text);
        return "written";
      },
      readAgain: () => this.changedOnDisk(false),
      onState: () => undefined,
      onHeld: (path) => { this.held.push(path); },
      reload: () => this.load(),
    });
    this.load();
    this.show();
  }
  private state(doc: string) {
    return EditorState.create({ doc, extensions: [history(), this.binding.extension] });
  }
  /** The page reads the file into the editor, as it always did. */
  load(): void {
    this.saved = this.disk;
    this.notes.only(this.path);
    this.notes.loaded(this.path, this.disk);
    const { prefix, body } = splitFrontmatter(this.disk);
    this.prefix = prefix;
    this.view.setState(this.state(body));
  }
  show(): void {
    this.live = new LiveFile(async () => this.channel.stream(this.device));
    this.notes.attach(this.live, this.path);
  }
  /** The tab is hidden, or the page closes. */
  hide(): void {
    this.live?.close();
    this.live = null;
    this.notes.attach(null, null);
  }
  changedOnDisk(here: boolean): void {
    this.saved = this.disk;
    if (this.notes.managed(this.path)) this.notes.disk(this.path, this.disk, here);
    else this.load();
  }
  type(at: number, text: string): void {
    this.view.dispatch({ changes: { from: at, insert: text }, userEvent: "input.type" });
  }
  get body(): string { return this.view.state.doc.toString(); }
  get text(): string { return this.prefix + this.body; }
}

