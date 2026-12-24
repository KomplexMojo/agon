"use strict";

/**
 * #1098 part 2 (Darren, 2026-12-24): `stealthy` and `friendly` have no combat role, so an actor struck from
 * beside it never answered. It now casts back at a hostile whose cast struck it last turn, when that
 * hostile is in reach. It never starts a fight, and never answers an ally. Every kind, delver and warden.
 */
const assert = require("node:assert/strict");

const { createRuntime } = require("../../../packages/runtime/src/runner/runtime.js");
const { buildAffinityEffectsFromInitialState, createCommandRuntimeCore } = require("../../../packages/runtime/src/commands/kernel/helpers.js");
const { buildUnifiedLevel } = require("../../fixtures/ui-ascii/unified-level.mjs");

const HARMFUL = ["fire", "water", "earth", "wind", "decay", "corrode", "dark"];
const KINDS = [...HARMFUL, "growth", "fortify", "light"];
const attackOf = (kind) => ({ kind, expression: HARMFUL.includes(kind) ? "push" : "pull", stacks: 1, intensity: 1 });
const ROOM = ["#########", "S.......#", "#.......E", "#########"];

function mover(category, id, x, motivations, slot) {
  // Short of every pool, so a restoring pull has something to fill (#537).
  const short = (max, regen = 0) => ({ current: max - 5, max, regen });
  return { category, id, position: { x, y: 1 }, motivations, affinities: slot ? [slot] : [],
    ...(slot ? { activeAffinityKey: `${slot.kind}:${slot.expression}` } : {}),
    vitals: { health: short(60, 1), mana: short(80, 3), stamina: short(20, 2), durability: short(10, 1) } };
}

/** Plays `ticks` turns; every accepted cast as `{ tick, by, at }`. */
async function casts(actors, ticks = 10) {
  const level = buildUnifiedLevel({ id: "answers", tiles: ROOM, actors });
  const runtime = createRuntime({ core: createCommandRuntimeCore(), adapters: {}, runId: "test", clock: () => "fixed" });
  await runtime.init({ seed: 1, ...level, affinityEffects: buildAffinityEffectsFromInitialState(level.initialState) });
  for (let tick = 0; tick < ticks; tick += 1) await runtime.step();
  return runtime.getTickFrames().filter((frame) => frame.phaseDetail === "apply").flatMap((frame) =>
    frame.acceptedActions.filter((action) => action.kind === "cast_affinity")
      .map((action) => ({ tick: frame.tick, by: action.actorId, at: action.params.targetId })));
}

for (const posture of ["stealthy", "friendly"]) {
  for (const kind of KINDS) {
    test(`a ${posture} actor answers a hostile that struck it, with ${kind}`, async () => {
      for (const [side, other] of [["warden", "delver"], ["delver", "warden"]]) {
        const played = await casts([mover(side, "self", 4, [posture], attackOf(kind)),
          mover(other, "foe", 5, ["defending"], attackOf(kind === "earth" ? "fire" : "earth"))]);
        const struck = played.find((cast) => cast.by === "foe" && cast.at === "self");
        const answer = played.find((cast) => cast.by === "self");
        assert.ok(struck && answer, `${side}: ${JSON.stringify(played)}`);
        assert.equal(answer.at, "foe");
        assert.ok(answer.tick > struck.tick, "it does not strike first");
      }
    });
  }

  test(`a ${posture} actor never starts a fight`, async () => {
    for (const side of ["warden", "delver"]) {
      const foe = mover(side === "warden" ? "delver" : "warden", "foe", 5, ["stationary"], attackOf("earth"));
      assert.deepEqual(await casts([mover(side, "self", 4, [posture], attackOf("fire")), foe]), [], side);
    }
  });

  test(`a stationary ${posture} actor answers too`, async () => {
    const played = await casts([mover("warden", "self", 4, ["stationary", posture], attackOf("fire")),
      mover("delver", "foe", 5, ["defending"], attackOf("earth"))]);
    assert.ok(played.some((cast) => cast.by === "self" && cast.at === "foe"));
  });
}

test("the answer is ordered with the turn's other combat, not after every wait", async () => {
  const [{ createActorPersona }, { TickPhases }] = await Promise.all([
    import("../../../packages/runtime/src/personas/actor/persona.js"),
    import("../../../packages/runtime/src/personas/_shared/tick-state-machine.mts"),
  ]);
  const tiles = ["#######", "#.....#", "#######"];
  const actor = (id, alignment, x, motivations) => ({ id, alignment, lifecycle: "alive", position: { x, y: 1 }, motivations,
    affinities: [attackOf("fire")], activeAffinityKey: "fire:push", capabilities: { canMove: true, canCast: true, canEquip: true, canExit: false },
    vitals: { mana: { current: 40, max: 40, regen: 0 } } });
  for (const [motivations, receivedHits, intentClass] of [
    [["stealthy"], [{ tick: 1, event: "cast", kind: "earth", expression: "push", sourceId: "foe" }], 500],
    [["stationary", "friendly"], [{ tick: 1, event: "cast", kind: "earth", expression: "push", sourceId: "foe" }], 500],
    [["stationary", "friendly"], [{ tick: 1, event: "field", kind: "earth", expression: "emit", sourceId: "foe" }], 100],
  ]) {
    const actors = [actor("self", "dungeon", 2, motivations), actor("foe", "external", 3, ["defending"])];
    const persona = createActorPersona({ clock: () => "fixed" });
    const payload = { actorId: "self", observation: { tick: 2, actors, tiles: { baseTiles: tiles } }, baseTiles: tiles, initialState: { actors }, receivedHits };
    persona.advance({ phase: TickPhases.OBSERVE, event: "observe", payload, tick: 2 });
    persona.advance({ phase: TickPhases.DECIDE, event: "decide", payload, tick: 2 });
    const { intentions } = persona.advance({ phase: TickPhases.DECIDE, event: "propose", payload, tick: 2 });
    assert.equal(intentions.find((entry) => entry.actorId === "self").intentClass, intentClass, motivations.join("+"));
  }
});

test("exploring alone still does not answer", async () => {
  const played = await casts([mover("warden", "self", 4, ["exploring"], attackOf("fire")),
    mover("delver", "foe", 5, ["defending"], attackOf("earth"))]);
  assert.ok(!played.some((cast) => cast.by === "self"));
});

// ## TODO: Test Permutations
// - struck by an ally's misplaced cast: no answer
// - struck by a hazard's field: no answer, there is no one to answer
