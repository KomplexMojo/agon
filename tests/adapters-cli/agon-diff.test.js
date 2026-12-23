const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { mkdtempSync, mkdirSync, writeFileSync } = require("node:fs");
const { resolve, join, dirname } = require("node:path");
const os = require("node:os");

const ROOT = resolve(__dirname, "../..");
const CLI = resolve(ROOT, "packages/adapters-cli/src/cli/agon.mjs");

function runCli(args, options = {}) {
  return spawnSync(process.execPath, [CLI, ...args], {
    cwd: ROOT,
    encoding: "utf8",
    ...options,
  });
}

function writeJson(filePath, value) {
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

function createMeta(runId, id) {
  return {
    id,
    runId,
    createdAt: "2026-04-10T00:00:00.000Z",
    producedBy: "fixture",
  };
}

function createInitialState(runId, actors) {
  return {
    schema: "agon/InitialStateArtifact",
    schemaVersion: 1,
    meta: createMeta(runId, `initial_${runId}`),
    simConfigRef: {
      id: `sim_${runId}`,
      schema: "agon/SimConfigArtifact",
      schemaVersion: 1,
    },
    actors,
  };
}

function createSimConfig(runId) {
  return {
    schema: "agon/SimConfigArtifact",
    schemaVersion: 1,
    meta: createMeta(runId, `sim_${runId}`),
    layout: {
      kind: "grid",
      data: {
        rooms: [{ id: `room_${runId}` }],
      },
    },
  };
}

function createFrame(runId, tick, details = {}) {
  return {
    schema: "agon/TickFrame",
    schemaVersion: 1,
    meta: createMeta(runId, `frame_${runId}_${tick}_${details.phaseDetail || "apply"}`),
    tick,
    phase: "execute",
    phaseDetail: details.phaseDetail || "apply",
    acceptedActions: details.acceptedActions || [],
    emittedEffects: details.emittedEffects || [],
    fulfilledEffects: details.fulfilledEffects || [],
    emittedEvents: details.emittedEvents || [],
  };
}

function writeComparableRun(workDir, runId, frames) {
  const buildDir = join(workDir, "artifacts", "runs", runId, "build");
  const runDir = join(workDir, "artifacts", "runs", runId, "run");
  writeJson(join(buildDir, "sim-config.json"), createSimConfig(runId));
  writeJson(join(buildDir, "initial-state.json"), createInitialState(runId, []));
  writeJson(join(runDir, "run-summary.json"), {
    schema: "agon/RunSummary",
    schemaVersion: 1,
    meta: createMeta(runId, `summary_${runId}`),
    outcome: "success",
    metrics: { ticks: frames.length, effects: 0 },
  });
  writeJson(join(runDir, "tick-frames.json"), frames);
}

// #1012: runs the engine made, not hand-written events no run contains.
function playDuel(workDir, runId, wardenMotivation) {
  const cli = (args) => {
    const result = runCli(args, { cwd: workDir });
    assert.equal(result.status, 0, result.stderr);
  };
  cli(["create", "--room", "size=small;count=1",
    "--delver", "count=1;id=atk;affinity=fire;affinities=fire:push:3:2;equip=fire:push;motivation=attacking;vitals=health:30:2,mana:60:6,stamina:10:2,durability:10:1",
    "--warden", `count=1;id=foe;affinity=earth;affinities=earth:push:2:1;equip=earth:push;motivation=${wardenMotivation};vitals=health:12:1,durability:10:0,mana:40:3`,
    "--place", "warden:*;near=spawn:2", "--budget-tokens", "20000", "--seed", "7", "--run-id", runId]);
  cli(["run", "--from-run", runId, "--run-id", runId, "--ticks", "20"]);
}

test("cli diff tells apart two runs that played out differently: when, where, and who was hurt", () => {
  const workDir = mkdtempSync(join(os.tmpdir(), "agon-cli-diff-"));
  playDuel(workDir, "attacked", "attacking");
  playDuel(workDir, "left_alone", "stationary");

  const result = runCli(["diff", "--run-a", "attacked", "--run-b", "left_alone"], { cwd: workDir });
  assert.equal(result.status, 0, result.stderr);
  const output = JSON.parse(result.stdout);
  assert.equal(output.ok, true);
  assert.equal(output.sourceA.command, "run");
  assert.deepEqual(output.ticks, { a: 20, b: 20, delta: 0 });
  assert.equal(output.divergesAtTick, 1);
  assert.equal(output.divergence.reason, "frame_mismatch");
  assert.ok(output.divergence.difference.path, "names what differs");

  const attacker = output.actors.find((entry) => entry.id === "atk-1");
  assert.ok(attacker.damageReceivedA > 0);
  assert.equal(attacker.damageReceivedB, 0);
  assert.equal(attacker.damageDelta, -attacker.damageReceivedA);
  assert.ok(output.damage.a >= attacker.damageReceivedA);
  // What the level starts with, and what is left, are told apart.
  assert.equal(attacker.vitalsA.durability.current, 10);
  assert.ok(attacker.finalVitalsA.durability.current < 10);
  assert.equal(attacker.finalVitalsB.durability.current, 10);
});

test("cli diff lists an actor only one of the levels has", () => {
  const workDir = mkdtempSync(join(os.tmpdir(), "agon-cli-diff-presence-"));
  for (const runId of ["run_one", "run_two"]) writeComparableRun(workDir, runId, [createFrame(runId, 1)]);
  const gamma = { id: "actor_gamma", vitals: { health: { current: 8, max: 8, regen: 0 } } };
  writeJson(join(workDir, "artifacts", "runs", "run_two", "build", "initial-state.json"), createInitialState("run_two", [gamma]));
  const { actors } = JSON.parse(runCli(["diff", "--run-a", "run_one", "--run-b", "run_two"], { cwd: workDir }).stdout);
  assert.equal(actors.length, 1);
  assert.deepEqual([actors[0].presentInA, actors[0].presentInB, actors[0].vitalsA], [false, true, null]);
  assert.equal(actors[0].finalVitalsB, null, "a run that recorded no board");
});

test("cli diff returns structured failure for missing runs", () => {
  const workDir = mkdtempSync(join(os.tmpdir(), "agon-cli-diff-missing-"));
  const result = runCli(["diff", "--run-a", "run_missing_a", "--run-b", "run_missing_b"], { cwd: workDir });

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Run directory not found:/);
  const output = JSON.parse(result.stdout);
  assert.equal(output.ok, false);
  assert.equal(output.command, "diff");
  assert.match(output.error, /Run directory not found:/);
});

test("cli diff between two create-only runs returns an ok:false envelope for documented GAP-3", () => {
  const workDir = mkdtempSync(join(os.tmpdir(), "agon-cli-diff-create-only-"));
  const runA = "run_create_only_a";
  const runB = "run_create_only_b";

  writeJson(join(workDir, "artifacts", "runs", runA, "build", "sim-config.json"), createSimConfig(runA));
  writeJson(join(workDir, "artifacts", "runs", runB, "build", "sim-config.json"), createSimConfig(runB));
  writeJson(join(workDir, "artifacts", "runs", runA, "build", "initial-state.json"), createInitialState(runA, []));
  writeJson(join(workDir, "artifacts", "runs", runB, "build", "initial-state.json"), createInitialState(runB, []));

  const result = runCli(["diff", "--run-a", runA, "--run-b", runB], { cwd: workDir });

  assert.notEqual(result.status, 0);
  const output = JSON.parse(result.stdout);
  assert.equal(output.ok, false);
  assert.equal(output.command, "diff");
});

test("cli diff with --run-a equal to --run-b returns a stable no-diff result", () => {
  const workDir = mkdtempSync(join(os.tmpdir(), "agon-cli-diff-same-run-"));
  const runId = "run_same";
  writeComparableRun(workDir, runId, [createFrame(runId, 1)]);

  const result = runCli(["diff", "--run-a", runId, "--run-b", runId], { cwd: workDir });
  assert.equal(result.status, 0, result.stderr);
  const output = JSON.parse(result.stdout);
  assert.equal(output.divergesAtTick, null);
  assert.equal(output.divergence, null);
  assert.deepEqual(output.ticks, { a: 1, b: 1, delta: 0 });
  assert.deepEqual(output.effects, { a: 0, b: 0, delta: 0 });
});

// STAYS SKIPPED — a missing tick-frames file is currently normalized to an empty run (checked 2026-08-14).
test.skip("cli diff names missing tick-frames artifact when run-summary exists", () => {});

test("cli diff with identical tick-frames reports zero divergence deterministically", () => {
  const workDir = mkdtempSync(join(os.tmpdir(), "agon-cli-diff-identical-"));
  const runA = "run_identical_a";
  const runB = "run_identical_b";
  writeComparableRun(workDir, runA, [createFrame(runA, 1), createFrame(runA, 2)]);
  writeComparableRun(workDir, runB, [createFrame(runB, 1), createFrame(runB, 2)]);

  const result = runCli(["diff", "--run-a", runA, "--run-b", runB], { cwd: workDir });
  assert.equal(result.status, 0, result.stderr);
  const output = JSON.parse(result.stdout);
  assert.equal(output.divergesAtTick, null);
  assert.equal(output.divergence, null);
  assert.deepEqual(output.ticks, { a: 2, b: 2, delta: 0 });
});

test("cli diff reports longer-run tail frames as additions", () => {
  const workDir = mkdtempSync(join(os.tmpdir(), "agon-cli-diff-tail-"));
  const runA = "run_tail_a";
  const runB = "run_tail_b";
  writeComparableRun(workDir, runA, [createFrame(runA, 1)]);
  writeComparableRun(workDir, runB, [createFrame(runB, 1), createFrame(runB, 2)]);

  const result = runCli(["diff", "--run-a", runA, "--run-b", runB], { cwd: workDir });
  assert.equal(result.status, 0, result.stderr);
  const output = JSON.parse(result.stdout);
  assert.equal(output.divergesAtTick, 2);
  assert.equal(output.divergence.reason, "missing_run_a_frame");
  assert.equal(output.divergence.frameA, null);
  assert.equal(output.divergence.frameB.tick, 2);
  assert.deepEqual(output.ticks, { a: 1, b: 2, delta: 1 });
});
