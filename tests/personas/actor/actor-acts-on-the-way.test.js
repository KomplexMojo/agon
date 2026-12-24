/**
 * #1121 (Darren, 2026-12-24: "Yes") — an actor on the way to an exit it adopted casts at a hostile in
 * reach and takes loot beside it, and never leaves its route for either. Played through the runtime.
 */
const assert = require("node:assert/strict");

const { createRuntime } = require("../../../packages/runtime/src/runner/runtime.js");
const { createRuntimeCore } = require("../../../packages/runtime/src/runner/core-facade.js");
const { buildUnifiedLevel } = require("../../fixtures/ui-ascii/unified-level.mjs");

const HALL = ["############", "S..........#", "#..........E", "#..........#", "############"];
const pool = (current, regen = 0) => ({ current, max: current, regen });
const LANTERN = { kind: "light", expression: "emit", stacks: 2, intensity: 1 };

function actor(category, id, position, motivations, attack, vitals = {}) {
  const [kind, expression] = attack.split(":");
  return { category, id, position, motivations, activeAffinityKey: attack, affinitySlots: 2,
    affinities: [{ kind, expression, stacks: 2, intensity: 1 }, LANTERN], equippedAffinityKeys: [attack, "light:emit"],
    vitals: { health: pool(40, 1), mana: pool(90, 30), stamina: pool(20, 4), durability: pool(5, 1), ...vitals } };
}
const walker = (posture, thinking, attack = "fire:push") => actor("delver", "self", { x: 1, y: 1 }, [posture, "exploring", thinking], attack);
// No lantern, so it is out of sight when the walker sets out and adopts the exit.
const idle = (vitals) => ({ ...actor("warden", "foe", { x: 6, y: 3 }, ["stationary"], "earth:push", vitals),
  affinities: [{ kind: "earth", expression: "push", stacks: 2, intensity: 1 }], equippedAffinityKeys: undefined, affinitySlots: undefined });
const chest = (delta = 5) => ({ category: "resource", id: "chest", position: { x: 5, y: 2 }, vitals: { durability: pool(1) }, affinities: [],
  holdings: [{ id: "cache", kind: "vital", permanenceMode: "consumable", claimedBy: null, vitals: [{ key: "health", delta }] }] });

async function play(actors, ticks = 40) {
  const runtime = createRuntime({ core: createRuntimeCore(), adapters: {}, runId: "test", clock: () => "fixed" });
  await runtime.init({ seed: 1, ...buildUnifiedLevel({ id: "on-the-way", tiles: HALL, actors }) });
  for (let tick = 0; tick < ticks; tick += 1) await runtime.step();
  const applied = runtime.getTickFrames().filter((frame) => frame.phaseDetail === "apply");
  const done = applied.flatMap((frame) => frame.acceptedActions).filter((action) => action.actorId === "self");
  return { casts: done.filter((action) => action.kind === "cast_affinity").length, takes: done.filter((action) => action.kind === "take").length,
    kinds: done.map((action) => action.kind), end: applied.at(-1).emittedSnapshot.view.registry.actors.find(({ id }) => id === "self"),
    xs: applied.map((frame) => frame.emittedSnapshot.view.registry.actors.find(({ id }) => id === "self").position.x) };
}
const longestRun = (kinds, kind) => kinds.join(",").split(new RegExp(`(?:^|,)(?!${kind})[a-z_]+`)).reduce((most, part) =>
  Math.max(most, part.split(kind).length - 1), 0);

test("goal_oriented casts at a hostile it passes, never steps back for it, and leaves", async () => {
  for (const posture of ["attacking", "defending"]) {
    const { casts, end, xs } = await play([walker(posture, "goal_oriented"), idle()]);
    assert.ok(casts > 0, `${posture} casts on the way`);
    assert.equal(end.lifecycle, "exited", posture);
    assert.ok(xs.every((x, index) => index === 0 || x >= xs[index - 1]), `${posture} keeps to its route: ${xs}`);
  }
});

test("a posture that does not fight walks past", async () => {
  const { casts, end } = await play([walker("stealthy", "goal_oriented"), idle()]);
  assert.equal(casts, 0);
  assert.equal(end.lifecycle, "exited");
});

test("a posture that only answers an attack answers on its way too (#1098)", async () => {
  const shooter = { ...idle(), motivations: ["stationary", "defending"] };
  for (const posture of ["stealthy", "friendly"]) {
    for (const thinking of ["goal_oriented", "strategy_focused"]) {
      const { casts } = await play([walker(posture, thinking), shooter]);
      assert.ok(casts > 0, `${posture} ${thinking}`);
    }
  }
});

test("a thinking walker takes loot beside its way once, and leaves", async () => {
  for (const thinking of ["goal_oriented", "strategy_focused"]) {
    const { takes, end } = await play([walker("stealthy", thinking), chest()]);
    assert.equal(takes, 1, thinking);
    assert.equal(end.lifecycle, "exited", thinking);
  }
});

test("loot that would cost it a vital is left where it is", async () => {
  const { takes, end } = await play([walker("stealthy", "goal_oriented"), chest(-40)]);
  assert.equal(takes, 0);
  assert.equal(end.lifecycle, "exited");
});

test("with mana that never pays for a cast it does not spend a turn setting its range", async () => {
  const spent = { ...walker("attacking", "goal_oriented"), position: { x: 5, y: 2 } };
  spent.vitals = { ...spent.vitals, mana: { current: 0, max: 50, regen: 0 } };
  const { kinds, end } = await play([spent, idle()]);
  assert.ok(!kinds.includes("equip_affinity"), kinds.join());
  assert.equal(end.lifecycle, "exited");
});

test("a target it cannot bring down, or cannot hurt at all, does not keep it from the exit", async () => {
  // Heals more than it loses: at most eight casts between steps.
  const tough = await play([walker("attacking", "goal_oriented"), idle({ health: pool(500, 100), durability: pool(500, 100) })], 90);
  assert.equal(tough.end.lifecycle, "exited");
  assert.ok(tough.casts > 8, `it does fight: ${tough.casts}`);
  assert.ok(longestRun(tough.kinds, "cast_affinity") <= 8, tough.kinds.join());
  // A pull of a restoring kind takes nothing while its caster is full.
  const immune = await play([walker("attacking", "goal_oriented", "growth:pull"), idle()]);
  assert.equal(immune.end.lifecycle, "exited");
  assert.ok(immune.casts <= 2, `it lets go: ${immune.casts}`);
});

// ## TODO: Test Permutations
// - every other harmful kind on the way; two threats, the nearer one immune.
// - a take another actor gets first is not repeated past eight turns.
