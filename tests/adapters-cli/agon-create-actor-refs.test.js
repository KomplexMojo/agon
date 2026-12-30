// #1187: every `agon create` field that names an actor takes the id its spec authored (`guard`) or
// the id the spec is built under (`guard-1`); an id that stands for several actors is refused, and
// so is a strategy naming nobody.
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { mkdtempSync, readFileSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join, resolve } = require("node:path");

const ROOT = resolve(__dirname, "../..");
const CLI = resolve(ROOT, "packages/adapters-cli/src/cli/agon.mjs");
const HERO = "count=1;id=hero;affinity=fire;motivation=user_controlled";
const GUARD = "count=1;id=guard;affinity=water;motivation=defending";

function create(args) {
  const dir = mkdtempSync(join(tmpdir(), "agon-create-refs-"));
  const result = spawnSync(process.execPath, [CLI, "create", "--room", "size=large;count=3", ...args,
    "--seed", "2", "--budget-tokens", "20000", "--created-at", "2026-12-29T00:00:00.000Z", "--out-dir", dir], { cwd: ROOT, encoding: "utf8" });
  const read = (file) => JSON.parse(readFileSync(join(dir, file), "utf8"));
  const json = result.stdout.trim() ? JSON.parse(result.stdout.trim().split("\n").at(-1)) : null;
  return { result, json, read, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

const actor = (state, id) => state.actors.find((entry) => entry.id === id);
const delver = (extra, motivation = "exploring+goal_oriented") => `count=1;id=pal;affinity=earth;motivation=${motivation};${extra}`;

// [field, args naming the actor as `name`, what must hold of the built level]
const FIELDS = [
  ["retinue leader=", (name) => ["--delver", HERO, "--warden", GUARD, "--tactic", `retinue;leader=${name("guard")};size=1`],
    (state) => assert.ok(actor(state, "guard-1_minion_1"))],
  ["boss_room leader=", (name) => ["--delver", HERO, "--warden", GUARD, "--tactic", `boss_room;leader=${name("guard")}`],
    (state) => assert.ok(actor(state, "guard-1"))],
  ["warden leader=", (name) => ["--delver", HERO, "--warden", GUARD,
    "--warden", `count=1;id=pup;affinity=water;motivation=defending;leader=${name("guard")}`],
    (state) => assert.equal(state.leaders["pup-1"], "guard-1")],
  ["escort=", (name) => ["--delver", HERO, "--delver", delver(`escort=${name("hero")}:2`, "escorting")],
    (state) => assert.equal(state.escorts["pal-1"].target, "hero-1")],
  ["strategy goal target", (name) => ["--delver", HERO, "--delver", delver(`strategy=follow:${name("hero")}`)],
    (state) => assert.equal(state.strategies["pal-1"].goals[0].target, "hero-1")],
  ["strategy when.defeated and cast target", (name) => ["--delver", HERO, "--warden", GUARD, "--delver",
    `count=1;id=pal;affinity=earth;affinities=earth:push;motivation=exploring+strategy_focused;strategy=${JSON.stringify({
      goals: [{ kind: "reach", place: "exit" }],
      tactics: [{ when: { defeated: name("guard") }, do: { kind: "cast_affinity", params: { kind: "earth", expression: "push", targetId: name("guard") } } }],
    })}`],
    (state) => {
      const [tactic] = state.strategies["pal-1"].tactics;
      assert.equal(tactic.when.defeated, "guard-1");
      assert.equal(tactic.do.params.targetId, "guard-1");
    }],
  ["--place subject and target", (name) => ["--delver", HERO, "--warden", GUARD,
    "--warden", "count=1;id=pup;affinity=water;motivation=defending",
    "--place", `warden:${name("pup")};near=warden:${name("guard")}:2`],
    (state) => {
      const [a, b] = [actor(state, "pup-1").position, actor(state, "guard-1").position];
      assert.ok(Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)) <= 2);
    }],
  ["--objective actorIds=", (name) => ["--delver", HERO, "--warden", GUARD, "--objective", `kind=defeat;actorIds=${name("guard")}`],
    null],
];

for (const [field, args, check] of FIELDS) {
  for (const [form, name] of [["authored", (id) => id], ["built", (id) => `${id}-1`]]) {
    test(`${field} takes the ${form} id`, () => {
      const run = create(args(name));
      try {
        assert.equal(run.result.status, 0, run.result.stdout + run.result.stderr);
        if (check) check(run.read("initial-state.json"));
        else assert.deepEqual(run.read("sim-config.json").objectives[0].params.actorIds, ["guard-1"]);
      } finally {
        run.cleanup();
      }
    });
  }
}

test("an authored id that stands for several actors is refused, naming them", () => {
  for (const args of [
    ["--tactic", "retinue;leader=guard;size=1"],
    ["--delver", delver("strategy=defeat:guard")],
  ]) {
    const run = create(["--delver", HERO, "--warden", GUARD.replace("count=1", "count=2"), ...args]);
    try {
      assert.notEqual(run.result.status, 0);
      assert.match(run.result.stdout + run.result.stderr, /guard\W+stands for 2 actors; name one of guard-1, guard-2/);
    } finally {
      run.cleanup();
    }
  }
});

test("a strategy naming nobody is refused at create", () => {
  const run = create(["--delver", HERO, "--delver", delver("strategy=follow:nobody")]);
  try {
    assert.notEqual(run.result.status, 0);
    assert.match(run.result.stdout + run.result.stderr, /strategy names[^"]*\W+nobody\W+which is not in this level/);
  } finally {
    run.cleanup();
  }
});

// The issue's follow case: `follow:hero` used to be accepted and then stall with `unknown_target`.
test("a follower told to follow the authored id keeps with its leader", () => {
  const run = create(["--delver", HERO, "--delver", delver("strategy=follow:hero:2")]);
  try {
    assert.equal(run.result.status, 0, run.result.stderr);
    assert.deepEqual(run.read("initial-state.json").strategies["pal-1"].goals, [{ kind: "follow", target: "hero-1", distance: 2 }]);
  } finally {
    run.cleanup();
  }
});

test("a selector such as the attacker is not an unknown actor", () => {
  const strategy = JSON.stringify({ goals: [{ kind: "reach", place: "exit" }],
    tactics: [{ when: { hitByCast: true }, do: { kind: "cast_affinity", params: { kind: "earth", expression: "push", targetId: "attacker" } } }] });
  const run = create(["--delver", `count=1;id=pal;affinity=earth;affinities=earth:push;motivation=exploring+strategy_focused;strategy=${strategy}`]);
  try {
    assert.equal(run.result.status, 0, run.result.stdout + run.result.stderr);
    assert.equal(run.json.strategyReport, undefined);
  } finally {
    run.cleanup();
  }
});

// ## TODO: Test Permutations
// - a --place ordinal (warden:1) still names the first warden
// - a delver with minions= still leads them
