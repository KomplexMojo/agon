import assert from "node:assert/strict";
import { blocker, configurator, drawnLevel, hazard, pool, potion } from "../../helpers/winnability-levels.mjs";
import { AFFINITY_TABLE } from "../../../packages/core-ts/src/state/affinity-table.ts";
import { createPlaySession } from "../../../packages/runtime/src/runner/play-session.js";

/**
 * #304 — "is this level winnable?": the Configurator searches core's own turns for a way out, on a
 * detached copy of the level, within a bounded number of turns. It answers `winnable` with a plan the
 * play session can replay, `not_winnable` naming what binds, or `deferred`. It never refuses a level.
 */

const HARMFUL = AFFINITY_TABLE.filter((row) => row.outward === "damage").map((row) => row.kind);
const check = (level, options) => configurator.checkLevelWinnable({ ...level, ...options });

async function replays(level, plan) {
  const session = await createPlaySession(level);
  let view;
  for (const command of plan) view = await session.act(command);
  return view?.status ?? session.view().status;
}

// A search never yields, and a worker that goes a minute without doing so is taken for dead.
afterEach(() => new Promise((resolve) => { setImmediate(resolve); }));

test("an open walk to the exit is winnable, and the plan replays through the play session", async () => {
  const level = drawnLevel(["#######", "#@...E#", "#######"]);
  const result = check(level);
  assert.equal(result.status, "winnable");
  assert.equal(result.turns, result.plan.length);
  assert.equal((await replays(level, result.plan)).exited, true);
});

test("a level no route crosses is not winnable, and the walls are what binds", () => {
  const result = check(drawnLevel(["#######", "#@.#.E#", "#######"]));
  assert.equal(result.status, "not_winnable");
  assert.deepEqual(result.binding, ["walls"]);
  assert.equal(result.anyHorizon, true);
});

test.each(HARMFUL)("a %s field on the only way: deep pools pass, shallow ones do not", async (kind) => {
  const rows = ["########", "#@....E#", "########"];
  // Every pool a harmful kind drains first is empty or small, so what it does lands on health.
  const vitals = (health) => ({ health: pool(health), mana: pool(0), stamina: pool(health, 2), durability: pool(0) });
  const level = (health) => drawnLevel(rows, { delver: { vitals: vitals(health) },
    others: [hazard("trap", 3, 1, kind, { stacks: 2, intensity: 3 })] });
  const easy = check(level(200));
  assert.equal(easy.status, "winnable");
  assert.equal((await replays(level(200), easy.plan)).exited, true);
  const hard = check(level(2));
  assert.equal(hard.status, "not_winnable");
  // A field that takes stamina also pins a delver at 0, so stamina binds there; elsewhere health does.
  const { primaryVital } = AFFINITY_TABLE.find((row) => row.kind === kind);
  assert.ok(hard.binding.includes(primaryVital === "stamina" ? "stamina" : "health"), JSON.stringify(hard));
});

test("a trap that cannot keep its field up is waited out", async () => {
  // Upkeep 108 a turn against 99 mana: core lets the field burn one turn, then switches it off for good.
  const level = drawnLevel(["########", "#@....E#", "########"], {
    delver: { vitals: { health: pool(3) } }, others: [hazard("trap", 3, 1, "decay", { stacks: 2, intensity: 3, mana: pool(99) })],
  });
  const result = check(level);
  assert.equal(result.status, "not_winnable", "the first turn's pulse already reaches the delver");
  const farther = drawnLevel(["#########", "#@.....E#", "#########"], {
    delver: { vitals: { health: pool(3) } }, others: [hazard("trap", 4, 1, "decay", { stacks: 2, intensity: 3, mana: pool(99) })],
  });
  const waited = check(farther);
  assert.equal(waited.status, "winnable");
  assert.deepEqual(waited.plan[0], { kind: "wait" });
  assert.equal((await replays(farther, waited.plan)).exited, true);
});

test.each(HARMFUL)("a blocker on the only way: %s push breaks it when the mana is there", async (kind) => {
  const rows = ["#######", "#@...E#", "#######"];
  const level = (mana) => drawnLevel(rows, {
    delver: { vitals: { mana: pool(mana) }, affinities: [{ kind, expression: "push", stacks: 1, intensity: 1 }] },
    others: [blocker("gate", 3, 1, 4)],
  });
  const afford = check(level(30));
  assert.equal(afford.status, "winnable");
  assert.ok(afford.plan.some((command) => command.kind === "cast_affinity"));
  assert.equal((await replays(level(30), afford.plan)).exited, true);
  const broke = check(level(1));
  assert.equal(broke.status, "not_winnable");
  assert.deepEqual(broke.binding, ["mana", "blockers"]);
});

test("with no affinity at all, the blocker itself is what binds", () => {
  const result = check(drawnLevel(["#######", "#@...E#", "#######"], { others: [blocker("gate", 3, 1)] }));
  assert.equal(result.status, "not_winnable");
  assert.deepEqual(result.binding, ["blockers"]);
});

test("a held emit whose upkeep empties the mana a blocker needs is unequipped in time", async () => {
  const level = drawnLevel(["#######", "#@...E#", "#######"], {
    delver: { vitals: { mana: pool(9) }, affinities: [
      { kind: "decay", expression: "push", stacks: 1, intensity: 1 }, { kind: "light", expression: "emit", stacks: 1, intensity: 1 }],
      affinitySlots: 3 },
    others: [blocker("gate", 2, 1, 4)],
  });
  const result = check(level);
  assert.equal(result.status, "winnable");
  assert.equal((await replays(level, result.plan)).exited, true);
});

test("a potion on the way is taken when the health it gives is needed", async () => {
  const rows = ["#########", "#@.....E#", "#########"];
  const level = (others) => drawnLevel(rows, { delver: { vitals: { health: pool(2, 0, 40), stamina: pool(40, 5) } }, others });
  const trap = hazard("trap", 5, 1, "decay", { stacks: 1, intensity: 2 });
  assert.equal(check(level([trap])).status, "not_winnable");
  const healed = check(level([trap, potion("flask", 2, 1, "health", 30)]));
  assert.equal(healed.status, "winnable");
  assert.ok(healed.plan.some((command) => command.kind === "take"));
  assert.equal((await replays(level([trap, potion("flask", 2, 1, "health", 30)]), healed.plan)).exited, true);
});

test("too few turns is its own limit", () => {
  const level = drawnLevel(["############", "#@........E#", "############"]);
  const short = check(level, { withinTurns: 4 });
  assert.equal(short.status, "not_winnable");
  assert.equal(short.anyHorizon, false);
  assert.deepEqual(short.binding, ["turns"]);
  assert.equal(check(level, { withinTurns: 12 }).status, "winnable");
});

test("limits that only bind together are said to", () => {
  // The gate needs more mana than there is; the field behind it needs more health than there is.
  const result = check(drawnLevel(["########", "#@....E#", "########"], {
    delver: { vitals: { health: pool(2), mana: pool(1), stamina: pool(40, 5) },
      affinities: [{ kind: "decay", expression: "push", stacks: 1, intensity: 1 }] },
    others: [blocker("gate", 2, 1, 4), hazard("trap", 4, 1, "decay", { stacks: 1, intensity: 3, durability: pool(900) })],
  }));
  assert.equal(result.status, "not_winnable");
  assert.equal(result.bindingTogether, true);
  assert.deepEqual(result.binding, ["health", "mana", "stamina"]);
});

test("a level it cannot judge is deferred with the reason, never called unwinnable", () => {
  const rows = ["#######", "#@...E#", "#######"];
  const warden = { category: "warden", id: "guard", position: { x: 3, y: 1 }, motivations: ["defending"],
    vitals: { health: pool(10), durability: pool(0), mana: pool(0), stamina: pool(5) }, affinities: [] };
  const acted = check(drawnLevel(rows, { others: [warden] }));
  assert.equal(acted.status, "deferred");
  assert.equal(acted.reason, "other_actors_act");
  assert.match(acted.detail, /guard/);
  const asked = check(drawnLevel(rows, { objectives: [{ id: "s", kind: "survive", params: { ticks: 9 }, required: true }] }));
  assert.equal(asked.reason, "objective_not_exit");
  const bounded = check(drawnLevel(rows), { maxCoreTurns: 3 });
  assert.equal(bounded.status, "deferred");
  assert.equal(bounded.reason, "search_bound");
});

test.each(HARMFUL)("a gate a %s field wears down is waited out, and the plan replays (#991)", async (kind) => {
  const level = (durability) => drawnLevel(["#########", "#@.....E#", "#########"], {
    delver: { vitals: { health: pool(60), stamina: pool(60, 5) } },
    others: [blocker("gate", 3, 1, durability), hazard("trap", 4, 1, kind, { stacks: 1, intensity: 2 })],
  });
  const falls = check(level(4));
  assert.equal(falls.status, "winnable");
  assert.equal((await replays(level(4), falls.plan)).exited, true);
  const stands = check(level(400), { nameLimits: false });
  assert.equal(stands.status, "not_winnable", "within the horizon the field is not enough");
  assert.equal(stands.anyHorizon, false, "with more turns it could be");
});

const push = (kind) => ({ kind, expression: "push", stacks: 1, intensity: 1 });

test.each([
  // The search alone would settle 20 at its default bound; at this one it runs out.
  ...HARMFUL.map((kind) => [kind, 1_000, [20]]),
  ["fire", undefined, [4, 20, 60]],
])("a gate in a %s field is settled however thick it is (search bound %s, #1066)", async (kind, maxCoreTurns, falling) => {
  // The delver chips at the gate while the field behind it wears it down: every turn is a new state.
  const level = (durability) => drawnLevel(["#######", "#@...E#", "#######"], {
    delver: { vitals: { health: pool(20), stamina: pool(20, 5) }, affinities: [push(kind === "decay" ? "wind" : "decay")] },
    others: [blocker("gate", 3, 1, durability), hazard("trap", 4, 1, kind, { stacks: 2, intensity: 1 })],
  });
  const ask = { withinTurns: 60, nameLimits: false, ...(maxCoreTurns ? { maxCoreTurns } : {}) };
  for (const durability of falling) {
    const falls = check(level(durability), ask);
    assert.equal(falls.status, "winnable", `${durability}: ${falls.reason}`);
    assert.equal((await replays(level(durability), falls.plan)).exited, true);
  }
  const stands = check(level(200), ask);
  assert.equal(stands.status, "not_winnable", stands.reason);
  assert.equal(stands.anyHorizon, false, "with more turns it could fall");
});

test("a deadly field that wears barriers down is still called unwinnable (#1066)", () => {
  const level = drawnLevel(["##########", "#@..#....#", "#...#....#", "#.......E#", "#...#....#", "##########"], {
    delver: { vitals: { health: pool(10, 1), durability: pool(5), mana: pool(10, 1), stamina: pool(4, 2) }, affinities: [push("fortify")], affinitySlots: 3 },
    others: [hazard("trap", 4, 3, "decay", { stacks: 3, intensity: 6, durability: pool(500), mana: pool(9999, 9999) }),
      ...[[2, 2], [3, 3], [6, 2], [6, 4]].map(([x, y], index) => ({ ...blocker(`b${index}`, x, y, 80, 1), affinities: [push("earth")], activeAffinityKey: "earth:push" }))],
  });
  const result = check(level, { nameLimits: false });
  assert.equal(result.status, "not_winnable", result.reason);
});

test("a barrier that falls may let a cast through, or a weaker field win: neither is called unwinnable early (#1066)", () => {
  // Both found by fuzzing. A small bound makes the search run out, so the answer comes from the kinder level.
  const earth = [{ kind: "earth", expression: "push", stacks: 1, intensity: 1 }];
  const cases = [
    { rows: ["########", "#@...E.#", "###.####", "########"],
      delver: { vitals: { health: pool(9, 1), durability: pool(2), mana: pool(13, 1), stamina: pool(9, 2) }, affinities: earth },
      others: [{ ...blocker("gate", 2, 1, 25), affinities: [{ ...earth[0], stacks: 2 }], activeAffinityKey: "earth:push" },
        hazard("trap", 3, 1, "decay", { intensity: 3, durability: pool(3) })] },
    { rows: ["######", "#@..##", "##...#", "#...E#", "######"],
      delver: { vitals: { health: pool(3, 1), durability: pool(3), mana: pool(4), stamina: pool(4, 2) } },
      others: [blocker("near", 3, 3, 7, 1), blocker("far", 2, 2, 27, 1), hazard("weak", 4, 2, "corrode", { stacks: 3, intensity: 2, durability: pool(12) }),
        hazard("strong", 1, 3, "corrode", { stacks: 3, intensity: 3, durability: pool(60) })] },
  ];
  for (const { rows, ...rest } of cases) {
    const level = drawnLevel(rows, rest);
    assert.equal(check(level, { withinTurns: 18, nameLimits: false, maxCoreTurns: 30_000 }).status, "winnable");
    for (const maxCoreTurns of [2, 12, 30, 80, 200, 500]) {
      assert.notEqual(check(level, { withinTurns: 18, nameLimits: false, maxCoreTurns }).status, "not_winnable", `${rows[1]} ${maxCoreTurns}`);
    }
  }
});

test("the same level gets the same answer, and is left as it was", () => {
  const level = drawnLevel(["#######", "#@...E#", "#######"], { others: [hazard("trap", 3, 1, "fire")] });
  const before = JSON.stringify(level);
  assert.deepEqual(check(level), check(level));
  assert.equal(JSON.stringify(level), before);
});

test("a plan through creeping fire replays: the search counts ticks as the runner does", async () => {
  const level = drawnLevel(["#########", "#@..#..E#", "#...#...#", "#.......#", "#########"], {
    delver: { vitals: { mana: pool(200), stamina: pool(9, 2) }, affinities: [{ kind: "fire", expression: "push", stacks: 2, intensity: 3 }] },
    others: [blocker("gate", 4, 3, 40)],
  });
  const result = check(level);
  assert.equal(result.status, "winnable");
  assert.equal((await replays(level, result.plan)).exited, true);
});

test("dropping dominated states changes no verdict", () => {
  const seen = new Set();
  for (const kind of ["decay", "wind"]) for (const health of [2, 6]) for (const mana of [2, 6]) {
    const level = drawnLevel(["#####", "#@..#", "##.##", "#..E#", "#####"], {
      delver: { vitals: { health: pool(health), mana: pool(mana), stamina: pool(3, 1) },
        affinities: [{ kind, expression: "push", stacks: 1, intensity: 1 }] },
      others: [blocker("gate", 2, 2, 4), hazard("trap", 1, 3, kind, { intensity: 1 })],
    });
    const options = { withinTurns: 7, maxCoreTurns: 100_000, nameLimits: false };
    const { status } = check(level, options);
    seen.add(status);
    assert.equal(status, check(level, { ...options, prune: false }).status, `${kind} ${health} ${mana}`);
  }
  assert.deepEqual([...seen].sort(), ["not_winnable", "winnable"], "the cases cover both answers");
});

test("a later, healthier way to the same cell is kept", () => {
  // Found by fuzzing: the first way in is quicker but walks the field, and arrives too weak for what follows.
  const cases = [
    { rows: ["#######", "#@...##", "###.#.#", "#.....#", "#....E#", "#######"],
      vitals: { health: pool(6), mana: pool(0), stamina: pool(5, 1) },
      others: [blocker("gate", 2, 4, 4), hazard("near", 4, 1, "fire"), hazard("far", 4, 3, "decay", { stacks: 1, intensity: 2 })] },
    { rows: ["#######", "#@##..#", "#.....#", "##....#", "#....E#", "#######"],
      vitals: { health: pool(10), mana: pool(0), stamina: pool(5, 1) },
      others: [hazard("near", 5, 1, "decay", { stacks: 1 }), hazard("far", 4, 3, "dark", { stacks: 1, intensity: 3 })] },
  ];
  for (const stacks of [1, 2]) for (const { rows, vitals, others } of cases) for (const health of [4, 5, 6, 8, 10]) {
    const level = drawnLevel(rows, { delver: { vitals: { ...vitals, health: pool(health) } },
      others: others.map((other) => ({ ...other, affinities: other.affinities.map((pair) => ({ ...pair, stacks })) })) });
    const options = { withinTurns: 6, nameLimits: false };
    assert.equal(check(level, options).status, check(level, { ...options, maxCoreTurns: 100_000, prune: false }).status, `${rows[1]} ${stacks} ${health}`);
  }
});

test("a push too dear at full range is equipped at the range the mana allows", async () => {
  const level = drawnLevel(["#######", "#@...E#", "#######"], {
    delver: { vitals: { mana: pool(12) }, affinities: [{ kind: "decay", expression: "push", stacks: 3, intensity: 1 }] },
    others: [blocker("gate", 3, 1, 4)],
  });
  const result = check(level);
  assert.equal(result.status, "winnable");
  assert.ok(result.plan.some(({ kind, params }) => kind === "equip_affinity" && params.stacks < 3));
  assert.equal((await replays(level, result.plan)).exited, true);
});

test("with every slot full, the search says which slot gives way", async () => {
  const pair = (kind, expression) => ({ kind, expression, stacks: 1, intensity: 1 });
  const level = drawnLevel(["######", "#@..E#", "######"], {
    // Core's own pick is the oldest slot; only turns enough for one swap and two casts.
    delver: { affinities: [pair("growth", "push"), pair("fortify", "push"), pair("decay", "push")], affinitySlots: 2,
      activeAffinityKey: "growth:push", equippedAffinityKeys: ["growth:push", "fortify:push"] },
    others: [blocker("gate", 2, 1, 4)],
  });
  const result = check(level, { withinTurns: 6 });
  assert.equal(result.status, "winnable");
  assert.ok(result.plan.some(({ kind, params }) => kind === "equip_affinity" && params.affinityKey === "decay:push"));
  assert.equal((await replays(level, result.plan)).exited, true);
});

test("one limit's search running long does not hide another that binds", () => {
  const result = check(drawnLevel(["########", "#@.....#", "#......#", "#......#", "####.###", "#....E.#", "########"],
    { others: [blocker("gate", 4, 4)] }));
  assert.equal(result.status, "not_winnable");
  assert.ok(result.binding.includes("blockers"), JSON.stringify(result));
});

test("keeping dominated states does not widen what the delver may loot", () => {
  // Breaking the weak earth trap offers its emit; both modes leave it, since a lasting slot makes pools incomparable.
  const level = drawnLevel(["######", "#@..E#", "######"], {
    delver: { vitals: { health: pool(3) }, affinities: [{ kind: "wind", expression: "push", stacks: 1, intensity: 1 }] },
    others: [hazard("weak", 2, 1, "earth", { durability: pool(2) })],
  });
  for (const prune of [true, false]) {
    const plan = check(level, { prune }).plan;
    assert.ok(!plan.some(({ kind }) => kind === "take"));
  }
});

test("a required guarantee refuses every answer but winnable, saying why in one sentence", () => {
  const refusal = (report) => { try { configurator.requireLevelWinnable(report); return null; } catch (error) { return error.message; } };
  assert.equal(refusal({ status: "winnable" }), null);
  assert.equal(refusal({ status: "deferred", reason: "search_bound", detail: "no way out found in 9 core turns" }),
    "this level cannot be shown winnable: no way out found in 9 core turns (a winnable level was required)");
  const lost = { status: "not_winnable", withinTurns: 20 };
  assert.equal(configurator.describeWinnable({ ...lost, anyHorizon: false, binding: ["mana", "blockers"] }),
    "this level is not winnable within 20 turns by the moves searched; what binds: mana, blockers");
  assert.equal(configurator.describeWinnable({ ...lost, anyHorizon: true, binding: ["health", "mana"], bindingTogether: true }),
    "this level is not winnable within 20 turns, or any number, by the moves searched; what binds: health and mana");
  assert.equal(configurator.describeWinnable({ ...lost, anyHorizon: false, binding: [] }),
    "this level is not winnable within 20 turns by the moves searched");
});

// ## TODO: Test Permutations
// - each opposed pair: the delver holding the opposite kind takes doubled field harm and the verdict follows
// - a shrine field (growth, fortify, light) on the way makes a level winnable that the bare walk is not
// - a dormant torch wakes on approach and its field counts from that turn
// - a delver already standing on the exit
// - two delvers: the second is another actor that acts, so the check defers
