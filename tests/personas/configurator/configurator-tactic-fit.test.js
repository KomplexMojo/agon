// #1041: tactics share the tiles a level has left; the one adding the most gives up first.
const assert = require("node:assert/strict");

const ids = (prefix, count) => Array.from({ length: count }, (_, index) => ({ id: `${prefix}${index + 1}` }));
const made = () => {
  const minions = ids("m", 4);
  const hazards = ids("h", 3);
  return {
    report: [
      { tactic: "ambush", applied: true, guards: ["w1"] },
      { tactic: "retinue", applied: true, leader: "w2", minions, note: "the warden share affords 4 of 6 minions" },
      { tactic: "shrine", applied: true, hazards, shrines: hazards },
    ],
    actors: minions, hazards,
    placement: [{ subject: { kind: "warden", ref: "w1" } }, ...[...minions, ...hazards].map(({ id }) => ({ subject: { ref: id } }))],
  };
};
const load = async () => (await import("../../../packages/runtime/src/personas/configurator/tactic-fit.js")).fitTacticsToTiles;
const roomFor = (limit) => ({ actors, hazards }) => actors.length + hazards.length <= limit;

test("everything stays, untouched, when the level seats it", async () => {
  const all = made();
  assert.equal((await load())(all, () => true), all);
});

test("the largest tactic gives up first, its row says so, and its constraints go with it", async () => {
  const fitted = (await load())(made(), roomFor(4));
  const [ambush, retinue, shrine] = fitted.report;
  assert.deepEqual(ambush, made().report[0]);
  assert.deepEqual(retinue.minions.map(({ id }) => id), ["m1", "m2"]);
  assert.equal(retinue.note, "the warden share affords 4 of 6 minions; the level has tiles for 2 of 4 minions");
  assert.deepEqual(shrine.hazards.map(({ id }) => id), ["h1", "h2"]);
  assert.deepEqual(shrine.shrines, shrine.hazards);
  assert.equal(shrine.note, "the level has tiles for 2 of 3 hazards");
  assert.deepEqual(fitted.placement.map(({ subject }) => subject.ref), ["w1", "m1", "m2", "h1", "h2"]);
});

test("nothing is given up when that would not help", async () => {
  const all = made();
  assert.equal((await load())(all, () => false), all);
});

// ## TODO: Test Permutations
// - a boss room's guards are shortened like a retinue's
// - an actor no constraint names still has a tile after the tactics take theirs
