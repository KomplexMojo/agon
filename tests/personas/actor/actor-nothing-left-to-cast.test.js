"use strict";

/**
 * #1180: a warden whose only weapon is one the delver cancels learned that (#830) and then stood still
 * while it was hit. Struck by someone every one of its casts takes nothing from, a fighter now steps out
 * of reach, or towards an ally when there is no such step, and holds otherwise; the Actor's context says
 * whom it holds back from. Played through the runtime, for every kind that a push harms with.
 */
const assert = require("node:assert/strict");

const { createRuntime } = require("../../../packages/runtime/src/runner/runtime.js");
const { buildAffinityEffectsFromInitialState, createCommandRuntimeCore } = require("../../../packages/runtime/src/commands/kernel/helpers.js");
const { buildUnifiedLevel } = require("../../fixtures/ui-ascii/unified-level.mjs");

const HARMFUL = ["fire", "water", "earth", "wind", "decay", "corrode", "dark"];
const HALL = ["###########", "S.........#", "#.........#", "#.........#", "#.........#", "#.........E", "###########"];
const ROOMS = [{ id: "R1", x: 1, y: 1, width: 9, height: 5 }];
const pool = (current, regen = 0) => ({ current, max: current, regen });
const push = (kind, stacks = 1) => ({ kind, expression: "push", stacks, intensity: 1 });
const away = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));

function fighter(category, id, position, motivations, slots) {
  const keys = slots.map((slot) => `${slot.kind}:${slot.expression}`);
  return { category, id, position, motivations, affinities: slots, activeAffinityKey: keys[0],
    ...(keys.length > 1 ? { affinitySlots: keys.length, equippedAffinityKeys: keys } : {}),
    vitals: { health: pool(400), mana: pool(300, 20), stamina: pool(60, 10), durability: pool(1, 1) } };
}

/** Strikes with a kind `self` does not hold and wears `self`'s own, so that `self`'s casts take nothing. */
const striker = (kind, position) => fighter("delver", "foe", position, ["defending"], [push(kind === "earth" ? "fire" : "earth", 1), push(kind)]);

/** Plays `ticks` turns; one row a turn of what `self` did, where both stand, and what the Actor says of it. */
async function play({ actors, tiles = HALL, rooms = ROOMS, ticks = 12, commands }) {
  const level = buildUnifiedLevel({ id: "nothing-left", tiles, actors, approaches: { rooms } });
  const runtime = createRuntime({ core: createCommandRuntimeCore(), adapters: {}, runId: "test", clock: () => "fixed" });
  await runtime.init({ seed: 1, ...level, affinityEffects: buildAffinityEffectsFromInitialState(level.initialState) });
  const turns = [];
  for (let tick = 0; tick < ticks; tick += 1) {
    await runtime.step(commands ? { actorCommands: commands } : {});
    const applied = runtime.getTickFrames().filter((frame) => frame.phaseDetail === "apply").at(-1);
    const at = (id) => applied.emittedSnapshot.view.registry.actors.find((actor) => actor.id === id)?.position;
    const context = runtime.getTickFrames().map((frame) => frame.personaViews?.actor?.context).filter(Boolean).at(-1);
    turns.push({ did: applied.acceptedActions.find((action) => action.actorId === "self" && !action.kind.startsWith("emit_"))?.kind,
      self: at("self"), foe: at("foe"), ally: at("ally"), says: context.heldBack?.self ?? null });
  }
  return turns;
}

for (const motivations of [["defending"], ["patrolling", "defending"], ["attacking"], ["exploring", "defending"]]) {
  test(`a ${motivations.join("+")} warden with nothing left to cast steps out of its attacker's reach`, async () => {
    for (const kind of HARMFUL) {
      const turns = await play({ actors: [fighter("warden", "self", { x: 5, y: 3 }, motivations, [push(kind)]), striker(kind, { x: 4, y: 3 })] });
      const label = `${kind}: ${JSON.stringify(turns)}`;
      const beside = turns.findIndex((turn) => turn.did === "move");
      assert.ok(beside > 0 && beside <= 2, `it moves as soon as it has seen its cast fail; ${label}`);
      assert.ok(away(turns[beside].self, turns[beside].foe) >= 2, label);
      assert.deepEqual(turns[beside].says && { targetId: turns[beside].says.targetId, reason: turns[beside].says.reason },
        { targetId: "foe", reason: "casts_take_nothing" }, label);
    }
  });
}

test("a delver does the same", async () => {
  const foe = { ...striker("fire", { x: 4, y: 3 }), category: "warden" };
  const turns = await play({ actors: [fighter("delver", "self", { x: 5, y: 3 }, ["defending"], [push("fire")]), foe] });
  const step = turns.find((turn) => turn.did === "move");
  assert.ok(step && away(step.self, step.foe) >= 2, JSON.stringify(turns));
});

test("with no step out of reach it holds, and says why", async () => {
  const tiles = ["######", "S....#", "####E#", "######"];
  const turns = await play({ tiles, rooms: [], ticks: 6,
    actors: [fighter("warden", "self", { x: 4, y: 1 }, ["defending"], [push("fire")]), striker("fire", { x: 3, y: 1 })] });
  // The exit cell below is open to it, but no further from its attacker.
  assert.ok(turns.slice(1).every((turn) => turn.did === "wait"), JSON.stringify(turns));
  assert.ok(turns.slice(2).every((turn) => turn.says?.targetId === "foe" && turn.says.reason === "casts_take_nothing"), JSON.stringify(turns));
});

test("with no step out of reach it goes towards an ally in sight", async () => {
  // Against the east wall: the cells up and down the wall are as near its attacker as it is.
  const tiles = ["######", "S....#", "#....#", "#....#", "#....#", "#....E", "######"];
  const light = { kind: "light", expression: "emit", stacks: 5, intensity: 1 };
  const self = fighter("warden", "self", { x: 4, y: 2 }, ["defending"], [push("fire"), light]);
  const ally = fighter("warden", "ally", { x: 4, y: 5 }, ["stationary"], [push("water")]);
  const turns = await play({ tiles, rooms: [], ticks: 4, actors: [self, striker("fire", { x: 3, y: 2 }), ally] });
  const step = turns.find((turn) => turn.did === "move");
  assert.deepEqual(step?.self, { x: 4, y: 3 }, JSON.stringify(turns));
});

test("nobody strikes it: it keeps its place, and still says why it does not cast", async () => {
  const idle = { ...striker("fire", { x: 4, y: 3 }), motivations: ["stationary"] };
  const turns = await play({ actors: [fighter("warden", "self", { x: 5, y: 3 }, ["defending"], [push("fire")]), idle], ticks: 8 });
  assert.ok(turns.every((turn) => turn.self.x === 5 && turn.self.y === 3), JSON.stringify(turns));
  assert.equal(turns[3].did, "wait");
  assert.equal(turns[3].says?.targetId, "foe");
});

test("a stationary fighter holds and says why", async () => {
  const turns = await play({ actors: [fighter("warden", "self", { x: 5, y: 3 }, ["stationary", "defending"], [push("fire")]), striker("fire", { x: 4, y: 3 })] });
  assert.ok(turns.every((turn) => turn.did !== "move"), JSON.stringify(turns));
  assert.equal(turns[3].says?.reason, "casts_take_nothing");
});

test("one with a weapon left fights on, and has nothing to explain", async () => {
  const turns = await play({ actors: [fighter("warden", "self", { x: 5, y: 3 }, ["defending"], [push("fire"), push("water")]), striker("fire", { x: 4, y: 3 })] });
  assert.ok(turns.filter((turn) => turn.did === "cast_affinity").length >= 8, JSON.stringify(turns));
  assert.ok(turns.every((turn) => turn.did !== "move" && turn.says?.reason === undefined), JSON.stringify(turns));
});

test("it tries its cast again once the memory of it has lapsed", async () => {
  const turns = await play({ actors: [fighter("warden", "self", { x: 5, y: 3 }, ["stationary", "defending"], [push("fire")]), striker("fire", { x: 4, y: 3 })], ticks: 12 });
  assert.ok(turns.filter((turn) => turn.did === "cast_affinity").length === 2, JSON.stringify(turns));
});

// ## TODO: Test Permutations
// - an attacker with a second hostile it can still hurt goes for that one
// - its own lit emit still harms the attacker: it stays and says nothing
// - struck from out of sight: it steps away once that hostile is beside it again
