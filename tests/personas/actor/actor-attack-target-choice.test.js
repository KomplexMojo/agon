/**
 * #830: whom an attacking actor goes for, and what it does when it cannot cast. Room furniture is
 * not a hostile (a barrier or an empty-handed resource); it is struck only when it closes the way.
 * An attacker does not step into the cell a hostile holds, sets its range to its target when its
 * mana cannot pay for the reach it runs at, and passes over a cast it saw take nothing. Every rule
 * holds for each kind of the five opposed pairs.
 */
const assert = require("node:assert/strict");

const HARMFUL = ["fire", "water", "earth", "wind", "decay", "corrode", "dark"];
const KINDS = [...HARMFUL, "growth", "fortify", "light"];
// A restoring push heals what it hits, so those kinds attack with a pull.
const attackOf = (kind) => (HARMFUL.includes(kind) ? "push" : "pull");
const ROOM = ["#######", "#.....#", "#.....#", "#.....#", "#######"];

const pool = (current, max = current, regen = 0) => ({ current, max, regen });
function mover(id, alignment, position, { slots = [], motivations = ["attacking"], mana = pool(40), canExit = false } = {}) {
  return { id, alignment, lifecycle: "alive", position, motivations, defeatVital: "health", holdings: [],
    capabilities: { canMove: true, canCast: true, canEquip: true, canTake: true, canExit, blocksMovement: true, blocksSight: false },
    affinities: slots, activeAffinityKey: slots[0] ? `${slots[0].kind}:${slots[0].expression}` : null,
    vitals: { health: pool(30), mana, stamina: pool(10), durability: pool(10) } };
}
const attacker = (kind, position, { stacks = 2, intensity = 1, ...rest } = {}) =>
  mover("atk", "external", position, { slots: [{ kind, expression: attackOf(kind), stacks, intensity }], ...rest });
const warden = (position, id = "foe") => mover(id, "dungeon", position, { motivations: ["stationary"] });
const structure = (id, position, blocksMovement) => ({ id, alignment: "dungeon", lifecycle: "alive", position, motivations: [],
  defeatVital: "durability", holdings: [], affinities: [], activeAffinityKey: null,
  capabilities: { canMove: false, canCast: true, canEquip: false, canTake: false, canExit: false, blocksMovement, blocksSight: blocksMovement },
  vitals: { durability: pool(10) } });
const barrier = (position, id = "barrier") => structure(id, position, true);

async function load() {
  const [{ createActorPersona }, { TickPhases }] = await Promise.all([
    import("../../../packages/runtime/src/personas/actor/persona.js"),
    import("../../../packages/runtime/src/personas/_shared/tick-state-machine.mts"),
  ]);
  const persona = createActorPersona({ clock: () => "fixed" });
  /** One full turn of `self`; returns the actions it proposes. */
  return (self, others, { tick = 1, tiles = ROOM, dealtCasts, open = [], base = 2 } = {}) => {
    const kinds = tiles.map((row, y) => [...row].map((glyph, x) =>
      (glyph === "#" || others.some((other) => other.capabilities.blocksMovement && !open.includes(other.id) && other.position.x === x && other.position.y === y) ? 1 : 0)));
    const actors = [self, ...others];
    const payload = { actorId: self.id, observation: { tick, actors, tiles: { kinds, baseTiles: tiles } }, baseTiles: tiles,
      initialState: { actors }, ...(dealtCasts ? { dealtCasts } : {}),
      simConfig: { actionCosts: { castManaBase: Object.fromEntries(self.affinities.map((slot) => [`${slot.kind}:${slot.expression}`, base])) } } };
    if (persona.view().state === "proposing") persona.advance({ phase: TickPhases.DECIDE, event: "cooldown", payload, tick });
    persona.advance({ phase: TickPhases.OBSERVE, event: "observe", payload, tick });
    persona.advance({ phase: TickPhases.DECIDE, event: "decide", payload, tick });
    return persona.advance({ phase: TickPhases.DECIDE, event: "propose", payload, tick }).actions.map(({ kind, params }) => ({ kind, params }));
  };
}

for (const kind of KINDS) {
  const key = `${kind}:${attackOf(kind)}`;

  test(`a ${kind} attacker casts at the hostile two tiles off, not at the furniture beside it`, async () => {
    const turn = await load();
    for (const furniture of [barrier({ x: 1, y: 2 }), structure("chest", { x: 1, y: 2 }, false)]) {
      const [action] = turn(attacker(kind, { x: 2, y: 2 }), [furniture, warden({ x: 4, y: 2 })]);
      assert.deepEqual(action, { kind: "cast_affinity", params: { targetId: "foe" } }, furniture.id);
    }
  });

  test(`a ${kind} attacker with only open-floor furniture in sight casts at nothing`, async () => {
    const turn = await load();
    const actions = turn(attacker(kind, { x: 2, y: 2 }), [barrier({ x: 1, y: 2 })]);
    assert.ok(actions.every((action) => action.kind !== "cast_affinity"), JSON.stringify(actions));
  });

  test(`a ${kind} attacker short of mana sets its range to the target instead of waiting`, async () => {
    const turn = await load();
    // Range 5, base 2: 30 mana a cast. At range 1 the same hit costs 2.
    const poor = attacker(kind, { x: 2, y: 2 }, { stacks: 5, mana: pool(10, 40, 1) });
    assert.deepEqual(turn(poor, [warden({ x: 3, y: 2 })]),
      [{ kind: "equip_affinity", params: { affinityKey: key, stacks: 1, intensity: 1 } }]);
    // Run at 1, one that holds its ground reaches a target two tiles off by setting it back up.
    const near = { ...poor, equippedAffinityStacks: { [key]: 1 }, capabilities: { ...poor.capabilities, canMove: false } };
    assert.deepEqual(turn(near, [warden({ x: 4, y: 2 })]),
      [{ kind: "equip_affinity", params: { affinityKey: key, stacks: 2, intensity: 1 } }]);
  });
}

test("a turn's wait that pays for the cast is taken: setting the range costs a turn too", async () => {
  const turn = await load();
  const almost = attacker("fire", { x: 2, y: 2 }, { stacks: 2, mana: pool(5, 40, 1) }); // the cast costs 6
  assert.deepEqual(turn(almost, [warden({ x: 3, y: 2 })]).map((action) => action.kind), ["wait"]);
});

test("an attacker shut in by barriers strikes the one in its way, and walks up to it first", async () => {
  const turn = await load();
  const walled = ["#######", "#..#..#", "#.....#", "#..#..#", "#######"];
  const plug = barrier({ x: 3, y: 2 }, "plug");
  const others = [plug, barrier({ x: 1, y: 1 }, "decoy"), warden({ x: 5, y: 2 })];
  assert.deepEqual(turn(attacker("fire", { x: 2, y: 2 }, { stacks: 1 }), others, { tiles: walled }),
    [{ kind: "cast_affinity", params: { targetId: "plug" } }]);
  assert.deepEqual(turn(attacker("fire", { x: 1, y: 2 }, { stacks: 1 }), others, { tiles: walled }),
    [{ kind: "move", params: { target: { x: 2, y: 2 } } }]);
});

test("a chest or its own raised barrier on the route is not in the way", async () => {
  const turn = await load();
  const corridor = ["########", "#......#", "########"];
  const chest = structure("chest", { x: 2, y: 1 }, false);
  const plug = barrier({ x: 3, y: 1 }, "plug");
  const self = attacker("fire", { x: 1, y: 1 }, { stacks: 1 });
  assert.deepEqual(turn(self, [chest, plug, warden({ x: 5, y: 1 })], { tiles: corridor }),
    [{ kind: "move", params: { target: { x: 2, y: 1 } } }]);
  // Core shows a raiser its own barrier's cell as open.
  const own = { ...barrier({ x: 2, y: 1 }, "own"), raisedBy: "atk", alignment: "external" };
  assert.deepEqual(turn(self, [own, warden({ x: 5, y: 1 })], { tiles: corridor, open: ["own"] }),
    [{ kind: "move", params: { target: { x: 2, y: 1 } } }]);
});

test("a barrier its cast took nothing from is not struck again with that slot", async () => {
  const turn = await load();
  const corridor = ["#######", "#.....#", "#######"];
  const others = [barrier({ x: 2, y: 1 }, "wall"), warden({ x: 4, y: 1 })];
  const self = attacker("fire", { x: 1, y: 1 }, { stacks: 1 });
  self.affinities.push({ kind: "water", expression: "push", stacks: 1, intensity: 1 });
  self.equippedAffinityKeys = ["fire:push", "water:push"];
  const [first] = turn(self, others, { tiles: corridor });
  assert.deepEqual(first, { kind: "cast_affinity", params: { targetId: "wall" } });
  const dealtCasts = [{ tick: 1, targetId: "wall", kind: "fire", expression: "push", harmed: false, took: false }];
  assert.deepEqual(turn(self, others, { tiles: corridor, tick: 2, dealtCasts }),
    [{ kind: "cast_affinity", params: { targetId: "wall", affinityKey: "water:push" } }]);
});

test("furniture beside it does not draw an attacker away from the hostile it is closing on", async () => {
  const turn = await load();
  const hall = ["##########", "#........E", "##########"];
  const self = attacker("fire", { x: 5, y: 1 }, { stacks: 1, motivations: ["exploring", "attacking"], canExit: true });
  const [action] = turn(self, [structure("chest", { x: 6, y: 1 }, false), warden({ x: 2, y: 1 })], { tiles: hall });
  assert.deepEqual(action, { kind: "move", params: { target: { x: 4, y: 1 } } });
});

test("a target stepping in and out of a short range does not have it setting ranges for ever", async () => {
  const turn = await load();
  const self = attacker("fire", { x: 2, y: 2 }, { motivations: ["defending"], mana: pool(3, 40, 0) });
  self.equippedAffinityStacks = { "fire:push": 1 };
  self.capabilities.canMove = false;
  assert.deepEqual(turn(self, [warden({ x: 4, y: 2 })]).map((action) => action.kind), ["wait"]);
  assert.deepEqual(turn(self, [warden({ x: 3, y: 2 })], { tick: 2 }).map((action) => action.kind), ["cast_affinity"]);
});

test("a hostile standing on the way out is waited on, never stepped into", async () => {
  const turn = await load();
  const corridor = ["#######", "#.....E", "#######"];
  for (const motivations of [["attacking"], ["exploring"]]) {
    const self = attacker("fire", { x: 5, y: 1 }, { motivations, canExit: true, mana: pool(0, 1) });
    const step = [{ kind: "move", params: { target: { x: 6, y: 1 } } }];
    assert.deepEqual(turn(self, [], { tiles: corridor }), step, "the way out is free");
    assert.deepEqual(turn(self, [warden({ x: 6, y: 1 })], { tiles: corridor, tick: 3 }).map((action) => action.kind), ["wait"]);
    // Ticks two apart, so last turn's refused step (#457) plays no part.
    // An ally there may have moved on by the time the step resolves, so it is still proposed.
    const ally = { ...warden({ x: 6, y: 1 }, "friend"), alignment: "external" };
    assert.deepEqual(turn(self, [ally], { tiles: corridor, tick: 5 }), step);
  }
});

for (const kind of HARMFUL) {
  test(`a ${kind} attacker stops casting at a target its cast took nothing from, then tries again`, async () => {
    const turn = await load();
    const key = `${kind}:push`;
    const self = attacker(kind, { x: 2, y: 2 });
    const foe = warden({ x: 3, y: 2 });
    const spent = (tick, took = false) => [{ tick, targetId: "foe", kind, expression: "push", harmed: false, took }];
    const casts = (actions) => actions.filter((action) => action.kind === "cast_affinity").map((action) => action.params.targetId);
    assert.deepEqual(casts(turn(self, [foe], { tick: 1 })), ["foe"]);
    assert.deepEqual(casts(turn(self, [foe], { tick: 2, dealtCasts: spent(1) })), [], `${key} is passed over`);
    // Another threat in reach is still attacked meanwhile.
    assert.deepEqual(casts(turn(self, [foe, warden({ x: 4, y: 2 }, "other")], { tick: 3 })), ["other"]);
    assert.deepEqual(casts(turn(self, [foe], { tick: 9 })), []);
    assert.deepEqual(casts(turn(self, [foe], { tick: 10 })), ["foe"], "eight turns on it tries again");
  });

  test(`a ${kind} cast that only drained a vital counts as working`, async () => {
    const turn = await load();
    const dealtCasts = [{ tick: 1, targetId: "foe", kind, expression: "push", harmed: false, took: true }];
    const [action] = turn(attacker(kind, { x: 2, y: 2 }), [warden({ x: 3, y: 2 })], { tick: 2, dealtCasts });
    assert.equal(action.kind, "cast_affinity");
  });
}

test("nothing is learned from a restoring pull, which takes nothing while its caster is full", async () => {
  for (const kind of ["growth", "fortify", "light"]) {
    const turn = await load();
    const dealtCasts = [{ tick: 1, targetId: "foe", kind, expression: "pull", harmed: false, took: false }];
    const [action] = turn(attacker(kind, { x: 2, y: 2 }), [warden({ x: 3, y: 2 })], { tick: 2, dealtCasts });
    assert.equal(action.kind, "cast_affinity", kind);
  }
});

// ## TODO: Test Permutations
// - two slots, one spent on the target: the other is cast
// - a remembered hostile (#516) behind a plugged corridor: the plug is struck
// - a slot paid from its own charge (#971) sets its range by that charge
