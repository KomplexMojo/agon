/**
 * An attacker keeps at its target, played through the runtime in an unlit room (sight one tile).
 * #1102: its own push knocks the target out of sight, and it goes where the push sent it.
 * #1103: fighting with an emit or draw, it stays where the field reaches instead of pacing.
 */
const assert = require("node:assert/strict");

const { createRuntime } = require("../../../packages/runtime/src/runner/runtime.js");
const { buildAffinityEffectsFromInitialState, createCommandRuntimeCore } = require("../../../packages/runtime/src/commands/kernel/helpers.js");
const { knockedTo } = require("../../../packages/runtime/src/personas/actor/proposal-helpers.js");
const { buildUnifiedLevel } = require("../../fixtures/ui-ascii/unified-level.mjs");

const HARMFUL = ["fire", "water", "earth", "wind", "decay", "corrode", "dark"];
const ROOM = ["##############", "S............#", "#............#", "#............#", "#............#", "#............E", "##############"];

const pool = (current, regen = 0) => ({ current, max: current, regen });
const actor = (category, id, x, y, motivations, slot, vitals = {}) => ({ category, id, position: { x, y }, motivations,
  affinities: slot ? [slot] : [], ...(slot ? { activeAffinityKey: `${slot.kind}:${slot.expression}` } : {}),
  vitals: { health: pool(30, 1), mana: pool(200, 20), stamina: pool(12, 2), durability: pool(5), ...vitals } });

async function play(actors, ticks) {
  const level = buildUnifiedLevel({ id: "keeps-target", tiles: ROOM, actors });
  const runtime = createRuntime({ core: createCommandRuntimeCore(), adapters: {}, runId: "test", clock: () => "fixed" });
  await runtime.init({ seed: 1, ...level, affinityEffects: buildAffinityEffectsFromInitialState(level.initialState) });
  for (let tick = 0; tick < ticks; tick += 1) await runtime.step();
  const applied = runtime.getTickFrames().filter((frame) => frame.phaseDetail === "apply");
  const accepted = applied.flatMap((frame) => frame.acceptedActions).filter((action) => action.actorId === "self");
  const of = (kind) => accepted.filter((action) => action.kind === kind).length;
  return { casts: of("cast_affinity"), moves: of("move"),
    foe: applied.at(-1).emittedSnapshot.view.registry.actors.find((entry) => entry.id === "foe") };
}

for (const kind of HARMFUL) {
  test(`a ${kind} attacker follows a target its own push knocked out of sight, and defeats it`, async () => {
    for (const [role, other] of [["warden", "delver"], ["delver", "warden"]]) {
      const slot = { kind, expression: "push", stacks: 2, intensity: 2 };
      const { casts, foe } = await play([actor(role, "self", 6, 3, ["attacking"], slot),
        actor(other, "foe", 7, 3, ["defending"], null)], 40);
      assert.ok(casts >= 4, `${role} cast ${casts} times`);
      assert.equal(foe.lifecycle, "defeated", role);
    }
  });
}

test("a target its own cast felled out of sight is not gone looking for", async () => {
  for (const kind of HARMFUL) {
    const slot = { kind, expression: "push", stacks: 2, intensity: 2 };
    const { casts, moves } = await play([actor("warden", "self", 6, 3, ["attacking"], slot),
      actor("delver", "foe", 7, 3, ["defending"], null, { health: pool(1), durability: pool(1), stamina: pool(1), mana: pool(1) })], 10);
    assert.deepEqual([casts, moves], [1, 0], kind);
  }
});

for (const kind of HARMFUL) {
  test(`a ${kind} attacker with only an emit or draw stays on its target, and wears it down`, async () => {
    for (const expression of ["emit", "draw"]) {
      const slot = { kind, expression, stacks: 1, intensity: 2 };
      // Beside it in line, the field reaches; from the diagonal it takes one step first.
      for (const [y, steps] of [[3, 0], [2, 1]]) {
        const { moves, foe } = await play([actor("delver", "self", 6, y, ["attacking"], slot),
          actor("warden", "foe", 7, 3, ["stationary"], null, { health: pool(200), stamina: pool(4), mana: pool(4) })], 12);
        assert.equal(moves, steps, `${expression} from y ${y}`);
        const lost = 200 - foe.vitals.health.current;
        assert.ok(lost > 0, `${expression} from y ${y}: the target lost ${lost} health`);
      }
    }
  });
}

test("where a push sends its target: by intensity and kind, within range, never through a wall or an actor", () => {
  const baseTiles = ROOM;
  const caster = { x: 2, y: 3 };
  const send = (slot, struck = { x: 3, y: 3 }, view = { actors: [] }) => knockedTo({ caster, struck, slot, baseTiles, view, actorId: "self" });
  const push = (extra) => ({ kind: "fire", expression: "push", stacks: 6, intensity: 1, ...extra });
  assert.deepEqual(send(push()), { x: 4, y: 3 });
  assert.deepEqual(send(push({ intensity: 3 })), { x: 6, y: 3 });
  assert.deepEqual(send(push({ kind: "wind", intensity: 2 })), { x: 7, y: 3 }, "wind sends twice as far");
  assert.deepEqual(send(push({ intensity: 3, stacks: 2 })), { x: 4, y: 3 }, "never past the caster's range");
  assert.deepEqual(send(push({ intensity: 5 }), { x: 3, y: 4 }), { x: 4, y: 5 }, "a wall stops it");
  assert.deepEqual(send(push({ intensity: 3 }), { x: 3, y: 3 }, { actors: [{ id: "o", position: { x: 5, y: 3 } }] }), { x: 4, y: 3 }, "so does an actor");
  assert.deepEqual(send(push({ expression: "pull", intensity: 5 }), { x: 6, y: 3 }), { x: 3, y: 3 }, "a pull stops beside the caster");
});

// ## TODO: Test Permutations
// - the target steps aside before it is found: the attacker looks once, then forgets
// - an emit whose mana has run out does not hold the attacker in place
