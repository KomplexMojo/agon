"use strict";

/**
 * #1097 (Darren, 2026-12-24): a guard the ambush tactic seats does not take from the resource it guards
 * (`initialState.baits`), or a delver that comes for it finds nothing. Any other warden, and any other
 * resource or body, is looted as before. Played through the runtime.
 */
const assert = require("node:assert/strict");

const { createRuntime } = require("../../../packages/runtime/src/runner/runtime.js");
const { buildAffinityEffectsFromInitialState, createCommandRuntimeCore } = require("../../../packages/runtime/src/commands/kernel/helpers.js");
const { buildUnifiedLevel } = require("../../fixtures/ui-ascii/unified-level.mjs");

const ROOM = ["#######", "#S....#", "#.....#", "#....E#", "#######"];
const pool = (current) => ({ current, max: current, regen: 1 });
const guard = { category: "warden", id: "guard", position: { x: 3, y: 2 }, motivations: ["defending"], affinities: [],
  vitals: { health: pool(20), mana: pool(10), stamina: pool(10), durability: pool(5) } };
const loot = (id, x) => ({ category: "resource", id, position: { x, y: 2 },
  vitals: { durability: pool(5) }, holdings: [{ id: `${id}-health`, kind: "vital", permanenceMode: "consumable", claimedBy: null, vitals: [{ key: "health", delta: 5 }] }] });

async function takes(actors, baits) {
  const level = buildUnifiedLevel({ id: "bait", tiles: ROOM, actors });
  const initialState = { ...level.initialState, ...(baits ? { baits } : {}) };
  const runtime = createRuntime({ core: createCommandRuntimeCore(), adapters: {}, runId: "test", clock: () => "fixed" });
  await runtime.init({ seed: 1, simConfig: level.simConfig, initialState, affinityEffects: buildAffinityEffectsFromInitialState(initialState) });
  for (let tick = 0; tick < 6; tick += 1) await runtime.step();
  return runtime.getTickFrames().filter((frame) => frame.phaseDetail === "apply").flatMap((frame) => frame.acceptedActions)
    .filter((action) => action.kind === "take").map((action) => action.params.targetId);
}

test("a guard takes the loot beside it, unless that is its bait", async () => {
  assert.deepEqual(await takes([guard, loot("chest", 4)]), ["chest"]);
  assert.deepEqual(await takes([guard, loot("chest", 4)], { guard: ["chest"] }), []);
});

test("it still takes what is not its bait", async () => {
  assert.deepEqual(await takes([guard, loot("chest", 4), loot("other", 2)], { guard: ["chest"] }), ["other"]);
});

test("a guard with an empty bait list loots as before", async () => {
  assert.deepEqual(await takes([guard, loot("chest", 4)], { guard: [] }), ["chest"]);
});

test("a level whose baits name someone who is not in it is refused", async () => {
  await assert.rejects(takes([guard, loot("chest", 4)], { nobody: ["chest"] }), /baits must map/);
  await assert.rejects(takes([guard, loot("chest", 4)], { guard: ["nothing"] }), /baits must map/);
  await assert.rejects(takes([guard, loot("chest", 4)], { guard: "chest" }), /baits must map/);
});

// ## TODO: Test Permutations
// - a guard whose authored strategy says to take its bait does take it
// - two ambushes in one level: each guard leaves its own bait only
