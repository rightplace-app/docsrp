import { expect, it } from "vitest";
import { createRoster } from "./roster";

const people = (activity: Record<string, number>) => Object.entries(activity).map(([id, n]) => ({ id, activity: n }));
const twelve = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`p${i}`, 0]));

it("shows the ten who were active last", () => {
  const roster = createRoster();
  roster.update(people(twelve), 0);
  expect(roster.shown()).toHaveLength(10);
  expect(roster.shown()).not.toContain("p11");
  // p0 to p8 go on, p9 is still; p11 begins.
  const now = { ...twelve, ...Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`p${i}`, 1])) };
  roster.update(people(now), 5_000);
  roster.update(people({ ...now, p11: 1 }), 5_100);
  expect(roster.shown()).toContain("p11");
  expect(roster.shown()).not.toContain("p9");
  expect(roster.shown()).toHaveLength(10);
});

it("ten busy people keep their places", () => {
  const roster = createRoster();
  roster.update(people(twelve), 0);
  const before = [...roster.shown()];
  roster.update(people({ ...twelve, p10: 1, p11: 1 }), 1_000);
  expect(roster.shown()).toEqual(before);
});

it("a renewed value is no activity, and somebody who leaves makes room", () => {
  const roster = createRoster(2);
  roster.update(people({ a: 1, b: 1, c: 1 }), 0);
  roster.update(people({ a: 1, b: 1, c: 1 }), 60_000);
  expect(roster.shown()).toEqual(["a", "b"]);
  expect(roster.lastActive("a")).toBe(0);
  roster.update(people({ b: 1, c: 1 }), 60_100);
  expect(roster.shown()).toEqual(["b", "c"]);
});
