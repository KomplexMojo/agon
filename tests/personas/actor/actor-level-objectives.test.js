/**
 * #1118 (Darren, 2026-12-24) — a thinking actor takes on the level's first open objective, then leaves.
 * What it cannot find or cannot do must not keep it in the level. Played through the real runtime.
 */
const assert = require("node:assert/strict");

const { createRuntime } = require("../../../packages/runtime/src/runner/runtime.js");
const { createRuntimeCore } = require("../../../packages/runtime/src/runner/core-facade.js");
const { runOutcomeFromFrames } = require("../../../packages/runtime/src/runner/objective-facts.js");
const { buildUnifiedLevel } = require("../../fixtures/ui-ascii/unified-level.mjs");

// Two rooms joined by a door; the exit is beside the start, so leaving at once is the short way.
const TILES = [
  "##############",
  "S.....#......#",
  "E.....#......#",
  "#............#",
  "#.....#......#",
  "##############",
];
const ROOMS = [{ id: "R1", x: 1, y: 1, width: 5, height: 4 }, { id: "R2", x: 7, y: 1, width: 6, height: 4 }];
const THINKING = ["goal_oriented", "strategy_focused"];
const pool = (current, regen = 0) => ({ current, max: current, regen });
const vitals = (health = 40) => ({ health: pool(health, 1), mana: pool(90, 20), stamina: pool(30, 5), durability: pool(3) });
const mover = (category, id, x, y, motivations, more = {}) => ({ category, id, position: { x, y }, motivations, vitals: vitals(),
  affinities: [{ kind: "fire", expression: "push", stacks: 3, intensity: 2 }], activeAffinityKey: "fire:push", ...more });
const delver = (motivations) => mover("delver", "self", 2, 2, motivations);
// Another kind than the delver's: a slot of the same kind would cancel its push.
const warden = (x, y, more = {}) => mover("warden", "foe", x, y, ["stationary"], { vitals: vitals(8),
  affinities: [{ kind: "earth", expression: "push", stacks: 1, intensity: 1 }], activeAffinityKey: "earth:push", ...more });
const chest = (id, x, y, delta = 5) => ({ category: "resource", id, position: { x, y }, vitals: { durability: pool(1) }, affinities: [],
  holdings: [{ id: `${id}_h`, kind: "vital", permanenceMode: "consumable", claimedBy: null, vitals: [{ key: "health", delta }] }] });
const objective = (id, kind, params) => ({ id, kind, params, required: true });

async function play(actors, objectives, { ticks = 150, strategies } = {}) {
  const level = buildUnifiedLevel({ id: "objectives", tiles: TILES, actors });
  level.simConfig.layout.data.rooms = ROOMS;
  if (objectives) level.simConfig.objectives = objectives;
  if (strategies) level.initialState.strategies = strategies;
  const runtime = createRuntime({ core: createRuntimeCore(), adapters: {}, runId: "test", clock: () => "fixed" });
  await runtime.init({ seed: 1, ...level });
  for (let tick = 0; tick < ticks; tick += 1) await runtime.step();
  const frames = runtime.getTickFrames();
  const roles = Object.fromEntries(Object.entries(level.initialState.presentation).map(([id, { category }]) => [id, category]));
  const outcome = runOutcomeFromFrames({ simConfig: level.simConfig, initialState: level.initialState, tickFrames: frames, seatId: "self",
    partyIds: ["self"], roles });
  const applied = frames.filter((frame) => frame.phaseDetail === "apply");
  const lifeOf = (id, frame) => frame.emittedSnapshot.view.registry.actors.find((actor) => actor.id === id)?.lifecycle;
  return { outcome: outcome.status, leftAt: applied.find((frame) => lifeOf("self", frame) === "exited")?.tick ?? null,
    takes: applied.flatMap((frame) => frame.acceptedActions).filter((action) => action.kind === "take" && action.actorId === "self").length };
}

for (const thinking of THINKING) {
  test(`${thinking}: finds and defeats what the level names, whatever its posture, then leaves`, async () => {
    for (const posture of [["attacking"], []]) {
      const { outcome, leftAt } = await play([delver([...posture, "exploring", thinking]), warden(11, 4)],
        [objective("d", "defeat", { role: "warden" })]);
      assert.equal(outcome, "won", `${posture}`);
      assert.ok(leftAt, `${posture} leaves`);
    }
  });

  test(`${thinking}: collects what is asked for from another room, one objective after the other`, async () => {
    const { outcome, takes } = await play([delver(["exploring", thinking]), warden(11, 4), chest("c1", 8, 1), chest("c2", 12, 2)],
      [objective("d", "defeat", { actorIds: ["foe"] }), objective("c", "collect", { count: 2 })]);
    assert.equal(outcome, "won");
    assert.ok(takes >= 2, `${takes}: both chests, and what the fallen warden held`);
  });
}

test("an escort adds no step: both walk out, wherever the ally starts", async () => {
  for (const [from, at] of [[[2, 2], [11, 2]], [[9, 3], [8, 3]], [[9, 3], [9, 1]]]) {
    const self = { ...delver(["exploring", "goal_oriented"]), position: { x: from[0], y: from[1] } };
    const { outcome, leftAt } = await play([self, mover("delver", "pal", at[0], at[1], ["friendly"])], [objective("e", "escort", { actorId: "pal" })]);
    assert.ok(leftAt, `${at}`);
    assert.equal(outcome, "won", `${at}`);
  }
});

test("a door someone stands in for a turn does not close the room behind it", async () => {
  const self = { ...delver(["exploring", "goal_oriented"]), position: { x: 4, y: 3 } };
  const { outcome } = await play([self, mover("delver", "pal", 6, 3, ["exploring"]), warden(11, 4)], [objective("d", "defeat", { role: "warden" })]);
  assert.equal(outcome, "won");
});

test("a fight it cannot win does not cost it the objective beside it", async () => {
  const self = { ...delver(["attacking", "exploring", "goal_oriented"]), position: { x: 3, y: 2 }, affinities: [], activeAffinityKey: null };
  const { outcome, takes } = await play([self, warden(4, 2), chest("c1", 2, 3)], [objective("c", "collect", { count: 1 })]);
  assert.equal(takes, 1);
  assert.equal(outcome, "won");
});

test("an objective it cannot meet does not keep it: too little to collect, harmful loot, a target it cannot hurt or reach", async () => {
  const self = delver(["exploring", "goal_oriented"]);
  const cases = {
    "too little": [[self, chest("c1", 8, 1), chest("c2", 11, 1, -40)], objective("c", "collect", { count: 2 })],
    unhurt: [[self, warden(11, 4, { vitals: { ...vitals(500), health: pool(500, 200), durability: pool(500, 200) } })], objective("d", "defeat", { role: "warden" })],
    unarmed: [[{ ...self, affinities: [], activeAffinityKey: null }, warden(11, 4)], objective("d", "defeat", { role: "warden" })],
  };
  for (const [name, [actors, asked]] of Object.entries(cases)) {
    const { leftAt, outcome } = await play(actors, [asked], { ticks: 250 });
    assert.ok(leftAt, `${name}: it leaves`);
    assert.equal(outcome, "lost", name);
  }
});

test("nothing changes without thinking, without such an objective, or under orders", async () => {
  const asked = [objective("d", "defeat", { role: "warden" })];
  const plain = await play([delver(["exploring"]), warden(11, 4)], asked);
  const thinking = await play([delver(["exploring", "goal_oriented"]), warden(11, 4)], null);
  const survives = await play([delver(["exploring", "goal_oriented"]), warden(11, 4)], [objective("s", "survive", { ticks: 60 })]);
  const ordered = await play([delver(["exploring", "goal_oriented"]), warden(11, 4)], asked,
    { strategies: { self: { goals: [{ kind: "reach", place: "exit" }] } } });
  for (const run of [thinking, survives, ordered]) assert.equal(run.leftAt, plain.leftAt);
  assert.equal(survives.outcome, "won", "leaving meets survive");
});

// ## TODO: Test Permutations
// - a target that is pushed out of sight is looked for where it was last seen.
// - a defeat met by someone else is noticed when the body is seen.
// - the search memory survives a save and restore halfway through a room.
