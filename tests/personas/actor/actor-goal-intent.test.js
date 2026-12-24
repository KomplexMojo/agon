/**
 * #1132: an action that a goal gave (a strategy, a standing order, escort duty) reports what it
 * does, as a commanded one does (#1128). It was classed through the actor's motivations, which had
 * no say in it, so a cast made under a strategy resolved after everything, waiting included.
 */
const assert = require("node:assert/strict");

let createActorPersona;
let resolveIntentFromDecision;
let TickPhases;
beforeAll(async () => {
  ({ createActorPersona, resolveIntentFromDecision } = await import("../../../packages/runtime/src/personas/actor/persona.js"));
  ({ TickPhases } = await import("../../../packages/runtime/src/personas/_shared/tick-state-machine.mts"));
});

const BASE_TILES = ["#######", "#.....#", "#.....#", "#.....#", "#######"];
const vitals = Object.fromEntries(["health", "mana", "stamina", "durability"].map((id) => [id, { current: 50, max: 50, regen: 1 }]));
const actor = (id, alignment, x, motivations, extra = {}) => ({ id, kind: 2, role: alignment, alignment, lifecycle: "alive",
  position: { x, y: 2 }, motivations, motivation: { kind: motivations[0] }, vitals,
  capabilities: { canMove: true, canCast: true, canEquip: true },
  affinities: [{ kind: "fire", expression: "push", stacks: 2, intensity: 1 }], activeAffinityKey: "fire:push", ...extra });
const HOLD = { kind: "hold", place: { x: 2, y: 2 }, ticks: 5 };
const STRIKE = { when: { hostileWithin: 3 }, do: { kind: "cast_affinity", params: { targetId: "nearest_hostile" } } };

function turn({ self, others = [actor("warden_1", "warden", 4, ["stationary"])], strategy, order, payload = {}, admitProposals }) {
  const persona = createActorPersona({ clock: () => "fixed", ...(admitProposals ? { admitProposals } : {}) });
  const actors = [self, ...others];
  const full = { actorId: self.id, tick: 1, observation: { tick: 1, actors }, baseTiles: BASE_TILES,
    initialState: { actors, ...(strategy ? { strategies: { [self.id]: strategy } } : {}) }, ...payload };
  const step = (phase, event, extra = {}) => persona.advance({ phase: TickPhases[phase], event, payload: { ...full, ...extra }, tick: 1 });
  step("OBSERVE", "observe");
  step("DECIDE", "decide");
  if (order) {
    step("DECIDE", "propose", { strategyOrder: order, command: { kind: "wait" } });
    step("DECIDE", "cooldown");
    step("OBSERVE", "observe");
    step("DECIDE", "decide");
  }
  return step("DECIDE", "propose");
}
const reported = (result) => result.intentions.map((entry) => [entry.intentClass, entry.intentTag]);

for (const motivation of ["user_controlled", "ai_controlled", "strategy_focused"]) {
  test(`${motivation}: a cast made under the level's strategy is combat`, () => {
    const result = turn({ self: actor("delver_1", "delver", 2, [motivation]), strategy: { goals: [HOLD], tactics: [STRIKE] } });
    assert.deepEqual(result.actions.map((action) => action.kind), ["cast_affinity"]);
    assert.deepEqual(reported(result), [[500, "in_range_combat"]]);
  });

  test(`${motivation}: a step made under a strategy is classed by where it goes`, () => {
    const towards = turn({ self: actor("delver_1", "delver", 1, [motivation]), strategy: { goals: [{ kind: "defeat", target: "warden_1" }], tactics: [] },
      others: [actor("warden_1", "warden", 5, ["stationary"])] });
    assert.deepEqual(towards.actions.map((action) => action.kind), ["move"]);
    assert.deepEqual(reported(towards), [[400, "hostile_progress"]]);
  });
}

test("a cast made under a standing order is combat", () => {
  const result = turn({ self: actor("delver_1", "delver", 2, ["user_controlled"]), order: { goals: [HOLD], tactics: [STRIKE] } });
  assert.deepEqual(result.actions.map((action) => action.kind), ["cast_affinity"]);
  assert.deepEqual(reported(result), [[500, "in_range_combat"]]);
});

test("a goal's wait ranks with waiting", () => {
  const result = turn({ self: actor("delver_1", "delver", 2, ["user_controlled"]), others: [], strategy: { goals: [HOLD], tactics: [] } });
  assert.deepEqual(result.actions.map((action) => action.kind), ["wait"]);
  assert.deepEqual(reported(result), [[100, "wait"]]);
});

test("when a solver chooses, the intention reports what the goal's action does, and the rank stays as it was", () => {
  const result = turn({ self: actor("delver_1", "delver", 2, ["user_controlled"]), strategy: { goals: [HOLD], tactics: [STRIKE] },
    payload: { runtimeDecisioning: true } });
  const { request } = result.effects.find((effect) => effect.request);
  const row = request.problem.data.objectives.actorDecision.candidates
    .find((candidate) => candidate.features.actionKind === "cast_affinity");
  assert.equal(row.rank[0], 0, "the ranking still compares candidates by the motivations' class");
  const intent = resolveIntentFromDecision({ solverRequest: request, selectedActionId: row.candidateActionId });
  assert.deepEqual([intent.intentClass, intent.intentTag], [500, "in_range_combat"]);
});

const CORRIDOR = ["########", "#......E", "#......E", "#......E", "########"];

test("escort duty: a step after its ally that closes on a hostile is pursuit", () => {
  const self = actor("pal", "delver", 1, ["escorting"]);
  const others = [actor("lead", "delver", 4, ["exploring"]), actor("warden_1", "warden", 5, ["stationary"])];
  const result = turn({ self, others, payload: { baseTiles: CORRIDOR,
    initialState: { actors: [self, ...others], escorts: { pal: { target: "lead", distance: 1 } } } } });
  assert.deepEqual(result.actions.map((action) => action.kind), ["move"]);
  assert.deepEqual(reported(result), [[400, "hostile_progress"]]);
});

test("an adopted goal: an explorer's step to the exit that closes on a hostile is pursuit", () => {
  const result = turn({ self: actor("delver_1", "delver", 1, ["exploring", "goal_oriented"]),
    others: [actor("warden_1", "warden", 5, ["stationary"])], payload: { baseTiles: CORRIDOR } });
  assert.deepEqual(result.actions.map((action) => action.kind), ["move"]);
  assert.deepEqual(reported(result), [[400, "hostile_progress"]]);
});

test("proposals the caller supplies are not the goal's, so the motivations class them", () => {
  const result = turn({ self: actor("delver_1", "delver", 2, ["user_controlled"]), strategy: { goals: [HOLD], tactics: [STRIKE] },
    payload: { proposals: [{ kind: "cast_affinity", params: { targetId: "warden_1" } }] } });
  assert.deepEqual(reported(result), [[0, "profile_mismatch"]]);
});

const offered = (result) => result.effects.find((effect) => effect.request).request.problem.data.objectives.actorDecision.candidates
  .map((row) => row.features.actionKind);
const SOLVED = { runtimeDecisioning: true, baseTiles: CORRIDOR };

// #1142: a cast by an actor whose motivations do not fight ranks below a wait, so a solver offered both waited.
for (const motivations of [["user_controlled"], ["ai_controlled"], ["exploring", "strategy_focused"]]) {
  test(`${motivations.join("+")}: a solver is offered only what the strategy proposes`, () => {
    const self = actor("delver_1", "delver", 2, motivations);
    assert.deepEqual(offered(turn({ self, strategy: { goals: [HOLD], tactics: [STRIKE] }, payload: SOLVED })), ["cast_affinity"]);
    assert.deepEqual(offered(turn({ self, others: [], strategy: { goals: [HOLD], tactics: [] }, payload: SOLVED })), ["wait"]);
  });
}

test("a solver is offered only what an adopted goal proposes", () => {
  const result = turn({ self: actor("delver_1", "delver", 1, ["exploring", "goal_oriented"]), others: [], payload: SOLVED });
  assert.deepEqual(new Set(offered(result)), new Set(["move"]));
});

test("within its follow distance, a solver is offered only steps that keep it", () => {
  const self = actor("delver_1", "delver", 2, ["exploring", "strategy_focused"]);
  const result = turn({ self, others: [actor("lead", "delver", 1, ["stationary"])], payload: SOLVED,
    strategy: { goals: [{ kind: "follow", target: "lead", distance: 1 }], tactics: [] } });
  const steps = result.effects.find((effect) => effect.request).request.problem.data.candidateActions
    .filter(({ action }) => action.kind === "move").map(({ action }) => action.params.target);
  assert.ok(steps.length > 0);
  for (const step of steps) assert.ok(Math.abs(step.x - 1) <= 1 && Math.abs(step.y - 2) <= 1, JSON.stringify(step));
});

test("when the budget admits none of the goal's proposals, a solver is offered only a wait", () => {
  const result = turn({ self: actor("delver_1", "delver", 2, ["user_controlled"]), strategy: { goals: [HOLD], tactics: [STRIKE] },
    payload: { ...SOLVED, budgetReceipt: { status: "denied" } }, admitProposals: () => [] });
  assert.deepEqual(offered(result), ["wait"]);
});

test("with no goal, a solver is still offered every step and a wait", () => {
  const kinds = offered(turn({ self: actor("delver_1", "delver", 2, ["exploring"]), others: [], payload: SOLVED }));
  assert.ok(kinds.filter((kind) => kind === "move").length > 1);
  assert.ok(kinds.includes("wait"));
});

test("an actor on its own motivations is classed through them, as before", () => {
  // An explorer does not hunt: its step is towards the exit, though it closes on the hostile too.
  const result = turn({ self: actor("delver_1", "delver", 1, ["exploring"]), others: [actor("warden_1", "warden", 4, ["stationary"])],
    payload: { baseTiles: ["#######", "#.....#", "#.....E", "#.....#", "#######"] } });
  assert.deepEqual(result.actions.map((action) => action.kind), ["move"]);
  assert.ok(result.actions[0].params.target.x > 1, "the step does close on the hostile");
  assert.deepEqual(reported(result), [[300, "exit_progress"]]);
});

// ## TODO: Test Permutations
// - an escort stepping aside for its ally
