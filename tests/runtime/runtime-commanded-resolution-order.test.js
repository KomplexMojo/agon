/**
 * #1128: a commanded action takes its place in the turn by what it does. A commanded cast used to
 * resolve after everything else, so a computer-played attacker always struck first and a hostile's
 * step out of reach always beat the player's cast.
 */
const assert = require("node:assert/strict");
const { buildUnifiedLevel, viableVitals } = require("../fixtures/ui-ascii/unified-level.mjs");

const CAST = (targetId) => ({ kind: "cast_affinity", params: { targetId } });

async function playTurn({ control, player, other, command, commanded = {} }) {
  const [{ createRuntime }, { createCore }] = await Promise.all([
    import("../../packages/runtime/src/runner/runtime.js"),
    import("../../packages/core-ts/src/index.ts"),
  ]);
  const actor = (category, { id, x, motivation, health = 30, stamina = 60, affinity: [kind, expression] }) => ({
    category, id, position: { x, y: 1 }, motivations: [motivation], activeAffinityKey: `${kind}:${expression}`,
    affinities: [{ kind, expression, stacks: 2, intensity: 2 }],
    vitals: { ...viableVitals({ mana: 400, stamina }), health: { current: health, max: 30, regen: 1 } },
  });
  const runtime = createRuntime({ core: createCore(), adapters: {}, clock: () => "2026-12-24T00:00:00.000Z" });
  await runtime.init({ seed: 0, ...buildUnifiedLevel({
    id: "commanded_order", tiles: ["##########", "S........E", "##########"],
    actors: [actor("delver", { affinity: ["fire", "push"], ...player, motivation: control }),
      actor("warden", { affinity: ["earth", "push"], ...other })],
  }) });
  await runtime.step({ actorCommands: { [player.id]: command, ...commanded } });
  const applied = runtime.getTickFrames().filter((frame) => frame.phaseDetail === "apply").at(-1);
  const actors = runtime.getActorSnapshot().actors;
  return {
    order: applied.acceptedActions.map((action) => `${action.actorId}:${action.kind}`),
    vital: (id, vital) => actors.find((entry) => entry.id === id).vitals[vital].current,
  };
}

for (const control of ["user_controlled", "ai_controlled"]) {
  test(`${control}: a commanded cast meets an attacker's cast as an equal`, async () => {
    // Equals are told apart by stamina (#1129), so either may go first.
    for (const [player, other] of [[60, 40], [40, 60]]) {
      const { order } = await playTurn({ control, command: CAST("zzz"),
        player: { id: "aaa", x: 3, stamina: player }, other: { id: "zzz", x: 4, stamina: other, motivation: "attacking" } });
      assert.deepEqual(order, player > other ? ["aaa:cast_affinity", "zzz:cast_affinity"] : ["zzz:cast_affinity", "aaa:cast_affinity"]);
    }
  });

  test(`${control}: a commanded cast lands before the hostile steps out of reach`, async () => {
    // The hostile is first by id and steps from range 2 to range 3 in the same turn. The caster
    // cannot see it itself; its commander can.
    const { order, vital } = await playTurn({ control, command: CAST("aaa"),
      player: { id: "zzz", x: 3 }, other: { id: "aaa", x: 5, motivation: "stationary" },
      commanded: { aaa: { kind: "move", params: { direction: "east" } } } });
    assert.deepEqual(order, ["zzz:cast_affinity", "aaa:move"]);
    assert.ok(vital("aaa", "durability") < 10, "the cast hit");
  });

  test(`${control}: in a mutual kill the commanded actor is not always the one that falls`, async () => {
    // Either cast would down the other: growth drawn out of it, decay pushed into it.
    const { order, vital } = await playTurn({ control, command: CAST("zzz"),
      player: { id: "aaa", x: 3, health: 1, affinity: ["growth", "pull"] },
      other: { id: "zzz", x: 4, health: 1, stamina: 40, affinity: ["decay", "push"], motivation: "attacking" } });
    assert.deepEqual(order, ["aaa:cast_affinity"]);
    assert.ok(vital("aaa", "health") > 0 && vital("zzz", "health") === 0);
  });

  test(`${control}: a commanded pursuit resolves before a hostile's idle turn`, async () => {
    const { order } = await playTurn({ control, command: { kind: "move", params: { direction: "east" } },
      player: { id: "zzz", x: 2 }, other: { id: "aaa", x: 7, motivation: "stationary" } });
    assert.equal(order[0], "zzz:move");
  });
}

// ## TODO: Test Permutations
// - two commanded actors casting at each other in the same turn
// - a commanded sprint towards a hostile
