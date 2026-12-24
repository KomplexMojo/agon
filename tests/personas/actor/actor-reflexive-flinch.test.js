/**
 * #1120 (Darren, 2026-12-24) — a reflexive actor flinches once per field source, then plays on for eight
 * turns, so a field on its way costs it a turn or two and does not keep it in the level.
 */
const assert = require("node:assert/strict");

let modules;
beforeAll(async () => {
  const [actor, phases] = await Promise.all([
    import("../../../packages/runtime/src/personas/actor/persona.js"),
    import("../../../packages/runtime/src/personas/_shared/tick-state-machine.mts"),
  ]);
  modules = { ...actor, ...phases };
});

const TILES = ["#########", "#.......#", "E.......#", "#.......#", "#########"];
const vital = (current, max = current) => ({ current, max, regen: 1 });
const field = (sourceId, x, kind = "fire") => [1, 2, 3].map((y) => ({ position: { x, y }, kind, expression: "emit", sourceId, stacks: 4, intensity: 2, falloff: 0.5 }));

function turn(persona, tick, { x = 4, fields = [], health = 40, canMove = true } = {}) {
  const { TickPhases } = modules;
  const self = { id: "a1", alignment: "external", position: { x, y: 2 }, motivations: ["exploring", "reflexive"], lifecycle: "alive",
    defeatVital: "health", vitals: { health: vital(health, 40), mana: vital(10), stamina: vital(20), durability: vital(5) },
    capabilities: { canMove, canCast: true, canEquip: true, canTake: true, canExit: true }, affinities: [], activeAffinityKey: null };
  const payload = { actorId: "a1", baseTiles: TILES, observation: { tick, actors: [self], exit: { x: 0, y: 2 }, affinityFields: fields.flat() },
    simConfig: { seed: 0, layout: { kind: "grid", data: { width: 9, height: 5, tiles: TILES, exit: { x: 0, y: 2 }, rooms: [], hazards: [] } } },
    initialState: { actors: [self] } };
  persona.advance({ phase: TickPhases.OBSERVE, event: "observe", payload, tick });
  persona.advance({ phase: TickPhases.DECIDE, event: "decide", payload, tick });
  const { actions } = persona.advance({ phase: TickPhases.DECIDE, event: "propose", payload, tick });
  persona.advance({ phase: TickPhases.DECIDE, event: "cooldown", payload, tick });
  return actions[0].params?.target?.x ?? actions[0].kind;
}
const persona = (from) => modules.createActorPersona({ clock: () => "fixed", seed: 5, ...(from ? { from } : {}) });

test("it steps out of a harmful field once, walks on through it for eight turns, then flinches again", () => {
  // The field lies on its way out, so the reflex takes it back to 6 and its way takes it on to 4.
  const fields = [2, 3, 4, 5].map((x) => field("trap", x));
  const actor = persona();
  assert.equal(turn(actor, 0, { x: 5, fields }), 6);
  assert.deepEqual(actor.view().context.flinches, { a1: { trap: 0 } });
  // Two cells in turn: a move proposed twice from one cell reads as refused, and may yield (#457).
  for (let tick = 1; tick <= 8; tick += 1) {
    const x = tick % 2 ? 4 : 5;
    assert.equal(turn(actor, tick, { x, fields }), x - 1, `turn ${tick}`);
  }
  assert.equal(actor.view().context.flinches.a1.trap, 0, "walking on does not renew it");
  turn(actor, 9, { x: 4, fields });
  assert.equal(actor.view().context.flinches.a1.trap, 9, "it flinches again");
});

test("another source makes it flinch, and only that one is added", () => {
  const actor = persona();
  turn(actor, 0, { x: 5, fields: [field("trap", 5)] });
  assert.equal(turn(actor, 1, { fields: [field("trap", 4), field("other", 3), field("other", 4)] }), 5);
  assert.deepEqual(actor.view().context.flinches.a1, { trap: 0, other: 1 });
});

test("where no step is better it holds once, then goes on", () => {
  const everywhere = [1, 2, 3, 4, 5, 6, 7].map((x) => field("trap", x));
  const actor = persona();
  assert.equal(turn(actor, 0, { fields: everywhere }), "wait");
  assert.equal(turn(actor, 1, { fields: everywhere }), 3);
});

test("a source that does not harm it is not remembered, and an unharmed actor keeps no memory", () => {
  const actor = persona();
  assert.equal(turn(actor, 0, { fields: [field("spring", 4, "growth")] }), 3);
  assert.equal(actor.view().context.flinches, undefined);
});

test("the memory survives a restore, and the restored actor plays the same", () => {
  const fields = [field("trap", 4)];
  const actor = persona();
  turn(actor, 0, { fields });
  const restored = persona(JSON.parse(JSON.stringify(actor.view())));
  assert.equal(turn(restored, 1, { fields }), turn(actor, 1, { fields }));
  assert.deepEqual(restored.view().context.flinches, actor.view().context.flinches);
});

// ## TODO: Test Permutations
// - every other harmful kind of field; a harmful draw.
// - a lethal field is left on every turn, flinched from or not (#622).
