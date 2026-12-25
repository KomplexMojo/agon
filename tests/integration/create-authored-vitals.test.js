// #371: `agon create` keeps the vitals an author wrote. The movement and cast floors fill only
// what was left unset (a stamina regen or mana max of 0); a value the author set stands, even
// when it means resting longer between steps or never affording a cast. A floor that still has
// to raise a value someone set (a pool too small for one step, the viability floor) does so in
// the open: the create result lists it under vitalsReport.

const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { mkdtempSync, readFileSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join, resolve } = require("node:path");

const ROOT = resolve(__dirname, "../..");
const AGON_CLI = join(ROOT, "packages/adapters-cli/src/cli/agon.mjs");

function create(args) {
  const outDir = mkdtempSync(join(tmpdir(), "agon-vitals-"));
  try {
    const result = spawnSync(process.execPath, [
      AGON_CLI, "create", "--room", "size=small;count=1", ...args,
      "--out-dir", outDir, "--run-id", "vitals_probe", "--created-at", "2026-10-18T00:00:00.000Z",
    ], { cwd: ROOT, encoding: "utf8" });
    assert.equal(result.status, 0, `${result.stderr}${result.stdout}`);
    const initialState = JSON.parse(readFileSync(join(outDir, "initial-state.json"), "utf8"));
    return {
      summary: JSON.parse(result.stdout.trim().split("\n").pop()),
      vitals: Object.fromEntries(initialState.actors.map((actor) => [actor.id, actor.vitals])),
    };
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
}

test("an authored stamina regen below one move's cost is kept, for delvers and wardens alike", () => {
  const { vitals, summary } = create([
    "--delver", "count=1;id=a;affinity=wind;motivation=exploring;vitals=health:30:2,mana:30:3,stamina:10:1,durability:10:1",
    "--warden", "count=1;id=w;affinity=earth;motivation=patrolling;vitals=health:30:2,mana:30:3,stamina:10:1,durability:10:1",
  ]);
  assert.deepEqual(vitals["a-1"].stamina, { current: 10, max: 10, regen: 1 });
  assert.deepEqual(vitals["w-1"].stamina, { current: 10, max: 10, regen: 1 });
  assert.equal(summary.vitalsReport, undefined, "nothing set was changed, so nothing is reported");
});

// #333: a starting `current` below max is kept for every vital, not only health.
test("a delver's authored starting current is kept for all four vitals", () => {
  const { vitals, summary } = create([
    "--delver", "count=1;id=hero;motivation=user_controlled;vitals=health:12:20:1,mana:12:20:1,stamina:12:20:1,durability:12:20:1",
  ]);
  for (const key of ["health", "mana", "stamina", "durability"]) {
    assert.deepEqual(vitals["hero-1"][key], { current: 12, max: 20, regen: 1 }, key);
  }
  assert.equal(summary.vitalsReport, undefined);
});

test("an authored mana pool smaller than one cast is kept, and the cast it can never make is reported (#732)", () => {
  const { vitals, summary } = create([
    "--delver", "count=1;id=a;affinity=fire;affinities=fire:push:6:2;equip=fire:push;motivation=exploring;vitals=health:30:2,mana:30:3,stamina:10:2,durability:10:1",
  ]);
  assert.deepEqual(vitals["a-1"].mana, { current: 30, max: 30, regen: 3 });
  assert.deepEqual(summary.unaffordableCasts, [{ actorId: "a-1", affinity: "fire:push", range: 6, intensity: 2, mana: 168, manaMax: 30 }]);
});

test("an actor whose casts fit its pool reports no unaffordable cast", () => {
  const { summary } = create([
    "--delver", "count=1;id=a;affinity=fire;affinities=fire:push:2:1;equip=fire:push;motivation=exploring;vitals=health:30:2,mana:30:3,stamina:10:2,durability:10:1",
  ]);
  assert.equal(summary.unaffordableCasts, undefined);
});

test("vitals left unset still get the movement and cast floors", () => {
  const { vitals } = create([
    "--warden", "count=1;id=w;affinity=fire;affinities=fire:push:6:2;equip=fire:push;motivation=patrolling",
  ]);
  assert.deepEqual(vitals["w-1"].stamina, { current: 2, max: 2, regen: 2 });
  assert.ok(vitals["w-1"].mana.max > 30, JSON.stringify(vitals["w-1"].mana));
});

// #918: the MCP argv builder writes an omitted regen as 0, so `{ stamina: { max: 80 } }` reaches
// create as `stamina:80:0`. A pool that covers a step with regen left 0 is an unset regen: the
// movement floor fills it (#371) rather than refusing the call.
test("a mover's stamina pool with regen left at 0 gets the movement floor instead of a refusal", () => {
  const { vitals } = create([
    "--delver", "count=1;id=a;motivation=attacking;vitals=health:100:0,mana:0:0,stamina:80:0,durability:10:0",
  ]);
  assert.equal(vitals["a-1"].stamina.max, 80);
  assert.ok(vitals["a-1"].stamina.regen >= 1, JSON.stringify(vitals["a-1"].stamina));
});

// #920: a vitals spec that names no stamina at all is an unset stamina, not an explicit zero pool.
// The movement floor gives the mover a pool and regen instead of refusing the whole request.
test("a mover whose vitals spec has no stamina gets the movement floor instead of a refusal", () => {
  const { vitals } = create([
    "--delver", "count=1;id=a;motivation=attacking;vitals=health:100:0,durability:10:0",
  ]);
  assert.ok(vitals["a-1"].stamina.max >= 2, JSON.stringify(vitals["a-1"].stamina));
  assert.ok(vitals["a-1"].stamina.regen >= 1, JSON.stringify(vitals["a-1"].stamina));
});

test("a delver pool too small for one step is refused with the reason", () => {
  const outDir = mkdtempSync(join(tmpdir(), "agon-vitals-"));
  try {
    const result = spawnSync(process.execPath, [
      AGON_CLI, "create", "--room", "size=small;count=1", "--out-dir", outDir,
      "--delver", "count=1;id=a;affinity=wind;motivation=exploring;vitals=health:30:2,mana:30:3,stamina:1:1,durability:10:1",
    ], { cwd: ROOT, encoding: "utf8" });
    assert.notEqual(result.status, 0);
    assert.match(`${result.stderr}${result.stdout}`, /movement requires stamina\.max >= 2/);
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
});

test("an authored regen of 0 is raised in the open, one row for each vital (#1018)", () => {
  const { vitals, summary } = create(["--budget-tokens", "20000",
    "--delver", "count=1;id=hero;affinity=fire;motivation=stationary;vitals=health:20:0,mana:30:0,durability:12:0,stamina:9:0",
  ]);
  assert.deepEqual(["health", "mana", "durability", "stamina"].map((key) => vitals["hero-1"][key].regen), [1, 1, 1, 0]);
  assert.deepEqual(summary.vitalsReport.map(({ actorId, vital, field, set, built }) => [actorId, vital, field, set, built]).sort(), [
    ["hero-1", "durability", "regen", 0, 1], ["hero-1", "health", "regen", 0, 1], ["hero-1", "mana", "regen", 0, 1],
  ]);
  const unwritten = create(["--budget-tokens", "20000", "--delver", "count=1;id=hero;affinity=fire;motivation=attacking"]);
  assert.equal(unwritten.summary.vitalsReport, undefined, "an actor authored with no vitals reports nothing (#939)");
});

// #1173: an enemy may have no healing. The Allocator prices none, and a regen left out is still filled.
test("a warden's written health and durability regen of 0 is kept and costs nothing", () => {
  const build = (health, durability) => create(["--budget-tokens", "20000",
    "--warden", `count=1;id=w;affinity=wind;motivation=stationary;vitals=health:${health},mana:30:3,stamina:10:1,durability:${durability}`]);
  const none = build("20:0", "12:0");
  assert.deepEqual([none.vitals["w-1"].health.regen, none.vitals["w-1"].durability.regen], [0, 0]);
  assert.equal(none.summary.vitalsReport, undefined);
  const some = build("20:1", "12:1");
  assert.equal(some.summary.cost.totalSpend - none.summary.cost.totalSpend, 2, "1 token for each regen of 1");
  const left = build("20:", "12:");
  assert.deepEqual([left.vitals["w-1"].health.regen, left.vitals["w-1"].durability.regen], [1, 1]);
  assert.equal(left.summary.vitalsReport, undefined, "nothing written was changed");
});

test("a set value the viability floor raises is reported, never changed silently", () => {
  const { vitals, summary } = create([
    "--warden", "count=1;id=w;affinity=wind;motivation=patrolling;vitals=health:5:1,mana:30:3,stamina:10:1,durability:10:1",
  ]);
  assert.equal(vitals["w-1"].health.max, 10);
  assert.deepEqual(summary.vitalsReport, [
    { actorId: "w-1", vital: "health", field: "max", set: 5, built: 10, floor: "viability" },
  ]);
});

// ## TODO: Test Permutations
// - a warden whose authored mana max is 0 with an affinity gets the cast floor
// - an authored stamina regen of 0 on a mover is filled to one move's cost
// - configure reports vitalsReport the same way create does
// - the MCP agon_create result carries vitalsReport
