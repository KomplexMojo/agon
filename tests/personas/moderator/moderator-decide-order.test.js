/**
 * The Moderator rules DECIDE order too, from the previous tick's intentions (#164).
 *
 * Decide order matters because each actor sees `reservedTargets`, the tiles claimed by
 * actors that decided earlier in the same tick, so whoever decides first takes a contested
 * tile before resolution order is consulted. Intentions do not exist until an actor has
 * decided, so the ruling reads LAST tick's (maintainer ruling, 2026-10-18): the same signal
 * resolution order uses, one tick stale. Ties, and all of tick 1, go to the run's seeded coin (#1138).
 */
"use strict";

const assert = require("node:assert/strict");

async function moderator() {
  return import("../../../packages/runtime/src/personas/moderator/persona.js");
}
async function contract() {
  return import("../../../packages/runtime/src/contracts/actor-intention.js");
}

async function tied(input) {
  const { orderActorsForDecision } = await moderator();
  const { buildActorIntention } = await contract();
  return orderActorsForDecision({ ...input, previousIntentions: input.actorIds.map((actorId) =>
    buildActorIntention({ actorId, intentClass: 200, intentTag: "mobile_lateral", tick: 1 })) });
}

test("the higher previous intent decides first, and unreported actors decide last", async () => {
  const { orderActorsForDecision } = await moderator();
  const { buildActorIntention } = await contract();
  const previousIntentions = [
    buildActorIntention({ actorId: "z_delver", intentClass: 500, intentTag: "in_range_combat", tick: 1 }),
    buildActorIntention({ actorId: "a_warden", intentClass: 200, intentTag: "mobile_lateral", tick: 1 }),
  ];
  for (let seed = 0; seed < 10; seed += 1) {
    assert.deepEqual(orderActorsForDecision({ actorIds: ["a_new", "a_warden", "z_delver"], previousIntentions, seed, tick: 2 }),
      ["z_delver", "a_warden", "a_new"]);
  }
});

for (const [name, order] of [
  ["equal previous intents", (input) => tied(input)],
  ["no previous intentions", async (input) => (await moderator()).orderActorsForDecision(input)],
]) {
  test(`with ${name} a fair coin decides, never the name (#1138)`, async () => {
    const actorIds = ["aaa", "mmm", "zzz"];
    const first = { aaa: 0, mmm: 0, zzz: 0 };
    for (let seed = 0; seed < 30; seed += 1) for (let tick = 1; tick <= 50; tick += 1) {
      first[(await order({ actorIds, seed, tick }))[0]] += 1;
    }
    for (const count of Object.values(first)) assert.ok(count > 420 && count < 580, `${count} of 1500`);
  });

  test(`with ${name} the listing does not matter and the same turn is ordered the same way`, async () => {
    const expected = await order({ actorIds: ["a", "b", "c", "d"], seed: 3, tick: 9 });
    assert.deepEqual([...expected].sort(), ["a", "b", "c", "d"]);
    assert.deepEqual(await order({ actorIds: ["d", "b", "a", "c"], seed: 3, tick: 9 }), expected);
  });
}

test("who claims first is not simply who strikes first: the two coins are drawn apart", async () => {
  const { orderActorsForDecision, orderActorsForResolution } = await moderator();
  let same = 0;
  for (let tick = 0; tick < 200; tick += 1) {
    const input = { actorIds: ["a", "b"], seed: 1, tick };
    if (orderActorsForDecision(input)[0] === orderActorsForResolution(input)[0]) same += 1;
  }
  assert.ok(same > 60 && same < 140, `${same} of 200`);
});

// BINDING: the runner must actually ask actors to propose in that order. `z_delver` sorts
// last by id and by the authored array, so it can only decide first on tick 2 because its
// tick-1 intent was combat.
const FIXED = "2026-01-01T00:00:00.000Z";
const WIDTH = 7;
const HEIGHT = 5;

function terrain() {
  const tiles = ["#######", "#.....#", "S.....#", "#....E#", "#######"];
  const kind = { "#": "wall", ".": "floor", S: "spawn", E: "exit" };
  return tiles.flatMap((row) => [...row].map((cell) => kind[cell]));
}

async function decideOrders({ delverMotivation, delverPos, wardenPos, ticks = 2, seed = 0, category = "delver" }) {
  const [{ createRuntime }, { createCore }, { createConfiguratorPersona }] = await Promise.all([
    import("../../../packages/runtime/src/runner/runtime.js"),
    import("../../../packages/core-ts/src/index.ts"),
    import("../../../packages/runtime/src/personas/configurator/controller.js"),
  ]);
  const configurator = createConfiguratorPersona({ clock: () => FIXED });
  const layout = {
    width: WIDTH, height: HEIGHT, terrain: terrain(),
    rooms: [{ id: "R1", x: 1, y: 1, width: 5, height: 3 }],
    spawnApproach: { x: 1, y: 2 }, exitApproach: { x: 5, y: 3 },
  };
  const simConfig = configurator.buildSimConfigArtifact({
    meta: { id: "decide_sim", runId: "decide", createdAt: FIXED },
    planRef: { id: "plan", schema: "agon/PlanArtifact", schemaVersion: 1 },
    layout,
    movementStamina: { a_warden: 0, z_delver: 0 },
  });
  const initialState = configurator.buildInitialStateArtifact({
    meta: { id: "decide_state", runId: "decide", createdAt: FIXED },
    simConfigRef: { id: simConfig.meta.id, schema: simConfig.schema, schemaVersion: 1 },
    dimensions: { width: WIDTH, height: HEIGHT },
    terrain: layout.terrain,
    actors: [
      { id: "a_warden", category: "warden", position: wardenPos, motivations: ["patrolling"],
        vitals: { health: { current: 60, max: 60, regen: 0 } } },
      { id: "z_delver", category, position: delverPos, motivations: [delverMotivation],
        vitals: { health: { current: 10, max: 10, regen: 0 }, mana: { current: 100, max: 100, regen: 0 } },
        affinities: [{ kind: "fire", expression: "push", stacks: 2 }], activeAffinityKey: "fire:push" },
    ],
  });
  const runtime = createRuntime({ core: createCore(), adapters: {} });
  await runtime.init({ seed, simConfig, initialState });
  for (let i = 0; i < ticks; i += 1) await runtime.step();
  return runtime.getTickFrames()
    .filter((frame) => frame?.phaseDetail === "decide")
    .map((frame) => {
      const seen = [];
      for (const action of frame.personaActions || []) {
        if (typeof action?.actorId === "string" && !seen.includes(action.actorId)) seen.push(action.actorId);
      }
      return seen;
    });
}

test("an actor whose last intent was combat decides first on the next tick, whatever the coin", async () => {
  // The kind is data: any affinity the delver can cast at an adjacent warden serves.
  for (let seed = 0; seed < 6; seed += 1) {
    const orders = await decideOrders({ delverMotivation: "attacking", wardenPos: { x: 4, y: 2 }, delverPos: { x: 3, y: 2 }, seed });
    assert.deepEqual(orders[1], ["z_delver", "a_warden"]);
  }
});

test("equal previous intents take turns deciding first, by the run's seed (the control)", async () => {
  // Two wardens on patrol: neither has an exit, so their intents match.
  const run = (seed) => decideOrders({ delverMotivation: "patrolling", category: "warden", wardenPos: { x: 4, y: 2 },
    delverPos: { x: 2, y: 2 }, ticks: 12, seed });
  const once = await run(5);
  assert.deepEqual(await run(5), once);
  assert.notDeepEqual(await run(6), once, "another seed takes other turns");
  assert.deepEqual(new Set(once.map((order) => order[0])), new Set(["a_warden", "z_delver"]));
});

// ## TODO: Test Permutations
// - three actors where the middle one held the only combat intent last tick
// - an actor that exited or was defeated drops out of the next tick's decide order
