/**
 * `agon run --actor` adds an actor to a unified level. Core setup refuses a mover
 * with no authored move cost, so the override must assemble one (#211).
 */
"use strict";

const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");

const ROOT = resolve(__dirname, "../..");
const read = (name) => JSON.parse(readFileSync(resolve(ROOT, "tests/fixtures/artifacts", name), "utf8"));

test("an added delver gets a movement stamina cost and the run initializes", async () => {
  const [{ applyActorOverrides }, { createRuntime }, { createCore }] = await Promise.all([
    import("../../packages/runtime/src/commands/run-helpers.js"),
    import("../../packages/runtime/src/runner/runtime.js"),
    import("../../packages/core-ts/src/index.ts"),
  ]);
  const simConfig = read("sim-config-artifact-v1-unified-run.json");
  const initialState = read("initial-state-artifact-v1-unified-run.json");
  const existing = { ...simConfig.actionCosts.movementStamina };

  applyActorOverrides(initialState, simConfig, { actorSpecs: ["actor_probe,1,2,delver"] });

  assert.equal(Number.isSafeInteger(simConfig.actionCosts.movementStamina.actor_probe), true);
  for (const [id, cost] of Object.entries(existing)) {
    assert.equal(simConfig.actionCosts.movementStamina[id], cost, `${id} keeps its authored cost`);
  }
  const runtime = createRuntime({ core: createCore(), adapters: {} });
  await runtime.init({ seed: 0, simConfig, initialState });
  assert.ok(runtime.getActorSnapshot().actors.some((actor) => actor.id === "actor_probe"));
});

test("a barrier added by override needs no move cost", async () => {
  const { applyActorOverrides } = await import("../../packages/runtime/src/commands/run-helpers.js");
  const simConfig = read("sim-config-artifact-v1-unified-run.json");
  const initialState = read("initial-state-artifact-v1-unified-run.json");
  applyActorOverrides(initialState, simConfig, { actorSpecs: ["barrier_1_3,1,3,barrier"] });
  assert.equal(Object.hasOwn(simConfig.actionCosts.movementStamina, "barrier_1_3"), false);
});

test("--vital-default sets the vitals it names on actors that have them, and nothing else (#1026)", async () => {
  const { applyActorOverrides, resolveVitalDefaults } = await import("../../packages/runtime/src/commands/run-helpers.js");
  const vital = (value) => ({ current: value, max: value, regen: 1 });
  const level = () => {
    const initialState = read("initial-state-artifact-v1-unified-run.json");
    const [first] = initialState.actors;
    initialState.actors = [
      { ...first, id: "foe", position: { x: 1, y: 2 }, vitals: { health: vital(9), mana: vital(8), stamina: vital(7), durability: vital(6) } },
      { ...first, id: "hero", vitals: { health: vital(5), mana: vital(4), stamina: vital(3), durability: vital(2) } },
      { ...first, id: "trap", position: { x: 1, y: 3 }, defeatVital: "durability", vitals: { mana: vital(20), durability: vital(30) } },
    ];
    return initialState;
  };
  const played = (defaults, vitalSpecs = []) => {
    const initialState = level();
    applyActorOverrides(initialState, read("sim-config-artifact-v1-unified-run.json"), { vitalSpecs, vitalDefaults: resolveVitalDefaults(defaults) });
    return Object.fromEntries(initialState.actors.map(({ id, vitals }) => [id, vitals]));
  };
  const before = Object.fromEntries(level().actors.map(({ id, vitals }) => [id, vitals]));
  const seven = { current: 7, max: 7, regen: 0 };

  const one = played(["health,7,7,0"]);
  assert.deepEqual(one, { hero: { ...before.hero, health: seven }, foe: { ...before.foe, health: seven }, trap: before.trap });

  const two = played(["health,7,7,0", "mana,3,4,1"]);
  assert.deepEqual(two.hero, { ...before.hero, health: seven, mana: { current: 3, max: 4, regen: 1 } });
  assert.deepEqual(two.trap, { ...before.trap, mana: { current: 3, max: 4, regen: 1 } });

  const wins = played(["health,7,7,0", "mana,3,4,1"], ["hero,health,2,2,0"]);
  assert.deepEqual(wins.hero.health, { current: 2, max: 2, regen: 0 });
  assert.deepEqual(wins.foe.health, seven);
  assert.equal(resolveVitalDefaults([]), null);
});

// ## TODO: Test Permutations
// - overriding an existing actor's position keeps its move cost unchanged
// - a warden added by override gets the default cost
