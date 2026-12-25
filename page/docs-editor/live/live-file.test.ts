import type { EphemeralSnapshot, EphemeralStream } from "@rightplace/applet-sdk/v2";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { LiveFile, OTHER_COMPUTER, SOMEONE } from "./live-file";

const cell = (r: string) => ({ sheet: { cell: { r, c: "A" }, range: null, edit: null } });
const anna = { accountId: "anna", name: "Anna" };
const me = { accountId: "me", name: "Ryan", me: true };

function channel() {
  let listener: (snapshot: EphemeralSnapshot) => void = () => undefined;
  const sent: unknown[] = [];
  const stream = {
    set: vi.fn(async (value: unknown) => { sent.push(value); }),
    subscribe: (next: typeof listener) => { listener = next; return () => { listener = () => undefined; }; },
    snapshot: () => ({ status: "ready", failure: null, peers: [] }),
    close: vi.fn(async () => undefined),
  };
  const others = (states: Record<string, unknown>, names: Record<string, string> = {}) => listener({
    status: "ready", failure: null,
    peers: Object.entries(states).map(([peerId, state]) => ({ peerId, deviceId: `d-${peerId}`, surfaceId: "s", state, ...(names[peerId] ? { deviceName: names[peerId] } : {}) })),
  });
  return { stream: stream as unknown as EphemeralStream, set: stream.set, close: stream.close, sent, others };
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });
const opened = async (c: ReturnType<typeof channel>) => {
  const file = new LiveFile(async () => c.stream);
  await vi.advanceTimersByTimeAsync(0);
  return file;
};

it("says only that it is here until somebody else has the file open", async () => {
  const c = channel();
  const file = await opened(c);
  file.setPeople([me, anna]);
  file.publish(cell("1"));
  await vi.advanceTimersByTimeAsync(1_000);
  expect(c.sent).toEqual([{ v: 1, who: null, n: 0 }, { v: 1, who: "me", n: 1 }]);
  c.others({ p: { v: 1, who: "anna", n: 0 } });
  await vi.advanceTimersByTimeAsync(100);
  expect(c.sent.at(-1)).toEqual({ v: 1, who: "me", n: 1, ...cell("1") });
});

it("sends at most every 100 ms, the newest wins, and the same thing once", async () => {
  const c = channel();
  const file = await opened(c);
  c.others({ p: { v: 1, who: null, n: 0 } });
  await vi.advanceTimersByTimeAsync(200);
  const before = c.sent.length;
  for (let i = 0; i < 50; i++) {
    file.publish(cell(String(i)));
    await vi.advanceTimersByTimeAsync(10);
  }
  await vi.advanceTimersByTimeAsync(200);
  expect(c.sent.length - before).toBeLessThanOrEqual(7);
  expect(c.sent.at(-1)).toMatchObject(cell("49"));
  const after = c.sent.length;
  file.publish(cell("49"));
  await vi.advanceTimersByTimeAsync(500);
  expect(c.sent.length).toBe(after);
});

it("names people from the Resource's own list, never from the value", async () => {
  const c = channel();
  const file = await opened(c);
  c.others({ a: { v: 1, who: "anna", n: 1 }, b: { v: 1, who: "me", n: 1 }, c: { v: 1, who: "stranger", n: 1 }, d: { v: 1, who: "anna", n: 1, name: "Boss" } });
  expect(file.peers().map((peer) => peer.name)).toEqual([SOMEONE, SOMEONE, SOMEONE]);
  file.setPeople([me, { ...anna, name: "An\u202ena" }]);
  expect(file.peers().map((peer) => peer.name)).toEqual(["Anna", OTHER_COMPUTER, SOMEONE]);
  expect(new Set(file.peers().map((peer) => peer.color)).size).toBeGreaterThan(1);
});

it("a renewed value changes nothing; a new one tells the listeners", async () => {
  const c = channel();
  const file = await opened(c);
  const heard = vi.fn();
  file.subscribe(heard);
  c.others({ a: { v: 1, who: null, n: 1, ...cell("1") } });
  const first = file.peers();
  c.others({ a: { v: 1, who: null, n: 1, ...cell("1") } });
  expect(file.peers()).toBe(first);
  expect(heard).toHaveBeenCalledTimes(1);
  c.others({ a: { v: 1, who: null, n: 2, ...cell("2") } });
  expect(heard).toHaveBeenCalledTimes(2);
  c.others({});
  expect(file.peers()).toEqual([]);
});

it("closes its stream, also one that opens too late, and lives without one", async () => {
  const c = channel();
  const file = new LiveFile(async () => c.stream);
  file.close();
  await vi.advanceTimersByTimeAsync(0);
  expect(c.close).toHaveBeenCalledTimes(1);
  expect(c.set).not.toHaveBeenCalled();
  const refused = new LiveFile(async () => { throw new Error("ephemeral_capacity_reached"); });
  await vi.advanceTimersByTimeAsync(0);
  refused.publish(cell("1"));
  refused.setPeople([me]);
  await vi.advanceTimersByTimeAsync(500);
  expect(refused.peers()).toEqual([]);
  refused.close();
});

it("names one's own other computer by its device, and another person by picture and name", async () => {
  const picture = "data:image/png;base64,AA==";
  const c = channel();
  const file = await opened(c);
  file.setPeople([me, { ...anna, picture }, { accountId: "kim", name: "kim", picture: "https://elsewhere.example/a.png" }]);
  const state = (who: string) => ({ v: 1, who, n: 1 });
  c.others({ mac: state("me"), anna: state("anna"), kim: state("kim") });
  const label = (id: string) => { const { name, picture, letter } = file.peers().find((peer) => peer.id === id)!; return { name, picture, letter }; };
  expect(label("mac").name).toBe(OTHER_COMPUTER);
  expect(label("anna")).toEqual({ name: "Anna", picture, letter: "A" });
  // Only a picture that is there already.
  expect(label("kim")).toEqual({ name: "kim", picture: null, letter: "K" });

  // RightPlace names the devices of this account, a moment later. What a device says about itself does not count.
  const heard = vi.fn();
  file.subscribe(heard);
  c.others({ mac: state("me"), anna: state("anna"), kim: state("kim") }, { mac: "ryan-mac", kim: "lab \u202epc" });
  expect(heard).toHaveBeenCalledTimes(1);
  expect(label("mac")).toEqual({ name: "ryan-mac", picture: undefined, letter: undefined });
  expect(label("kim").name).toBe("lab pc");
});
