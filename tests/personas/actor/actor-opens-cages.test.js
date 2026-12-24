/**
 * #1161 (Darren, 2026-12-24): a thinking actor opens the cage around a chest it is after, when no way
 * leads to it. The build rings every resource with barriers, which also hide it. Through the real runtime.
 */
const assert = require("node:assert/strict");

const { createRuntime } = require("../../../packages/runtime/src/runner/runtime.js");
const { createRuntimeCore } = require("../../../packages/runtime/src/runner/core-facade.js");
const { buildUnifiedLevel } = require("../../fixtures/ui-ascii/unified-level.mjs");

const TILES = [
  "##############",
  "S.....#......#",
  "E.....#......#",
  "#............#",
  "#.....#......#",
  "##############",
];
const ROOMS = [{ id: "R1", x: 1, y: 1, width: 5, height: 4 }, { id: "R2", x: 7, y: 1, width: 6, height: 4 }];
const pool = (current, regen = 0) => ({ current, max: current, regen });
const FIRE = { kind: "fire", expression: "push", stacks: 2, intensity: 2 };
const delver = (motivations, more = {}) => ({ category: "delver", id: "self", position: { x: 2, y: 2 }, motivations,
  vitals: { health: pool(40, 1), mana: pool(90, 20), stamina: pool(30, 5), durability: pool(3) },
  affinities: [FIRE], activeAffinityKey: "fire:push", ...more });
const chest = (id, x, y, delta = 5) => ({ category: "resource", id, position: { x, y }, vitals: { durability: pool(1) }, affinities: [],
  holdings: [{ id: `${id}_h`, kind: "vital", permanenceMode: "consumable", claimedBy: null, vitals: [{ key: "health", delta }] }] });
const barrier = (x, y, durability = 4) => ({ category: "barrier", id: `b_${x}_${y}`, position: { x, y }, motivations: [], affinities: [],
  vitals: { durability: pool(durability) } });
/** The barriers that close every floor cell round (x, y), as the build does. */
const cage = (x, y, durability) => [-1, 0, 1].flatMap((dy) => [-1, 0, 1].map((dx) => [x + dx, y + dy]))
  .filter(([cx, cy]) => !(cx === x && cy === y) && TILES[cy][cx] === ".").map(([cx, cy]) => barrier(cx, cy, durability));
/** A light of its own beside the chest at (8, 3), so the actor sees it from afar. */
const lamp = { category: "hazard", id: "lamp", position: { x: 8, y: 2 }, vitals: { durability: pool(50), mana: pool(9000, 900) },
  affinities: [{ kind: "light", expression: "emit", stacks: 5, intensity: 1 }], activeAffinityKey: "light:emit" };
const collect = (count) => [{ id: "c", kind: "collect", params: { count }, required: true }];

async function play(actors, { objectives, strategies, clear = false, ticks = 200 } = {}) {
  const level = buildUnifiedLevel({ id: "cages", tiles: TILES, actors: actors.map(({ category, ...actor }) => ({ category: category === "barrier" ? "resource" : category, ...actor })) });
  for (const actor of level.initialState.actors) {
    if (actor.id.startsWith("b_")) Object.assign(actor, { defeatVital: "durability", capabilities: { ...actor.capabilities, canMove: false, blocksMovement: true, blocksSight: !clear } });
    if (actor.id === "b_own") actor.alignment = "external";
  }
  level.simConfig.layout.data.rooms = ROOMS;
  if (objectives) level.simConfig.objectives = objectives;
  if (strategies) level.initialState.strategies = strategies;
  const runtime = createRuntime({ core: createRuntimeCore(), adapters: {}, runId: "test", clock: () => "fixed" });
  await runtime.init({ seed: 1, ...level });
  for (let tick = 0; tick < ticks; tick += 1) await runtime.step();
  const applied = runtime.getTickFrames().filter((frame) => frame.phaseDetail === "apply");
  const actions = applied.flatMap((frame) => frame.acceptedActions).filter((action) => action.actorId === "self");
  const of = (kind) => actions.filter((action) => action.kind === kind);
  return { takes: of("take").map((action) => action.params.targetId), struck: [...new Set(of("cast_affinity").map((action) => action.params.targetId))],
    left: applied.some((frame) => frame.emittedSnapshot.view.registry.actors.find((actor) => actor.id === "self")?.lifecycle === "exited") };
}

for (const thinking of ["goal_oriented", "strategy_focused"]) {
  test(`${thinking}: opens the cage of a chest it is to collect, one barrier of it, then leaves`, async () => {
    const { takes, struck, left } = await play([delver(["exploring", thinking]), chest("c1", 11, 2), ...cage(11, 2)], { objectives: collect(1) });
    assert.deepEqual(takes, ["c1"]);
    assert.equal(struck.length, 1, `${struck}`);
    assert.ok(left);
  });
}

test("a chest with a way to it is taken first, and no cage is opened for nothing", async () => {
  const self = delver(["exploring", "goal_oriented"]);
  const { takes, struck } = await play([self, chest("c1", 4, 1), ...cage(4, 1), chest("c2", 12, 4)], { objectives: collect(1) });
  assert.deepEqual(takes, ["c2"]);
  assert.deepEqual(struck, []);
});

test("without a chest to collect, cages are left alone", async () => {
  const { takes, struck, left } = await play([delver(["exploring", "goal_oriented"]), chest("c1", 11, 2), ...cage(11, 2)]);
  assert.deepEqual([takes, struck, left], [[], [], true]);
});

test("a cage it cannot open does not keep it", async () => {
  const cases = { unarmed: [{ affinities: [], activeAffinityKey: null }, 4], tough: [{}, 5000] };
  for (const [name, [more, durability]] of Object.entries(cases)) {
    const { takes, left } = await play([delver(["exploring", "goal_oriented"], more), chest("c1", 11, 2), ...cage(11, 2, durability)], { objectives: collect(1) });
    assert.deepEqual(takes, [], name);
    assert.ok(left, name);
  }
});

test("a gap between two barriers is squeezed through, not widened", async () => {
  const gap = cage(11, 2).filter(({ id }) => id !== "b_10_3");
  const { takes, struck, left } = await play([delver(["exploring", "goal_oriented"]), chest("c1", 11, 2), ...gap], { objectives: collect(1) });
  assert.deepEqual([takes, struck, left], [["c1"], [], true]);
});

test("with a gap, no other barrier of the cage is broken", async () => {
  const gap = cage(4, 1).filter(({ id }) => id !== "b_3_2");
  const { takes, struck } = await play([delver(["exploring", "attacking", "strategy_focused"]), chest("c1", 4, 1), ...gap], { objectives: collect(1) });
  assert.deepEqual([takes, struck], [["c1"], []]);
});

test("a cage that shuts the only way into its room is opened", async () => {
  const { takes, left } = await play([delver(["exploring", "goal_oriented"]), chest("c1", 8, 4), ...cage(8, 4)], { objectives: collect(1) });
  assert.deepEqual([takes, left], [["c1"], true]);
});

test("barriers as the build makes them, whose own loot is not what is asked for", async () => {
  const earth = { affinities: [{ kind: "earth", expression: "push", stacks: 1, intensity: 1 }], activeAffinityKey: "earth:push" };
  const { takes, left } = await play([delver(["exploring", "goal_oriented"]), chest("c1", 11, 2), ...cage(11, 2).map((item) => ({ ...item, ...earth }))],
    { objectives: [{ ...collect(1)[0], params: { count: 1, holdingKind: "vital" } }] });
  assert.ok(takes.includes("c1"), `${takes}`);
  assert.ok(left);
});

test("an ordered take never keeps it: someone in the doorway, its own side's barrier, one it cannot break", async () => {
  const stands = (category) => ({ ...delver(["stationary"]), category, id: "holder", position: { x: 6, y: 3 }, affinities: [], activeAffinityKey: null });
  const cases = { warden: stands("warden"), ally: stands("delver"), own: { ...barrier(6, 3), id: "b_own" }, tough: barrier(6, 3, 5000) };
  for (const [name, holder] of Object.entries(cases)) {
    const { takes, struck, left } = await play([delver(["exploring", "goal_oriented"]), chest("c1", 8, 3), lamp, holder],
      { strategies: { self: { goals: [{ kind: "take", target: "c1" }] } }, clear: true });
    assert.deepEqual(takes, [], name);
    assert.equal(struck.length, name === "tough" ? 1 : 0, name);
    assert.ok(left, name);
  }
});

test("an ordered take goes on to a cage that hides its chest on the way there", async () => {
  const { takes, struck } = await play([delver(["exploring", "goal_oriented"]), chest("c1", 8, 3), lamp, barrier(6, 3)],
    { strategies: { self: { goals: [{ kind: "take", target: "c1" }] } }, clear: true });
  assert.deepEqual([takes, struck], [["c1"], ["b_6_3"]]);
});

test("a weapon in its pack is drawn for the cage", async () => {
  const { takes } = await play([delver(["exploring", "goal_oriented"], { activeAffinityKey: null }), chest("c1", 11, 2), ...cage(11, 2)], { objectives: collect(1) });
  assert.deepEqual(takes, ["c1"]);
});

test("an ordered take opens the cage of a chest it can see, and an ordered walk opens none", async () => {
  // Its own light and barriers that can be seen through show it the chest.
  const cased = [chest("c1", 4, 1), ...cage(4, 1)];
  const self = delver(["exploring", "goal_oriented"], { affinities: [FIRE, { kind: "light", expression: "emit", stacks: 3, intensity: 1 }],
    affinitySlots: 2, equippedAffinityKeys: ["fire:push", "light:emit"] });
  const taken = await play([self, ...cased], { strategies: { self: { goals: [{ kind: "take", target: "c1" }] } }, clear: true });
  assert.deepEqual(taken.takes, ["c1"]);
  const walked = await play([self, ...cased], { strategies: { self: { goals: [{ kind: "reach", place: { x: 4, y: 1 } }] } }, clear: true });
  assert.deepEqual([walked.takes, walked.struck], [[], []]);
});

// ## TODO: Test Permutations
// - two chests whose cages share a barrier.
// - a cage behind a divider with a way round it.
// - the memory of hidden floor survives a save and restore.
