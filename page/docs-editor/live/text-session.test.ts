import { describe, expect, it } from "vitest";
import { fileOf, random, Typists, World, type Weather } from "./simulation.js";
import { TextSession } from "./text-session.js";
import { readTextValue, TEXT_BYTES } from "./text-value.js";

/** More runs than the usual few: LIVE_SEEDS=40 LIVE_FROM=100 npx vitest run … */
const env = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env ?? {};
const FROM = Number(env.LIVE_FROM ?? 1);
const seeds = (usual: number) => Array.from({ length: Number(env.LIVE_SEEDS ?? usual) }, (_, i) => FROM + i);
const LONG = 60_000 * (env.LIVE_SEEDS ? 10 : 1);

const CALM: Weather = { loss: 0, least: 30, most: 120 };
const ROUGH: Weather = { loss: 0.25, least: 40, most: 600 };

function start(seed: number, people: number, weather: Weather, letters = 200) {
  const next = random(seed);
  const names = Array.from({ length: people }, (_, i) => `p${i}`);
  const seedWorld = new World(next, "", weather);
  const base = new Typists(seedWorld).letters(letters);
  const world = new World(next, base, weather);
  const typists = new Typists(world);
  typists.letters(letters); // these are the file's
  for (const name of names) world.open(name);
  /** Everybody types, about `perSecond` keys each. */
  const typing = (ms: number, who = names, perSecond = 5) => world.run(ms, () => who.forEach((name) => next() < (perSecond * 20) / 1_000 && typists.key(name)));
  const same = () => expect(new Set(world.texts()).size).toBe(1);
  return { next, names, base, world, typists, typing, same };
}

for (const [weatherName, weather] of [["calm", CALM], ["rough", ROUGH]] as const) {
  for (const people of [2, 3, 10]) {
    it(`${people} people type at once, ${weatherName}`, () => {
      for (const seed of seeds(people === 10 ? 1 : 3)) {
        const { world, typists, typing, same, base } = start(seed, people, weather);
        typing(20_000);
        world.run(40_000);
        same();
        expect(typists.faults(world.texts()[0], base), `seed ${seed}`).toEqual([]);
        expect(world.file).toBe(world.texts()[0]);
        expect(world.copies, `seed ${seed}`).toEqual([]);
        // Before they have heard of each other, each may save as if alone.
        expect(new Set(world.saves.filter(({ at }) => at > 1_005_000).map(({ name }) => name)).size).toBe(1);
        expect(world.largest).toBeLessThanOrEqual(TEXT_BYTES);
      }
    }, LONG);
  }
}

describe("coming and going", { timeout: LONG }, () => {
  it("somebody opens the file later, with an older file on the disk", () => {
    for (const seed of seeds(3)) {
      const { world, typists, typing, same, base, names } = start(seed, 2, seed % 2 ? CALM : ROUGH);
      typing(30_000);
      world.open("late", { disk: base });
      typing(30_000, [...names, "late"]);
      world.run(40_000);
      same();
      expect(typists.faults(world.texts()[0], base), `seed ${seed}`).toEqual([]);
      expect(new Set(world.saves.map(({ name }) => name)).size).toBe(1);
      expect(world.copies, `seed ${seed}`).toEqual([]);
    }
  });

  it("the saver closes the file, and the next one saves without a copy", () => {
    for (const seed of seeds(3)) {
      const { world, typists, typing, same, base, names } = start(seed, 3, seed % 2 ? CALM : ROUGH);
      typing(15_000);
      world.run(4_000);
      const saver = names.find((name) => world.at(name).session.isSaver)!;
      world.close(saver);
      typing(20_000, names.filter((name) => name !== saver));
      world.run(60_000);
      same();
      expect(typists.faults(world.texts()[0], base), `seed ${seed}`).toEqual([]);
      expect(world.file).toBe(world.texts()[0]);
      expect(world.copies, `seed ${seed}`).toEqual([]);
    }
  });

  it("a computer dies while its person types", () => {
    for (const seed of seeds(3)) {
      const { world, typists, typing, same, base, names } = start(seed, 3, seed % 2 ? CALM : ROUGH);
      typing(15_000);
      const dead = names[seed % 3];
      world.crash(dead);
      typing(25_000, names.filter((name) => name !== dead));
      world.run(70_000);
      same();
      expect(typists.faults(world.texts()[0], base, [dead]), `seed ${seed}`).toEqual([]);
      expect(world.file).toBe(world.texts()[0]);
    }
  });

  it("a computer is cut off, both sides go on typing, and it comes back", () => {
    for (const seed of seeds(4)) {
      const { world, typists, typing, same, base, names } = start(seed, 3, seed % 2 ? CALM : ROUGH);
      typing(10_000);
      const away = names[seed % 3];
      world.cut(away);
      typing(seed % 4 < 2 ? 6_000 : 40_000);
      world.reconnect(away);
      typing(10_000);
      world.run(80_000);
      same();
      expect(typists.faults(world.texts()[0], base), `seed ${seed}`).toEqual([]);
    }
  });

  it("somebody wrote alone and offline, and meets the others", () => {
    for (const seed of seeds(4)) {
      const { world, typists, typing, same, base, names } = start(seed, 2, seed % 2 ? CALM : ROUGH);
      typing(seed % 4 < 2 ? 0 : 25_000);
      world.run(25_000);
      world.open("away");
      world.cut("away");
      typing(seed % 3 ? 40_000 : 3_000, [...names, "away"]);
      world.reconnect("away");
      typing(5_000, names);
      world.run(80_000);
      same();
      // What was saved alone is in the text or in a copy beside it, as today.
      const lost = typists.faults(world.texts()[0], base, ["away"]);
      expect(lost, `seed ${seed}`).toEqual([]);
      const everywhere = [...world.texts(), ...world.copies].join("");
      const missing = [...typists.typed].filter(([letter, name]) => name === "away" && !typists.deleted.has(letter) && !everywhere.includes(letter));
      expect(missing, `seed ${seed}`).toEqual([]);
    }
  });

  it("a wrong clock changes nothing", () => {
    for (const seed of seeds(3)) {
      const { world, typists, typing, same, base, names } = start(seed, 2, CALM);
      typing(30_000);
      const late = world.open("late", { disk: base });
      Object.assign(late.session, { born: 1 });
      typing(10_000, [...names, "late"]);
      world.run(60_000);
      same();
      expect(typists.faults(world.texts()[0], base), `seed ${seed}`).toEqual([]);
    }
  });

  it("an eleventh computer stays out, and a Viewer never writes", () => {
    const { world, typing, same } = start(3, 9, CALM);
    world.open("viewer", { canWrite: false });
    typing(5_000);
    world.open("eleventh");
    typing(5_000);
    world.run(5_000);
    expect(world.at("viewer").session.edit(0, 0, "x")).toBe(false);
    expect(world.at("eleventh").session.state).toBe("alone");
    expect(world.saves.filter(({ name }) => name === "viewer")).toEqual([]);
    world.computers.delete("eleventh");
    same();
  });

  it("the next one starts from the file again after everybody has left", () => {
    const { world, typing, same } = start(5, 2, CALM);
    typing(5_000);
    world.run(5_000);
    world.close("p1");
    world.run(40_000);
    expect(world.at("p0").session.state).toBe("alone");
    world.open("p2");
    const before = world.bytes;
    world.run(3_000);
    expect(world.bytes - before).toBeLessThan(5_000);
    expect(world.at("p2").session.state).toBe("together");
    same();
  });
});

describe("changes from outside", { timeout: LONG }, () => {
  it("another program changes the file on one of the computers", () => {
    for (const seed of seeds(3)) {
      const { world, typists, typing, same, base, names } = start(seed, 3, seed % 2 ? CALM : ROUGH);
      typing(10_000);
      world.run(30_000);
      const where = names[seed % 3];
      const added = typists.letters(4);
      for (const letter of added) typists.typed.set(letter, "agent");
      world.write(where, `${world.at(where).disk.text}\n${added}`);
      world.run(60_000);
      same();
      expect(typists.faults(world.texts()[0].replace("\n", ""), base), `seed ${seed}`).toEqual([]);
      expect(world.copies, `seed ${seed}`).toEqual([]);
    }
  });

  it("a computer that does not have the file open changes it", () => {
    for (const seed of seeds(3)) {
      const { world, typists, typing, same, base } = start(seed, 3, seed % 2 ? CALM : ROUGH);
      world.open("closed");
      world.close("closed");
      typing(10_000);
      world.run(30_000);
      const added = typists.letters(4);
      for (const letter of added) typists.typed.set(letter, "agent");
      world.write("closed", `${world.at("closed").disk.text}\n${added}`);
      world.run(60_000);
      same();
      expect(typists.faults(world.texts()[0].replace("\n", ""), base), `seed ${seed}`).toEqual([]);
      expect(world.copies, `seed ${seed}`).toEqual([]);
    }
  });
});

it("anything may happen: cut off, back, closed, opened, changed from outside", () => {
  const wrong: string[] = [];
  for (const seed of seeds(6)) {
    const { next, world, typists, base, names } = start(seed, 4, seed % 2 ? CALM : ROUGH);
    const here = () => names.filter((name) => world.at(name).open);
    let agents = 0;
    for (let step = 0; step < 12; step++) {
      const name = names[Math.floor(next() * names.length)];
      const computer = world.at(name);
      const what = next();
      if (!computer.open) world.open(name);
      else if (what < 0.3 && computer.online) world.cut(name);
      else if (what < 0.65 && !computer.online) world.reconnect(name);
      else if (what < 0.8 && computer.online && here().length > 1) {
        // What was typed in the last moment is saved before the page closes, as today.
        world.run(12_000);
        world.close(name);
      } else if (what < 0.9) {
        const added = typists.letters(3);
        for (const letter of added) typists.typed.set(letter, `agent${agents++}`);
        world.write(name, computer.disk.text + added);
      }
      world.run(next() * 12_000, () => here().forEach((one) => next() < 0.06 && typists.key(one)));
    }
    for (const name of names) if (!world.at(name).online) world.reconnect(name);
    world.run(120_000);
    const texts = world.texts();
    const doubled = typists.faults(texts[0], base).filter((fault) => fault.includes("times"));
    const everywhere = [...texts, ...world.copies].join("");
    const missing = [...typists.typed].filter(([letter]) => !typists.deleted.has(letter) && !everywhere.includes(letter));
    // Known limit: a few letters can be there twice after several people came back at once (design 6.9).
    if (new Set(texts).size > 1 || doubled.length > 6 || missing.length) wrong.push(`seed ${seed}: ${new Set(texts).size} texts, ${doubled.length} doubled, ${missing.length} missing`);
  }
  expect(wrong).toEqual([]);
}, LONG);

it("a long text on its way to a newcomer does not hold up what is typed", () => {
  const { world, typists } = start(4, 2, CALM, 6_000);
  world.at("p0").session.edit(0, 0, typists.letters(1));
  world.run(30_000);
  const late = world.open("late");
  world.run(500);
  expect(late.session.state).toBe("joining");
  const letter = typists.letters(1);
  world.at("p0").session.edit(0, 0, letter);
  world.run(500);
  expect(late.session.state).toBe("joining");
  expect(world.at("p1").session.text).toContain(letter);
  world.run(30_000);
  expect(new Set(world.texts()).size).toBe(1);
});

it("what is not a value of ours changes nothing", () => {
  const session = new TextSession("a1", fileOf("text"), true, 0);
  const good = { id: "b2", sid: "x", born: 1, since: 1, w: true, mv: null, sv: null, dig: "1", s: { t: 1, b: 0, f: 0, parts: ["+0.garbage", "+1.xxxxxxxxUnot base64", "zz"], ack: {} } };
  expect(readTextValue(good)).toEqual(good);
  for (const bad of [null, 1, "x", [], {}, { ...good, id: "" }, { ...good, sid: 5 }, { ...good, born: -1 }, { ...good, s: { ...good.s, parts: [1] } }, { ...good, s: { ...good.s, ack: { a: "1" } } }]) {
    expect(readTextValue(bad)).toBeNull();
    session.receive([bad]);
  }
  expect(session.state).toBe("alone");
  session.receive([{ ...good, sid: fileOf("text").sha.slice(0, 16), s: { ...good.s, parts: [`+0.${fileOf("text").sha.slice(0, 8)}UAAAA`, `+1.${fileOf("text").sha.slice(0, 8)}A|`] } }]);
  session.tick(1_000);
  expect(session.text).toBe("text");
});
