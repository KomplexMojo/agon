"use strict";

/**
 * #1100 (Darren, 2026-12-24): a restoring kind's pull (growth, fortify, light) tops its caster up and
 * takes nothing while that pool is full (#537), so the Actor does not cast it then, unless the cast's own price
 * makes room in that pool, which only light's can: it fills mana. It does not chase
 * a hostile it has nothing to throw at either. The harmful kinds of the same pairs are untouched.
 */
const assert = require("node:assert/strict");

const RESTORING = { growth: "health", fortify: "durability", light: "mana" };
const HARMFUL = ["fire", "water", "earth", "wind", "decay", "corrode", "dark"];
const ROOM = ["#########", "#.......#", "#.......#", "#.......#", "#########"];
// Mana comes back as fast as a pull at range 2 costs, so light at full mana makes no room for itself either.
const pool = (current, max = current, regen = 0) => ({ current, max, regen });
const slot = (kind, expression = "pull") => ({ kind, expression, stacks: 2, intensity: 1 });

function actor(id, alignment, x, { slots = [], motivations = ["attacking"], short = [], canExit = false } = {}) {
  const vitals = { health: pool(30), mana: pool(40, 40, 6), stamina: pool(10), durability: pool(10) };
  for (const vital of short) vitals[vital] = pool(vitals[vital].max - 1, vitals[vital].max, vitals[vital].regen);
  return { id, alignment, lifecycle: "alive", position: { x, y: 2 }, motivations, defeatVital: "health", holdings: [],
    capabilities: { canMove: true, canCast: true, canEquip: true, canTake: true, canExit, blocksMovement: true, blocksSight: false },
    affinities: slots, activeAffinityKey: slots[0] ? `${slots[0].kind}:${slots[0].expression}` : null,
    equippedAffinityKeys: slots.map((held) => `${held.kind}:${held.expression}`), affinitySlots: Math.max(1, slots.length), vitals };
}
const foe = (x) => actor("foe", "dungeon", x, { motivations: ["stationary"] });

async function load() {
  const [{ createActorPersona }, { TickPhases }] = await Promise.all([
    import("../../../packages/runtime/src/personas/actor/persona.js"),
    import("../../../packages/runtime/src/personas/_shared/tick-state-machine.mts"),
  ]);
  const persona = createActorPersona({ clock: () => "fixed" });
  return (self, others, { tick = 1, dealtCasts } = {}) => {
    const actors = [self, ...others];
    const kinds = ROOM.map((row, y) => [...row].map((glyph, x) =>
      (glyph === "#" || others.some((other) => other.position.x === x && other.position.y === y) ? 1 : 0)));
    const payload = { actorId: self.id, baseTiles: ROOM, initialState: { actors },
      observation: { tick, actors, tiles: { kinds, baseTiles: ROOM }, exit: { x: 1, y: 2 } }, ...(dealtCasts ? { dealtCasts } : {}),
      simConfig: { actionCosts: { castManaBase: Object.fromEntries(self.affinities.map((held) => [`${held.kind}:${held.expression}`, 2])) } } };
    if (persona.view().state === "proposing") persona.advance({ phase: TickPhases.DECIDE, event: "cooldown", payload, tick });
    persona.advance({ phase: TickPhases.OBSERVE, event: "observe", payload, tick });
    persona.advance({ phase: TickPhases.DECIDE, event: "decide", payload, tick });
    return persona.advance({ phase: TickPhases.DECIDE, event: "propose", payload, tick }).actions.map(({ kind, params }) => ({ kind, params }));
  };
}
const kindsOf = (actions) => actions.map((action) => action.kind);

for (const [kind, vital] of Object.entries(RESTORING)) {
  for (const motivation of ["attacking", "defending"]) {
    test(`${motivation}: a ${kind} pull is cast while ${vital} is short, and not while it is full`, async () => {
      const short = (await load())(actor("self", "external", 3, { slots: [slot(kind)], motivations: [motivation], short: [vital] }), [foe(4)]);
      assert.equal(short[0].kind, "cast_affinity");
      const full = (await load())(actor("self", "external", 3, { slots: [slot(kind)], motivations: [motivation] }), [foe(4)]);
      assert.ok(!kindsOf(full).includes("cast_affinity"), JSON.stringify(full));
    });
  }

  test(`${kind}: another pool being short does not make the pull worth casting`, async () => {
    const others = ["health", "durability", "mana"].filter((name) => name !== vital);
    const actions = (await load())(actor("self", "external", 3, { slots: [slot(kind)], short: others }), [foe(4)]);
    assert.ok(!kindsOf(actions).includes("cast_affinity"));
  });

  test(`${kind}: with a harmful push beside the full pull, the push is cast`, async () => {
    const [action] = (await load())(actor("self", "external", 3, { slots: [slot(kind), slot("fire", "push")] }), [foe(4)]);
    assert.deepEqual(action, { kind: "cast_affinity", params: { targetId: "foe", affinityKey: "fire:push" } });
  });

  test(`${kind}: a full attacker neither walks up to a hostile nor back to where it saw one`, async () => {
    const turn = await load();
    const self = actor("self", "external", 2, { slots: [slot(kind)] });
    assert.ok(!kindsOf(turn(self, [foe(6)])).includes("move"), "in sight");
    assert.ok(!kindsOf(turn(self, [], { tick: 2 })).includes("move"), "remembered");
  });

  test(`${kind}: a full attacker with a lit emit still keeps that on its target (#1103)`, async () => {
    const at = (slots) => load().then((turn) => turn(actor("self", "external", 3, { slots, canExit: true }), [foe(4)]));
    assert.deepEqual(kindsOf(await at([slot(kind)])), ["move"], "without the emit it leaves for the exit");
    assert.deepEqual(kindsOf(await at([slot(kind), slot("fire", "emit")])), ["wait"]);
  });

  test(`${kind}: a pull that took nothing though ${vital} was short is passed over like any other cast`, async () => {
    const dealtCasts = [{ tick: 1, targetId: "foe", kind, expression: "pull", harmed: false, took: false }];
    const actions = (await load())(actor("self", "external", 3, { slots: [slot(kind)], short: [vital] }), [foe(4)], { tick: 2, dealtCasts });
    assert.ok(!kindsOf(actions).includes("cast_affinity"));
  });
}

/** A light puller at full mana that gets `regen` back a turn; its pull at range 2 costs 6. */
const lightPuller = (regen, extra = {}) => {
  const self = actor("self", "external", 3, { slots: [{ ...slot("light"), ...extra }] });
  return { ...self, vitals: { ...self.vitals, mana: { current: 40, max: 40, regen } } };
};

test("light at full mana is cast when its price is more than a turn gives back, and not otherwise", async () => {
  assert.equal((await load())(lightPuller(5), [foe(4)])[0].kind, "cast_affinity");
  assert.ok(!kindsOf((await load())(lightPuller(6), [foe(4)])).includes("cast_affinity"));
});

test("a light pull paid from its own charge makes no room, so it is not cast at full mana", async () => {
  const charged = lightPuller(0, { mana: 20, manaMax: 20, manaRegen: 0 });
  assert.ok(!kindsOf((await load())(charged, [foe(4)])).includes("cast_affinity"));
});

test("the empty cast that makes room is not learned as spent; an empty one after it is", async () => {
  const turn = await load();
  const nothing = (tick) => [{ tick, targetId: "foe", kind: "light", expression: "pull", harmed: false, took: false }];
  assert.equal(turn(lightPuller(0), [foe(4)])[0].kind, "cast_affinity");
  const short = lightPuller(0);
  short.vitals.mana.current = 34;
  assert.equal(turn(short, [foe(4)], { tick: 2, dealtCasts: nothing(1) })[0].kind, "cast_affinity");
  assert.ok(!kindsOf(turn(short, [foe(4)], { tick: 3, dealtCasts: nothing(2) })).includes("cast_affinity"));
});

for (const kind of HARMFUL) {
  test(`a ${kind} pull is cast by a full attacker, as before`, async () => {
    const [action] = (await load())(actor("self", "external", 3, { slots: [slot(kind)] }), [foe(4)]);
    assert.equal(action.kind, "cast_affinity");
  });
}

// ## TODO: Test Permutations
// - a restoring pull paid from its own charge (#971)
// - a thinking attacker (goal_oriented) with only a full restoring pull
