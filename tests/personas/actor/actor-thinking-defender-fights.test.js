/**
 * #1096: a thinking motivation must not disarm a defender. `exploring + defending` casts back at a
 * hostile in reach; with `goal_oriented` or `strategy_focused` it adopted "reach the exit", whose
 * proposals replaced the cast, and it was beaten without a blow. Played through the runtime.
 */
const assert = require("node:assert/strict");

const { createRuntime } = require("../../../packages/runtime/src/runner/runtime.js");
const { buildAffinityEffectsFromInitialState, createCommandRuntimeCore } = require("../../../packages/runtime/src/commands/kernel/helpers.js");
const { buildUnifiedLevel } = require("../../fixtures/ui-ascii/unified-level.mjs");

const HARMFUL = ["fire", "water", "earth", "wind", "decay", "corrode", "dark"];
const KINDS = [...HARMFUL, "growth", "fortify", "light"];
const attackOf = (kind) => `${kind}:${HARMFUL.includes(kind) ? "push" : "pull"}`;
const ROOM = ["#########", "S.......#", "#.......E", "#########"];

const pool = (current, regen = 0) => ({ current, max: current, regen });
// Short of mana from the start: a full light puller has nothing to fill, so it does not cast (#1100).
function fighter(category, id, x, motivations, key) {
  const [kind, expression] = key.split(":");
  return { category, id, position: { x, y: 1 }, motivations, activeAffinityKey: key,
    affinities: [{ kind, expression, stacks: 1, intensity: 1 }],
    vitals: { health: pool(30, 1), mana: { current: 40, max: 60, regen: 3 }, stamina: pool(12, 2), durability: pool(5, 1) } };
}

/** Plays `ticks` turns; returns what `self` cast, and where it ended. */
async function play(actors, ticks = 20) {
  const level = buildUnifiedLevel({ id: "thinking-defender", tiles: ROOM, actors });
  const runtime = createRuntime({ core: createCommandRuntimeCore(), adapters: {}, runId: "test", clock: () => "fixed" });
  await runtime.init({ seed: 1, ...level, affinityEffects: buildAffinityEffectsFromInitialState(level.initialState) });
  for (let tick = 0; tick < ticks; tick += 1) await runtime.step();
  const applied = runtime.getTickFrames().filter((frame) => frame.phaseDetail === "apply");
  const accepted = applied.flatMap((frame) => frame.acceptedActions).filter((action) => action.actorId === "self");
  const adopted = runtime.getTickFrames().map((frame) => frame.personaViews?.actor?.context?.cognition?.self?.adopted).find(Boolean);
  return { adopted, casts: accepted.filter((action) => action.kind === "cast_affinity"),
    end: applied.at(-1).emittedSnapshot.view.registry.actors.find((actor) => actor.id === "self") };
}

for (const kind of KINDS) {
  test(`a thinking ${kind} defender casts at the hostile beside it as an unthinking one does`, async () => {
    for (const role of ["warden", "delver"]) {
      const foe = fighter(role === "warden" ? "delver" : "warden", "foe", 4, ["defending"], attackOf(kind === "earth" ? "fire" : "earth"));
      const casts = {};
      for (const thinking of [null, "goal_oriented", "strategy_focused"]) {
        const self = fighter(role, "self", 3, ["exploring", "defending", ...(thinking ? [thinking] : [])], attackOf(kind));
        casts[thinking ?? "none"] = (await play([self, foe])).casts.length;
      }
      assert.ok(casts.none > 0, `${role}: ${JSON.stringify(casts)}`);
      assert.ok(casts.goal_oriented > 0, `${role}: ${JSON.stringify(casts)}`);
      assert.ok(casts.strategy_focused > 0, `${role}: ${JSON.stringify(casts)}`);
    }
  });
}

test("with nobody in reach a thinking defender still goes where its goal leads", async () => {
  for (const thinking of ["goal_oriented", "strategy_focused"]) {
    const { adopted, casts, end } = await play([fighter("delver", "self", 3, ["exploring", "defending", thinking], "fire:push")], 12);
    assert.equal(casts.length, 0, thinking);
    assert.equal(end.lifecycle, "exited", thinking);
    assert.deepEqual(adopted, { kind: "reach", place: "exit" }, `${thinking}: the goal is the cognition's own`);
  }
});

// ## TODO: Test Permutations
// - a hostile that leaves reach: the adopted goal resumes where it was
// - a defender out of mana walks on with its goal rather than waiting
