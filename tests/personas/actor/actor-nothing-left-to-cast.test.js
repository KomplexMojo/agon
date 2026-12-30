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

test("against a wall it goes along it, towards an ally in sight", async () => {
  // No neighbouring cell is further from its attacker, but two steps up or down the wall are.
  const tiles = ["######", "S....#", "#....#", "#....#", "#....#", "#....E", "######"];
  const light = { kind: "light", expression: "emit", stacks: 5, intensity: 1 };
  for (const [allyY, stepY] of [[5, 4], [1, 2]]) {
    const self = fighter("warden", "self", { x: 4, y: 3 }, ["defending"], [push("fire"), light]);
    const ally = fighter("warden", "ally", { x: 3, y: allyY }, ["stationary"], [push("water")]);
    const turns = await play({ tiles, rooms: [], ticks: 4, actors: [self, striker("fire", { x: 3, y: 3 }), ally] });
    assert.deepEqual(turns.find((turn) => turn.did === "move")?.self, { x: 4, y: stepY }, JSON.stringify(turns));
  }
});

test("it leaves a corner", async () => {
  const turns = await play({ actors: [fighter("warden", "self", { x: 9, y: 1 }, ["defending"], [push("fire")]),
    { ...striker("fire", { x: 8, y: 2 }), motivations: ["stationary", "defending"] }], ticks: 9 });
  assert.ok(turns.some((turn) => away(turn.self, turn.foe) >= 2), JSON.stringify(turns));
});

test("with no way out of reach it goes nearer to an ally", async () => {
  // A dead end two cells wide: every cell of it is beside its attacker.
  const { actions } = await ask({ receivedHits: STRUCK, tiles: ["######", "#....#", "#....#", "######"], self: { position: { x: 4, y: 1 } },
    foe: { position: { x: 3, y: 2 } }, others: [["ally", { x: 1, y: 2 }, "dungeon"]] });
  assert.deepEqual(actions.map(({ kind, params }) => [kind, params.target]), [["move", { x: 3, y: 1 }]]);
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

/** One turn asked of the persona itself, after it has seen its fire take nothing from `foe`. */
async function ask({ self = {}, foe = {}, others = [], receivedHits = [], known = {}, payload = {}, tiles = HALL } = {}) {
  const [{ createActorPersona }, { TickPhases }] = await Promise.all([
    import("../../../packages/runtime/src/personas/actor/persona.js"),
    import("../../../packages/runtime/src/personas/_shared/tick-state-machine.mts"),
  ]);
  const one = (id, alignment, position, motivations, affinities) => ({ id, alignment, lifecycle: "alive", position, motivations, affinities,
    activeAffinityKey: `${affinities[0].kind}:${affinities[0].expression}`,
    capabilities: { canMove: true, canCast: true, canEquip: false, canExit: false, blocksMovement: true },
    vitals: { health: { current: 40, max: 40, regen: 0 }, mana: { current: 40, max: 40, regen: 0 } } });
  const actors = [{ ...one("self", "dungeon", { x: 5, y: 3 }, ["defending"], [push("fire")]), ...self },
    { ...one("foe", "external", { x: 4, y: 3 }, ["defending"], [push("earth")]), ...foe },
    ...others.map(([id, position, side = "external"]) => one(id, side, position, ["defending"], [push("earth")]))];
  const persona = createActorPersona({ clock: () => "fixed", from: { state: "idle",
    context: { lastEvent: null, updatedAt: "fixed", lastProposalCount: 0, spentCasts: { self: { foe: { "fire:push": 4 } } }, heldBack: { self: known } } } });
  const turn = { actorId: "self", observation: { tick: 5, actors, tiles: { baseTiles: tiles } }, baseTiles: tiles, initialState: { actors }, receivedHits, ...payload };
  persona.advance({ phase: TickPhases.OBSERVE, event: "observe", payload: turn, tick: 5 });
  persona.advance({ phase: TickPhases.DECIDE, event: "decide", payload: turn, tick: 5 });
  return persona.advance({ phase: TickPhases.DECIDE, event: "propose", payload: turn, tick: 5 });
}
const STRUCK = [{ tick: 4, event: "cast", kind: "earth", expression: "push", sourceId: "foe" }];
const UNSEEN = [{ tick: 4, event: "cast", kind: "earth", expression: "push" }];

test("struck from out of sight, it steps away once that hostile is beside it again", async () => {
  assert.equal((await ask()).actions[0].kind, "wait", "not struck yet");
  assert.equal((await ask({ receivedHits: STRUCK })).actions[0].kind, "move");
  const shoved = await ask({ receivedHits: UNSEEN });
  assert.equal(shoved.actions[0].kind, "move", "the one who struck it may be the one it now sees");
  assert.equal(shoved.context.heldBack.self.struck, 5);
  assert.equal((await ask({ known: { struck: 1 } })).actions[0].kind, "move");
  assert.equal((await ask({ known: { struck: -3 } })).actions[0].kind, "wait", "eight turns on it has forgotten");
});

test("hit again round a corner, it goes from where it last saw its attacker", async () => {
  const lastSeen = { id: "foe", x: 4, y: 3 };
  const gone = { lifecycle: "exited" }; // out of its sight: the observation the runtime scopes would leave it out
  const hit = await ask({ receivedHits: UNSEEN, known: { struck: 4, lastSeen }, foe: gone });
  assert.equal(hit.actions[0].kind, "move");
  assert.ok(away(hit.actions[0].params.target, lastSeen) >= 2, JSON.stringify(hit.actions));
  assert.equal(hit.context.heldBack.self.reason, undefined, "it sees no one to explain");
  assert.deepEqual(hit.context.heldBack.self.lastSeen, lastSeen);
  assert.equal((await ask({ known: { struck: 4, lastSeen }, foe: gone })).actions[0].kind, "wait", "not hit again: it holds");
  assert.equal((await ask({ receivedHits: UNSEEN, foe: gone })).actions[0].kind, "wait", "it never saw who it was");
});

test("on the exit it waits to leave, whoever hits it", async () => {
  const capabilities = { canMove: true, canCast: true, canEquip: false, canExit: true, blocksMovement: true };
  const lastSeen = { id: "foe", x: 8, y: 4 };
  const payload = { exitApproach: { x: 9, y: 5 } }; // a built level names the cell before its exit
  for (const motivations of [["attacking"], ["defending"], ["exploring", "defending"]]) {
    const at = (x) => ({ self: { position: { x, y: 5 }, motivations, capabilities }, foe: { position: { x: 8, y: 4 } } });
    const seen = await ask({ ...at(10), foe: { position: { x: 9, y: 4 } }, receivedHits: STRUCK, payload });
    assert.equal(seen.actions[0].kind, "wait", motivations.join("+"));
    const unseen = await ask({ ...at(10), foe: { lifecycle: "exited" }, receivedHits: UNSEEN, known: { struck: 4, lastSeen }, payload });
    assert.equal(unseen.actions[0].kind, "wait", motivations.join("+"));
  }
});

test("an attacker with someone else in sight it can hurt goes for them", async () => {
  const { actions } = await ask({ self: { motivations: ["attacking"] }, receivedHits: STRUCK, others: [["other", { x: 8, y: 3 }]] });
  assert.equal(actions[0].kind, "move");
  assert.equal(actions[0].params.target.x, 6);
  const defender = await ask({ receivedHits: STRUCK, others: [["other", { x: 7, y: 3 }]] });
  // A defender does not, and its way out leads away from both: up or down between them, not towards the other.
  assert.equal(defender.actions[0].kind, "move");
  assert.equal(defender.actions[0].params.target.x, 5);
});

test("a lit field of another kind still harms its attacker, so it stays", async () => {
  const { actions, context } = await ask({ receivedHits: STRUCK, self: { affinitySlots: 2, equippedAffinityKeys: ["fire:push", "decay:emit"],
    affinities: [push("fire"), { kind: "decay", expression: "emit", stacks: 2, intensity: 1 }] } });
  assert.equal(actions[0].kind, "wait");
  assert.equal(context.heldBack?.self?.reason, undefined);
});

test("a solver is offered the step alone, and it ranks with a move rather than below a wait", async () => {
  const { actions, effects, intentions } = await ask({ receivedHits: STRUCK,
    payload: { runtimeDecisioning: { enabled: true, mode: "solver", preferred: "solver", targetAdapter: "z3" } } });
  assert.deepEqual(actions, []);
  assert.deepEqual(effects[0].request.problem.data.candidateActions.map(({ action }) => action.kind), ["move"]);
  assert.deepEqual(intentions, []);
  const plain = await ask({ receivedHits: STRUCK });
  assert.ok(plain.intentions[0].intentClass > 100, JSON.stringify(plain.intentions));
});

test("a command clears what it held back from", async () => {
  const { context } = await ask({ receivedHits: STRUCK, known: { struck: 3, targetId: "foe", reason: "casts_take_nothing" }, payload: { command: { kind: "wait" } } });
  assert.equal(context.heldBack, undefined);
});

// ## TODO: Test Permutations
// - pulled in by a pull instead of pushed: it steps out again
// - an escort steps out only as far as its ally's distance allows
