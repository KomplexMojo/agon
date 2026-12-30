"use strict";

/**
 * #1099 (Darren, 2026-12-24): a `friendly` actor remembers where it last saw its ally and goes back
 * there. Levels are unlit, so an ally two tiles off is out of sight, and it used to lose its ally at
 * the first gap and walk out of the exit alone. Played through the runtime; no affinity plays a part.
 */
const assert = require("node:assert/strict");

const { createRuntime } = require("../../../packages/runtime/src/runner/runtime.js");
const { buildAffinityEffectsFromInitialState, createCommandRuntimeCore } = require("../../../packages/runtime/src/commands/kernel/helpers.js");
const { buildUnifiedLevel } = require("../../fixtures/ui-ascii/unified-level.mjs");

const ROOM = ["############", "#S.........#", "#..........#", "#.........E#", "#..........#", "############"];
const CORRIDOR = ["############", "#S........E#", "############"];
const pool = (current, regen = 1) => ({ current, max: current, regen });
const delver = (id, x, y, motivations) => ({ category: "delver", id, position: { x, y }, motivations, affinities: [],
  vitals: { health: pool(30), mana: pool(10), stamina: pool(12, 3), durability: pool(5) } });

/** Plays `ticks` turns; every actor's position per turn (null once it has left), and the Actor's memory of allies. */
async function play(tiles, actors, ticks) {
  const level = buildUnifiedLevel({ id: "friendly", tiles, actors });
  const runtime = createRuntime({ core: createCommandRuntimeCore(), adapters: {}, runId: "test", clock: () => "fixed" });
  await runtime.init({ seed: 1, ...level, affinityEffects: buildAffinityEffectsFromInitialState(level.initialState) });
  for (let tick = 0; tick < ticks; tick += 1) await runtime.step();
  const frames = runtime.getTickFrames();
  const trail = frames.filter((frame) => frame.phaseDetail === "apply").map((frame) =>
    Object.fromEntries(frame.emittedSnapshot.view.registry.actors.map((actor) =>
      [actor.id, actor.lifecycle === "alive" ? actor.position : null])));
  return { trail, allies: frames.map((frame) => frame.personaViews?.actor?.context?.allies?.pal) };
}
const apart = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));

test("in the dark a friendly actor stays by an ally that stays put", async () => {
  const { trail } = await play(ROOM, [delver("pal", 3, 2, ["friendly"]), delver("ally", 4, 2, ["stationary"])], 40);
  assert.ok(trail.every((turn) => turn.pal && apart(turn.pal, turn.ally) <= 2), JSON.stringify(trail.map((turn) => turn.pal)));
});

test("it steps out of that ally's sight once, comes back, and does not pace", async () => {
  const { trail } = await play(ROOM, [delver("pal", 3, 2, ["friendly"]), delver("ally", 4, 2, ["stationary"])], 40);
  const late = trail.slice(12).map((turn) => `${turn.pal.x},${turn.pal.y}`);
  assert.equal(new Set(late).size, 1, late.join(" "));
  assert.equal(apart(trail.at(-1).pal, trail.at(-1).ally), 1);
});

test("two friendly actors do not hold each other back: both leave, in the open and in a corridor", async () => {
  for (const [tiles, y] of [[ROOM, 2], [CORRIDOR, 1]]) {
    const { trail } = await play(tiles, [delver("pal", 2, y, ["friendly"]), delver("ally", 3, y, ["friendly"])], 60);
    assert.deepEqual(trail.at(-1), { pal: null, ally: null }, tiles === ROOM ? "room" : "corridor");
  }
});

test("it gives its ally a turn to catch up, so two friendly actors do not turn back into each other", async () => {
  const { trail } = await play(ROOM, [delver("pal", 1, 3, ["friendly"]), delver("ally", 1, 1, ["friendly"])], 40);
  const cells = trail.map((turn) => turn.pal).filter(Boolean).map(({ x, y }) => `${x},${y}`);
  const returned = cells.filter((cell, index) => index > 1 && cell === cells[index - 2] && cell !== cells[index - 1]);
  assert.deepEqual(returned, [], cells.join(" "));
});

test("with an ally that walks out it goes out after it, and remembers no one", async () => {
  const { trail, allies } = await play(CORRIDOR, [delver("pal", 1, 1, ["friendly"]), delver("ally", 3, 1, ["exploring"])], 40);
  assert.deepEqual(trail.at(-1), { pal: null, ally: null });
  assert.equal(allies.at(-1), undefined);
});

test("one that never saw an ally walks out as before", async () => {
  const { trail, allies } = await play(ROOM, [delver("pal", 1, 1, ["friendly"]), delver("ally", 8, 4, ["stationary"])], 1);
  assert.equal(allies.at(-1), undefined);
  assert.notDeepEqual(trail[0].pal, { x: 1, y: 1 });
});

test("only a friendly actor keeps such a memory", async () => {
  const { allies } = await play(ROOM, [delver("pal", 3, 2, ["exploring"]), delver("ally", 4, 2, ["stationary"])], 5);
  assert.ok(allies.every((entry) => entry === undefined));
});

// #1157: with `exploring` in the stack it looks for an ally it lost once, then leaves without it.
const DOOR = ["#############", "S.....#.....#", "E.....#.....#", "#...........#", "#.....#.....#", "#############"];
const lantern = (actor) => ({ ...actor, affinities: [{ kind: "light", expression: "emit", stacks: 9 }], activeAffinityKey: "light:emit",
  vitals: { ...actor.vitals, mana: pool(2000, 200) } });
const cellsOf = (trail) => trail.map((turn) => turn.pal).filter(Boolean).map(({ x, y }) => `${x},${y}`);
const stepsBack = (cells) => cells.filter((cell, index) => index > 1 && cell === cells[index - 2] && cell !== cells[index - 1]).length;

for (const kinds of [["friendly", "exploring"], ["exploring", "friendly"], ["friendly", "exploring", "goal_oriented"], ["friendly", "exploring", "attacking"]]) {
  test(`${kinds.join("+")} leaves a level where its ally stands still (#1157)`, async () => {
    for (const [x, y] of [[8, 3], [9, 2], [10, 3]]) {
      for (const light of [(actor) => actor, lantern]) {
        const { trail } = await play(DOOR, [light(delver("pal", 9, 3, kinds)), delver("ally", x, y, ["stationary"])], 40);
        const cells = cellsOf(trail);
        assert.equal(trail.at(-1).pal, null, `ally at ${x},${y}: ${cells.join(" ")}`);
        assert.ok(cells.length <= 20, `${cells.length} turns`);
        // One look is one step back and one on again.
        assert.ok(stepsBack(cells) <= 2, cells.join(" "));
      }
    }
  });
}

test("it does go back once to look for the ally it lost (#1157)", async () => {
  const { trail, allies } = await play(DOOR, [delver("pal", 9, 3, ["friendly", "exploring"]), delver("ally", 9, 2, ["stationary"])], 40);
  const apartFrom = trail.filter((turn) => turn.pal).map((turn) => apart(turn.pal, turn.ally));
  const lost = apartFrom.findIndex((distance) => distance > 1);
  assert.ok(lost >= 0 && apartFrom.slice(lost).some((distance) => distance === 1), apartFrom.join(" "));
  assert.ok(allies.some((entry) => entry?.looked?.includes("ally")));
});

test("in generated four-room levels an ally that walks out does not leave it pacing (#1157)", async () => {
  // It paced for some 150 of 160 turns on these three seeds of the first sixteen.
  const { runScenario } = await import("../../../scripts/testing/simulation-lib.mjs");
  const spec = (id, motivation) => `count=1;id=${id};motivation=${motivation};vitals=health:60:2,mana:60:6,stamina:10:2,durability:10:1`;
  const runs = await Promise.all([1, 4, 8].map((seed) => runScenario({ id: `four-rooms-${seed}`, ticks: 80, args: ["--room", "size=medium;count=4",
    "--delver", spec("pal", "friendly+exploring"), "--delver", spec("mate", "exploring"), "--seed", String(seed)] })));
  for (const run of runs) assert.equal(run.metrics?.exited, 2, `${run.id}: ${run.createError ?? run.runError ?? JSON.stringify(run.metrics)}`);
});

test("plain friendly still stays with an ally that stands still, in the same level (#1157)", async () => {
  for (const kinds of [["friendly"], ["friendly", "goal_oriented"]]) {
    const { trail } = await play(DOOR, [delver("pal", 9, 3, kinds), delver("ally", 9, 2, ["stationary"])], 60);
    assert.equal(apart(trail.at(-1).pal, trail.at(-1).ally), 1, kinds.join("+"));
  }
});

// ## TODO: Test Permutations
// - an ally whose tile it cannot reach again: the look ends after its turns
// - a warden pair, one patrolling and one friendly
// - an ally defeated out of sight: the friendly actor finds the body and moves on
