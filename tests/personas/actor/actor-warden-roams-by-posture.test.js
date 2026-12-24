"use strict";

/**
 * #1098 part 1 (Darren, 2026-12-24): `exploring`, `stealthy` and `friendly` move by walking to the exit,
 * which a warden cannot use, so a warden given only those stood still. It roams its own room as a patrol
 * does, in the manner of its posture. A mobility motivation of its own still decides (#1110), and a
 * delver is unchanged. Played through the runtime.
 */
const assert = require("node:assert/strict");

const { createRuntime } = require("../../../packages/runtime/src/runner/runtime.js");
const { buildAffinityEffectsFromInitialState, createCommandRuntimeCore } = require("../../../packages/runtime/src/commands/kernel/helpers.js");
const { buildUnifiedLevel } = require("../../fixtures/ui-ascii/unified-level.mjs");

const TILES = ["############", "#S...#.....#", "#....#.....#", "#..........#", "#....#.....#", "#...E#.....#", "############"];
const ROOMS = [{ id: "west", x: 1, y: 1, width: 4, height: 5 }, { id: "east", x: 6, y: 1, width: 5, height: 5 }];
const EAST_EDGE = 16;
const pool = (current, regen = 1) => ({ current, max: current, regen });
const mover = (category, id, x, y, motivations, affinities = []) => ({ category, id, position: { x, y }, motivations, affinities,
  ...(affinities.length ? { activeAffinityKey: `${affinities[0].kind}:${affinities[0].expression}` } : {}),
  vitals: { health: pool(30), mana: pool(40, 4), stamina: pool(12, 3), durability: pool(5) } });
const LIGHT = [{ kind: "light", expression: "emit", stacks: 6, intensity: 1 }];

/** Plays `ticks` turns; where each actor stood after every turn. */
async function play(actors, ticks = 40) {
  const level = buildUnifiedLevel({ id: "roam", tiles: TILES, actors, approaches: { rooms: ROOMS } });
  const runtime = createRuntime({ core: createCommandRuntimeCore(), adapters: {}, runId: "test", clock: () => "fixed" });
  await runtime.init({ seed: 1, ...level, affinityEffects: buildAffinityEffectsFromInitialState(level.initialState) });
  for (let tick = 0; tick < ticks; tick += 1) await runtime.step();
  return runtime.getTickFrames().filter((frame) => frame.phaseDetail === "apply").map((frame) =>
    Object.fromEntries(frame.emittedSnapshot.view.registry.actors.map((actor) => [actor.id, actor.position])));
}
const cells = (trail, id) => new Set(trail.map((turn) => `${turn[id].x},${turn[id].y}`));
const apart = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));

for (const motivations of [["exploring"], ["stealthy"], ["friendly"], ["exploring", "stealthy"], ["exploring", "friendly"], ["exploring", "attacking"]]) {
  test(`a ${motivations.join("+")} warden walks the whole edge of its room and stays in it`, async () => {
    const trail = await play([mover("warden", "w", 8, 3, motivations)]);
    assert.ok(cells(trail, "w").size >= EAST_EDGE, `${cells(trail, "w").size} cells`);
    assert.ok(trail.every((turn) => turn.w.x >= 6), "it stays in its room");
  });
}

for (const [motivations, distinct] of [[["stationary", "stealthy"], 1], [["stationary", "friendly"], 1], [["defending"], 1]]) {
  test(`a ${motivations.join("+")} warden stays where it was put`, async () => {
    assert.equal(cells(await play([mover("warden", "w", 8, 3, motivations)]), "w").size, distinct);
  });
}

test("a stealthy warden steps away from a hostile it meets, stays clear of it for a while, and does not pace", async () => {
  for (const slots of [[], LIGHT]) {
    const trail = await play([mover("warden", "w", 8, 3, ["stealthy"], slots), mover("delver", "d", 7, 3, ["stationary"], slots)], 60);
    const beside = trail.map((turn) => apart(turn.w, turn.d) <= 1);
    assert.ok(!beside.some((close, turn) => close && beside[turn + 1]), "never beside it two turns running");
    assert.ok(beside.filter(Boolean).length <= 8, `${beside.filter(Boolean).length} of 60 turns beside it`);
    assert.ok(trail.every((turn) => turn.w.x >= 6), "it stays in its room");
  }
});

test("a friendly warden roams only within reach of an ally that stays put", async () => {
  for (const slots of [[], LIGHT]) {
    const trail = await play([mover("warden", "w", 8, 3, ["friendly"], slots), mover("warden", "ally", 9, 3, ["stationary"])]);
    assert.ok(trail.every((turn) => apart(turn.w, turn.ally) <= 2), JSON.stringify(trail.map((turn) => turn.w)));
    assert.ok(cells(trail, "w").size > 1, "it does move");
  }
});

test("a warden outside every room, or in a level with none, waits as before", async () => {
  const trail = await play([mover("warden", "w", 5, 3, ["stealthy"])]);
  assert.equal(cells(trail, "w").size, 1);
});

// ## TODO: Test Permutations
// - two exploring wardens in one room
// - a roaming warden whose room is mostly furniture
