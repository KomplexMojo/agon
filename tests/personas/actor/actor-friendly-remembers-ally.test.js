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

// ## TODO: Test Permutations
// - a warden pair, one patrolling and one friendly
// - an ally defeated out of sight: the friendly actor finds the body and moves on
