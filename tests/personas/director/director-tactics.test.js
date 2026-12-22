/**
 * #396 — the Director owns the tactic list a plan carries: `ambush`, `retinue`, ...
 * It reads the authored form, refuses an unknown tactic with a reason, and puts the list
 * in the plan (`directives.tactics`) and the BuildSpec (`plan.hints.tactics`). The
 * Configurator compiles tactics in later steps; this only carries them through.
 */
const assert = require("node:assert/strict");

const CREATED_AT = "2026-10-18T00:00:00.000Z";

async function load() {
  return import("../../../packages/runtime/src/personas/director/controller.js");
}

test("a tactic spec reads as { tactic, params }, numbers kept as numbers", async () => {
  const { createDirectorPersona } = await load();
  const director = createDirectorPersona({ clock: () => CREATED_AT });
  assert.deepEqual(director.parseTactic("ambush;guards=2;room=r1"),
    { tactic: "ambush", params: { guards: 2, room: "r1" } });
  assert.deepEqual(director.parseTactic(" retinue "), { tactic: "retinue" });
});

test("an unknown tactic, an empty one or a bad param is refused with a reason", async () => {
  const { createDirectorPersona, PLAN_TACTIC_IDS } = await load();
  const director = createDirectorPersona({ clock: () => CREATED_AT });
  assert.deepEqual([...PLAN_TACTIC_IDS], ["ambush", "retinue", "minefield", "shrine", "torch", "boss_room", "maze"]);
  assert.throws(() => director.parseTactic("flank"), /unknown tactic "flank".*ambush, retinue, minefield, shrine, torch, boss_room, maze/);
  assert.throws(() => director.parseTactic(""), /tactic/);
  assert.throws(() => director.parseTactic("ambush;guards"), /guards.*key=value/);
  assert.throws(() => director.normalizeTactics([{ tactic: "ambush", params: { guards: [2] } }]), /guards/);
  assert.throws(() => director.normalizeTactics({ tactic: "ambush" }), /list/);
});

test("normalizeTactics accepts strings and objects alike, in order", async () => {
  const { createDirectorPersona } = await load();
  const director = createDirectorPersona({ clock: () => CREATED_AT });
  assert.deepEqual(director.normalizeTactics(["retinue;size=3", { tactic: "ambush", params: { guards: 1 } }]),
    [{ tactic: "retinue", params: { size: 3 } }, { tactic: "ambush", params: { guards: 1 } }]);
  assert.deepEqual(director.normalizeTactics(undefined), []);
});

test("the plan carries the tactics as directives, and the BuildSpec as plan hints", async () => {
  const { createDirectorPersona } = await load();
  const director = createDirectorPersona({ clock: () => CREATED_AT });
  const tactics = director.normalizeTactics(["ambush;guards=2"]);
  const { planArtifact } = director.beginBuild({
    schema: "agon/IntentEnvelope", schemaVersion: 1,
    meta: { id: "intent_t", runId: "run_t", createdAt: CREATED_AT, producedBy: "cli" },
    source: "cli-create", intent: { goal: "tactics", hints: { tactics } },
  }, { runId: "run_t" });
  assert.deepEqual(planArtifact.directives.tactics, tactics);
  const built = director.assembleBuildSpec({ summary: { goal: "tactics", tactics }, runId: "run_t", createdAt: CREATED_AT, source: "cli-create" });
  assert.equal(built.ok, true, built.errors?.join("; "));
  assert.deepEqual(built.spec.plan.hints.tactics, tactics);
});

test("a tactic that adds things of its own names the budget pool it spends from (#418)", async () => {
  const { createDirectorPersona } = await load();
  const director = createDirectorPersona({ clock: () => CREATED_AT });
  assert.deepEqual(director.tacticBudgetPools([{ tactic: "minefield" }, { tactic: "ambush" }, { tactic: "minefield" }]), ["hazards"]);
  assert.deepEqual(director.tacticBudgetPools([{ tactic: "ambush" }, { tactic: "retinue" }]), []);
  // #486: a shrine adds hazards of its own too.
  assert.deepEqual(director.tacticBudgetPools([{ tactic: "shrine" }]), ["hazards"]);
  assert.deepEqual(director.tacticBudgetPools(undefined), []);
});

test("a BuildSpec without tactics carries no tactic field", async () => {
  const { createDirectorPersona } = await load();
  const director = createDirectorPersona({ clock: () => CREATED_AT });
  director.beginBuild({
    schema: "agon/IntentEnvelope", schemaVersion: 1,
    meta: { id: "intent_n", runId: "run_n", createdAt: CREATED_AT, producedBy: "cli" },
    source: "cli-create", intent: { goal: "none" },
  }, { runId: "run_n" });
  const built = director.assembleBuildSpec({ summary: { goal: "none" }, runId: "run_n", createdAt: CREATED_AT, source: "cli-create" });
  assert.equal("tactics" in built.spec.plan.hints, false);
});

test("a seeded mix has a boss room some of the time, only with a warden to spare (#983)", async () => {
  const { pickSeededTactics, tacticBudgetPools } = await import("../../../packages/runtime/src/personas/director/tactics.js");
  const boss = (counts) => Array.from({ length: 400 }, (_, seed) => pickSeededTactics(seed, counts))
    .filter((tactics) => tactics.some((entry) => entry.tactic === "boss_room"));
  const mixes = boss({ wardens: 3, resources: 2 });
  assert.ok(mixes.length > 40 && mixes.length < 160, `${mixes.length} of 400`);
  for (const mix of mixes) {
    assert.ok(!mix.some((entry) => entry.tactic === "retinue"), "one warden with minions a mix, so the search stays quick");
    assert.ok((mix.find((entry) => entry.tactic === "ambush")?.params.guards ?? 0) < 3, JSON.stringify(mix));
  }
  assert.equal(boss({ wardens: 0, resources: 2 }).length, 0);
  assert.ok(boss({ wardens: 1, resources: 2 }).every((mix) => !mix.some((entry) => entry.tactic === "ambush")), "a lone warden is not both guard and boss");
  assert.deepEqual(tacticBudgetPools([{ tactic: "boss_room", params: { minions: 2 } }]), []);
  assert.deepEqual(tacticBudgetPools([{ tactic: "boss_room", params: { hazards: 1 } }]), ["hazards"]);
});

// ## TODO: Test Permutations
// - params with negative and decimal numbers keep their sign and fraction
// - a duplicate tactic id is kept twice, in order
// - an object tactic with an unknown id is refused like the string form

// #401: `--tactic auto` — the Director picks a seeded mix from the catalogue.
test("pickSeededTactics: same seed, same plan; picks fit the level's wardens and resources", async () => {
  const { createDirectorPersona } = await load();
  const director = createDirectorPersona({ clock: () => CREATED_AT });
  const counts = { wardens: 3, resources: 2 };
  for (let seed = 0; seed < 50; seed += 1) {
    const plan = director.pickSeededTactics(seed, counts);
    assert.deepEqual(director.pickSeededTactics(seed, counts), plan);
    assert.ok(plan.length >= 1);
    // An ordinary tactic list: it normalizes to itself, in catalogue order.
    assert.deepEqual(director.normalizeTactics(plan), plan);
    const ids = plan.map((entry) => entry.tactic);
    assert.deepEqual(ids, ["ambush", "retinue", "minefield", "shrine", "torch", "boss_room"].filter((id) => ids.includes(id)));
    const shrine = plan.find((entry) => entry.tactic === "shrine");
    if (shrine) assert.ok([1, 2].includes(shrine.params.count), JSON.stringify(shrine));
  }
  // #531: shrines are a full candidate, so some seeds pick one.
  assert.ok(Array.from({ length: 50 }, (_, seed) => director.pickSeededTactics(seed, counts))
    .some((plan) => plan.some((entry) => entry.tactic === "shrine")), "some seed picks a shrine");
  // No warden: only the minefield and the shrine fit, which bring their own hazards. A warden
  // but no resource: no ambush.
  for (let seed = 0; seed < 20; seed += 1) {
    const unguarded = director.pickSeededTactics(seed, { wardens: 0, resources: 3 }).map((e) => e.tactic);
    assert.ok(unguarded.length >= 1 && unguarded.every((id) => ["minefield", "shrine"].includes(id)), unguarded.join(","));
    assert.ok(!director.pickSeededTactics(seed, { wardens: 2, resources: 0 }).some((e) => e.tactic === "ambush"));
    // One warden can't both lead a retinue and guard an ambush.
    const one = director.pickSeededTactics(seed, { wardens: 1, resources: 1 }).map((e) => e.tactic);
    assert.ok(!(one.includes("ambush") && one.includes("retinue")), one.join(","));
  }
  assert.throws(() => director.pickSeededTactics(-1, counts), /seed/);
});

test("pickSeededTactics: different seeds usually give different plans", async () => {
  const { createDirectorPersona } = await load();
  const director = createDirectorPersona({ clock: () => CREATED_AT });
  const plans = new Set();
  for (let seed = 0; seed < 100; seed += 1) plans.add(JSON.stringify(director.pickSeededTactics(seed, { wardens: 3, resources: 2 })));
  assert.ok(plans.size >= 25, `only ${plans.size} distinct plans over 100 seeds`);
});

// #651: pickSeededTactics grows the picked sizes toward the pools, from quotes the host hands in.
test("pickSeededTactics with sizing: the mix is the seed's, sizes grow to what the pools afford and stop", async () => {
  const { createDirectorPersona } = await load();
  const director = createDirectorPersona({ clock: () => CREATED_AT });
  const counts = { wardens: 3, resources: 2 };
  let grown = 0;
  for (let seed = 0; seed < 40; seed += 1) {
    const plain = director.pickSeededTactics(seed, counts);
    const sized = director.pickSeededTactics(seed, counts, { hazards: { room: 600, unit: 50 }, wardens: { room: 900, unit: 100 } });
    assert.deepEqual(sized.map((entry) => entry.tactic), plain.map((entry) => entry.tactic), "the mix does not change");
    const count = (list, names, param) => list.filter((e) => names.includes(e.tactic)).reduce((sum, e) => sum + e.params[param], 0);
    const hazards = (list) => count(list, ["minefield"], "hazards") + count(list, ["shrine"], "count");
    assert.ok(hazards(sized) * 50 <= 600 && count(sized, ["retinue"], "size") * 100 <= 900, "never past the room");
    for (const entry of sized) {
      const before = plain.find((e) => e.tactic === entry.tactic);
      const [param] = Object.keys(before.params).filter((k) => k !== "guards");
      if (param) assert.ok(entry.params[param] >= before.params[param], "sizes only grow");
    }
    if (plain.some((e) => e.tactic === "retinue")) {
      assert.ok(count(sized, ["retinue"], "size") >= count(plain, ["retinue"], "size"));
      if (count(sized, ["retinue"], "size") > count(plain, ["retinue"], "size")) grown += 1;
    }
  }
  assert.ok(grown > 0, "a retinue grew on some seed");
  const none = director.pickSeededTactics(7, counts, { hazards: { room: 0, unit: 50 }, wardens: { room: -5, unit: 100 } });
  assert.deepEqual(none, director.pickSeededTactics(7, counts), "no room, no growth");
});
