/**
 * #1092 — a goal a thinking actor adopts is carried out by the rules of the motivations it came
 * from, and ends when those leave it nothing to do. Kinds are examples; every kind is handled alike.
 */
"use strict";

const assert = require("node:assert/strict");

let modules;
beforeAll(async () => {
  const [actor, phases] = await Promise.all([
    import("../../../packages/runtime/src/personas/actor/persona.js"),
    import("../../../packages/runtime/src/personas/_shared/tick-state-machine.mts"),
  ]);
  modules = { ...actor, ...phases };
});

const TILES = ["#########", "#.......#", "#.......#", "E.......#", "#.......#", "#.......#", "#########"];
const vital = (current, max = current, regen = 1) => ({ current, max, regen });
const ALL = { canMove: true, canCast: true, canEquip: true, canTake: true, canExit: true, blocksMovement: true };

function delver({ kinds, position = { x: 4, y: 3 }, push = "fire", expression = "push", vitals = {}, capabilities = {}, alignment = "external" }) {
  return { id: "a1", alignment, position, motivations: kinds, lifecycle: "alive", defeatVital: "health",
    vitals: { health: vital(20), mana: vital(50), stamina: vital(20), durability: vital(5), ...vitals },
    capabilities: { ...ALL, ...capabilities }, activeAffinityKey: `${push}:${expression}`, equippedAffinityKeys: [`${push}:${expression}`],
    affinities: [{ kind: push, expression, stacks: 3, intensity: 1 }], holdings: [] };
}
const warden = (id, position, extra = {}) => ({ id, alignment: "dungeon", position, lifecycle: "alive", defeatVital: "health",
  vitals: { health: vital(20) }, capabilities: ALL, affinities: [{ kind: "fire", expression: "emit", stacks: 1, intensity: 1 }], ...extra });

/** One turn of `self` among `others`; returns its proposed action. */
function turn(persona, self, others, tick, { fields = [], dealt = [], strategies } = {}) {
  const payload = {
    actorId: self.id, baseTiles: TILES, dealtCasts: dealt,
    observation: { tick, actors: [self, ...others], exit: { x: 0, y: 3 }, affinityFields: fields },
    simConfig: { schema: "agon/SimConfigArtifact", schemaVersion: 1, meta: { id: "c", runId: "c", createdAt: "x" }, seed: 0,
      actionCosts: { castManaBase: { "fire:push": 5, "water:push": 5, "light:pull": 5 }, movementStamina: { a1: 1 } },
      layout: { kind: "grid", data: { width: 9, height: 7, tiles: TILES, spawn: { x: 1, y: 1 }, exit: { x: 0, y: 3 }, rooms: [], hazards: [] } } },
    initialState: { actors: [self, warden("w1", { x: 7, y: 1 }), warden("w2", { x: 7, y: 5 })], ...(strategies ? { strategies } : {}) },
  };
  const { TickPhases } = modules;
  persona.advance({ phase: TickPhases.OBSERVE, event: "observe", payload, tick });
  persona.advance({ phase: TickPhases.DECIDE, event: "decide", payload, tick });
  const { actions } = persona.advance({ phase: TickPhases.DECIDE, event: "propose", payload, tick });
  persona.advance({ phase: TickPhases.DECIDE, event: "cooldown", payload, tick });
  return actions[0];
}
const persona = () => modules.createActorPersona({ clock: () => "fixed", seed: 5 });
const goalOf = (actor) => actor.view().context.cognition?.a1;
const took = (kind, targetId, value, expression = "push") => ({ kind, expression, targetId, took: value, harmed: false });

for (const thinking of ["goal_oriented", "strategy_focused"]) {
  test(`${thinking}: an adopted walk does not step into a lethal field (#622)`, () => {
    // Every cell on the way out is lethal for an actor at 6 of 20 health.
    const fields = [2, 3, 4].map((y) => ({ position: { x: 3, y }, kind: "decay", expression: "emit", sourceId: "trap", stacks: 4, intensity: 5, falloff: 1 }));
    const actor = persona();
    const action = turn(actor, delver({ kinds: ["exploring", thinking], vitals: { health: vital(6, 20) } }), [], 0, { fields });
    assert.deepEqual(goalOf(actor).adopted, { kind: "reach", place: "exit" });
    assert.notEqual(action.params?.target?.x, 3, `stays out of the lethal column: ${JSON.stringify(action)}`);
  });

  test(`${thinking}: a target its cast took nothing from is let go, not waited beside (#830)`, () => {
    const actor = persona();
    const self = delver({ kinds: ["attacking", "exploring", thinking] });
    const target = warden("w1", { x: 5, y: 3 });
    assert.equal(turn(actor, self, [target], 0).kind, "cast_affinity");
    const after = [1, 2, 3].map((tick) => turn(actor, self, [target], tick, { dealt: tick === 1 ? [took("fire", "w1", false)] : [] }));
    assert.ok(after.some((action) => action.kind === "move"), `it goes on: ${JSON.stringify(after)}`);
    assert.notEqual(goalOf(actor).adopted.kind, "defeat");
  });

  test(`${thinking}: beside its target it sets its slot to that range when mana is short (#830)`, () => {
    const self = delver({ kinds: ["attacking", thinking], vitals: { mana: vital(6, 50) } });
    const action = turn(persona(), self, [warden("w1", { x: 5, y: 3 })], 0);
    assert.equal(action.kind, "equip_affinity");
    assert.equal(action.params.stacks, 1);
  });

  test(`${thinking}: an actor that cannot leave by the exit does not adopt it`, () => {
    const actor = persona();
    turn(actor, delver({ kinds: ["exploring", thinking], capabilities: { canExit: false } }), [], 0);
    assert.equal(goalOf(actor), undefined);
  });

  test(`${thinking}: the adopted walk keeps its posture's step, away from the hostile (#311)`, () => {
    // Three steps keep to a shortest route; the one furthest from the hostile depends on its side.
    for (const [hostileY, stepY] of [[1, 4], [5, 2]]) {
      const self = delver({ kinds: ["stealthy", "exploring", thinking], position: { x: 5, y: 3 } });
      const action = turn(persona(), self, [warden("w1", { x: 4, y: hostileY })], 0);
      assert.deepEqual(action.params.target, { x: 4, y: stepY });
    }
  });
}

test("a thinking friendly walker goes back for the ally it lost, as an unthinking one does (#1099)", () => {
  const ally = { ...warden("w1", { x: 7, y: 3 }), alignment: "external" };
  const walk = (kinds) => {
    const actor = persona();
    turn(actor, delver({ kinds, position: { x: 5, y: 3 } }), [ally], 0);
    return [1, 2, 3].map((tick) => turn(actor, delver({ kinds, position: { x: 3, y: 3 } }), [], tick).params?.target?.x ?? "wait");
  };
  const alone = walk(["friendly"]);
  assert.ok(alone.includes(4), `it goes back: ${alone}`);
  for (const thinking of ["goal_oriented", "strategy_focused"]) assert.deepEqual(walk(["friendly", "exploring", thinking]), alone, thinking);
});

test("goal_oriented: a held way stalls the walk, and the actor turns on whoever holds it", () => {
  const actor = persona();
  const self = delver({ kinds: ["attacking", "exploring", "goal_oriented"], position: { x: 1, y: 3 } });
  turn(actor, { ...self, position: { x: 2, y: 3 } }, [], 0);
  assert.equal(goalOf(actor).adopted.kind, "reach");
  // The warden stands on the exit itself: there is no step to take.
  const holder = warden("w1", { x: 0, y: 3 });
  // It casts from where it stands (#1121); after eight such turns with no step to take the walk stalls.
  for (let tick = 1; tick <= 8; tick += 1) assert.equal(turn(actor, self, [holder], tick).kind, "cast_affinity");
  turn(actor, self, [holder], 9);
  assert.equal(goalOf(actor).status, "stalled");
  turn(actor, self, [holder], 10);
  assert.deepEqual(goalOf(actor).adopted, { kind: "defeat", target: "w1" });
});

test("goal_oriented: a target it lost track of is dropped for the hostile it sees; a nearer one alone is not enough", () => {
  const actor = persona();
  const self = delver({ kinds: ["attacking", "goal_oriented"] });
  turn(actor, self, [warden("w1", { x: 7, y: 3 })], 0);
  turn(actor, self, [warden("w1", { x: 7, y: 3 }), warden("w2", { x: 5, y: 3 })], 1);
  assert.equal(goalOf(actor).adopted.target, "w1", "it keeps its goal while it sees the target");
  turn(actor, self, [warden("w2", { x: 5, y: 3 })], 2);
  assert.equal(goalOf(actor).adopted.target, "w2");
});

test("#1093: an ordered defeat keeps casting a push that takes stamina, and stalls only when it takes nothing", () => {
  const actor = persona();
  const self = delver({ kinds: ["stationary", "goal_oriented"], push: "water" });
  const strategies = { a1: { goals: [{ kind: "defeat", target: "w1" }] } };
  const target = warden("w1", { x: 5, y: 3 });
  turn(actor, self, [target], 0, { strategies });
  assert.equal(turn(actor, self, [target], 1, { strategies, dealt: [took("water", "w1", true)] }).kind, "cast_affinity");
  turn(actor, self, [target], 2, { strategies, dealt: [took("water", "w1", false)] });
  const { status, reason } = actor.view().context.strategies.a1;
  assert.deepEqual({ status, reason }, { status: "stalled", reason: "no_effect" });
});

test("#1093: reach:exit stalls for an actor that cannot leave", () => {
  const actor = persona();
  turn(actor, delver({ kinds: ["goal_oriented"], capabilities: { canExit: false } }), [], 0,
    { strategies: { a1: { goals: [{ kind: "reach", place: "exit" }] } } });
  assert.equal(actor.view().context.strategies.a1.reason, "cannot_exit");
});

test("#1094: once its order is done a thinking actor adopts a goal, and an escort returns to its ally", () => {
  const strategies = { a1: { goals: [{ kind: "reach", place: { x: 4, y: 3 } }] } };
  const thinker = persona();
  turn(thinker, delver({ kinds: ["exploring", "goal_oriented"] }), [], 0, { strategies });
  assert.equal(thinker.view().context.strategies.a1.status, "done");
  assert.deepEqual(goalOf(thinker).adopted, { kind: "reach", place: "exit" });
  const ally = { ...warden("boss", { x: 7, y: 3 }), alignment: "external", motivations: ["user_controlled"] };
  for (const kinds of [["friendly", "escorting", "goal_oriented"], ["friendly", "escorting"]]) {
    const escort = persona();
    const self = delver({ kinds });
    const { TickPhases } = modules;
    const payload = { actorId: "a1", baseTiles: TILES, observation: { tick: 0, actors: [self, ally], exit: { x: 0, y: 3 } },
      initialState: { actors: [self, ally], strategies } };
    escort.advance({ phase: TickPhases.OBSERVE, event: "observe", payload, tick: 0 });
    escort.advance({ phase: TickPhases.DECIDE, event: "decide", payload, tick: 0 });
    const { actions } = escort.advance({ phase: TickPhases.DECIDE, event: "propose", payload, tick: 0 });
    assert.equal(actions[0].params.target?.x, 5, `${kinds}: back toward its ally: ${JSON.stringify(actions[0])}`);
  }
});

test("#1095: a tactic's named slot its mana cannot pay for is passed over", () => {
  const strategies = { a1: { goals: [], tactics: [
    { when: { hostileWithin: 3 }, do: { kind: "cast_affinity", params: { targetId: "nearest_hostile", affinityKey: "fire:push" } } },
    { when: { hostileWithin: 3 }, do: { kind: "retreat" } }] } };
  const act = (mana) => turn(persona(), delver({ kinds: ["strategy_focused"], vitals: { mana: vital(mana, 50) } }),
    [warden("w1", { x: 6, y: 3 })], 0, { strategies }).kind;
  assert.equal(act(50), "cast_affinity");
  assert.equal(act(3), "move", "it takes the next tactic instead of a cast core refuses");
});

test("#1092: a goal whose every step is lethal stalls, so the actor fights the hostile beside it", () => {
  const fields = [2, 3, 4].map((y) => ({ position: { x: 3, y }, kind: "decay", expression: "emit", sourceId: "trap", stacks: 4, intensity: 5, falloff: 1 }));
  const actor = persona();
  const self = delver({ kinds: ["attacking", "exploring", "goal_oriented"], vitals: { health: vital(6, 20) } });
  turn(actor, self, [], 0, { fields });
  assert.deepEqual([goalOf(actor).status, goalOf(actor).reason], ["stalled", "no_step"]);
  assert.equal(turn(actor, self, [warden("w1", { x: 5, y: 3 })], 1, { fields }).kind, "cast_affinity");
});

const ordered = (self, others, options = {}, goals = [{ kind: "defeat", target: "w1" }]) => {
  const actor = persona();
  const strategies = { a1: { goals, ...(options.tactics ? { tactics: options.tactics } : {}) } };
  const first = turn(actor, self, others, 0, { strategies });
  const second = turn(actor, self, others, 1, { strategies, dealt: options.dealt });
  return { first, second, entry: actor.view().context.strategies.a1, actor };
};

test("#1093: an ordered defeat that can never be met is stalled: no casting, too dear a cast, a pull that takes nothing", () => {
  const beside = [warden("w1", { x: 5, y: 3 })];
  const kinds = ["stationary", "goal_oriented"];
  assert.equal(ordered(delver({ kinds, capabilities: { canCast: false } }), beside).entry.reason, "no_effect");
  assert.equal(ordered(delver({ kinds, vitals: { mana: vital(2, 2) } }), beside).entry.reason, "no_effect");
  // Short of mana: at full mana the first pull only makes room for the next, and says nothing (#1100).
  const pull = ordered(delver({ kinds, push: "light", expression: "pull", vitals: { mana: vital(40, 50) } }), beside, { dealt: [took("light", "w1", false, "pull")] });
  assert.equal(pull.first.kind, "cast_affinity");
  assert.equal(pull.entry.reason, "no_effect");
});

test("#1093: a guard with nothing left to hurt the threat with stays by whom it guards", () => {
  const ally = { ...warden("w2", { x: 4, y: 4 }), alignment: "external" };
  const { second, entry } = ordered(delver({ kinds: ["goal_oriented"] }), [warden("w1", { x: 5, y: 3 }), ally],
    { dealt: [took("fire", "w1", false)] }, [{ kind: "guard", target: "w2", radius: 2 }]);
  assert.equal(second.kind, "wait");
  assert.equal(entry.status, "active");
});

test("#1094: tactics an actor's thinking does not reach do not keep a finished order standing; those it follows do", () => {
  const tactics = [{ when: { hostileWithin: 1 }, do: { kind: "retreat" } }];
  const done = [{ kind: "reach", place: { x: 4, y: 3 } }];
  const adopted = (thinking) => goalOf(ordered(delver({ kinds: ["exploring", thinking] }), [], { tactics }, done).actor)?.adopted;
  assert.deepEqual(adopted("goal_oriented"), { kind: "reach", place: "exit" });
  assert.equal(adopted("strategy_focused"), undefined);
});

test("#1095: a named slot at a named actor is checked for price and reach too", () => {
  const tactics = [{ when: { tickAtLeast: 0 }, do: { kind: "cast_affinity", params: { targetId: "w1", affinityKey: "fire:push" } } },
    { when: { tickAtLeast: 0 }, do: { kind: "wait" } }];
  const act = (mana, x) => turn(persona(), delver({ kinds: ["strategy_focused"], vitals: { mana: vital(mana, 50) } }),
    [warden("w1", { x, y: 3 })], 0, { strategies: { a1: { goals: [], tactics } } }).kind;
  assert.equal(act(50, 6), "cast_affinity");
  assert.equal(act(3, 6), "wait", "too dear");
  assert.equal(act(50, 8), "wait", "out of reach");
});

// ## TODO: Test Permutations
// - the same separations for every other kind of push and pull.
// - an escort returns to its ally while its order is stalled or searching.
// - friendly keeps its reach of an ally on an adopted walk.
