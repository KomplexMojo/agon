"use strict";

// #1097: the Configurator records which resources each guard of an ambush was seated to guard, as
// `InitialState.baits`, so the Actor can leave them alone.
const assert = require("node:assert/strict");

const load = async () => (await import("../../../packages/runtime/src/personas/configurator/controller.js")).createConfiguratorPersona({ clock: () => "2026-12-24T00:00:00.000Z" });
const pool = (current) => ({ current, max: current, regen: 1 });
const vitals = { health: pool(10), mana: pool(10), stamina: pool(10), durability: pool(5) };

test("every guard of an applied ambush is recorded with that ambush's loot, and nothing else is", async () => {
  const { baitsOf } = await load();
  assert.deepEqual(baitsOf([
    { tactic: "ambush", applied: true, guards: ["a", "b"], resources: ["loot"] },
    { tactic: "ambush", applied: true, guards: ["c"], resources: ["x", "y"] },
    { tactic: "ambush", applied: true, guards: ["d"], resources: [] },
    { tactic: "ambush", applied: false },
    { tactic: "retinue", applied: true, leader: "e", minions: [] },
  ]), { a: ["loot"], b: ["loot"], c: ["x", "y"] });
  assert.deepEqual(baitsOf(undefined), {});
});

test("the initial state carries the baits, without anyone who is not in the level", async () => {
  const configurator = await load();
  const build = (baits) => configurator.buildInitialStateArtifact({ meta: { id: "s", runId: "s", createdAt: "2026-12-24T00:00:00.000Z" },
    simConfigRef: { id: "c", schema: "agon/SimConfigArtifact", schemaVersion: 1 }, dimensions: { width: 5, height: 3 },
    terrain: Array.from({ length: 15 }, (_, i) => (i > 5 && i < 9 ? "floor" : "wall")), baits,
    actors: [{ category: "warden", id: "a", position: { x: 1, y: 1 }, motivations: ["defending"], vitals },
      { category: "resource", id: "loot", position: { x: 2, y: 1 }, vitals: { durability: pool(5) }, holdings: [] }] });
  assert.deepEqual(build({ a: ["loot", "gone"], b: ["loot"] }).baits, { a: ["loot"] });
  assert.equal(Object.hasOwn(build({ b: ["loot"] }), "baits"), false);
  assert.equal(Object.hasOwn(build(undefined), "baits"), false);
});
