// #931: `agon harness` drives a design-time session across separate calls, and `run` drives the
// agent loop with a recorded model. Each call is a fresh process: state lives in the session file.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, test } from "vitest";

const ROOT = resolve(import.meta.dirname, "../..");
const CLI = resolve(ROOT, "packages/adapters-cli/src/cli/agon.mjs");
const WORK = mkdtempSync(join(tmpdir(), "agon-harness-"));
afterAll(() => rmSync(WORK, { recursive: true, force: true }));

function agon(...args) {
  const result = spawnSync(process.execPath, [CLI, "harness", ...args], {
    cwd: WORK, encoding: "utf8",
    env: { ...process.env, AGON_HARNESS_SESSIONS_DIR: join(WORK, "sessions"), AGON_LLM_LIVE: "" },
  });
  if (result.status !== 0) throw new Error(`agon harness ${args[0]} failed: ${result.stderr}`);
  return JSON.parse(result.stdout.trim().split("\n").at(-1));
}

const ARGS = JSON.stringify({ room: [{ size: "small", count: 1 }], delver: [{ count: 1, id: "hero", motivation: "user_controlled" }], budgetTokens: 600 });

test("observe, propose, validate, commit across calls, then the level is on disk", () => {
  const session = ["--session", "verbs", "--created-at", "2026-12-21T00:00:00.000Z"];
  assert.equal(agon("observe", ...session).observation.level, null);
  const { change } = agon("propose", ...session, "--args", ARGS);
  assert.equal(change.meta.producedBy, "orchestrator");
  const { verdict } = agon("validate", ...session, "--change-id", change.changeId);
  assert.equal(verdict.valid, true);
  const committed = agon("commit", ...session, "--change-id", change.changeId, "--verdict-id", verdict.meta.id);
  assert.equal(committed.receipt.meta.producedBy, "allocator");
  assert.ok(existsSync(join(committed.outDir, "sim-config.json")) || existsSync(join(committed.outDir, "spec.json")));
  assert.equal(agon("observe", ...session).observation.stateId, committed.receipt.stateId);
  // A second commit of the same verdict is stale: the level changed.
  assert.equal(agon("commit", ...session, "--change-id", change.changeId, "--verdict-id", verdict.meta.id).refused.code, "stale");
  assert.equal(agon("end", ...session).ended, true);
});

test("run with a recorded model builds one level and logs the model", () => {
  const out = agon("run", "--session", "agent", "--request", "One small room with a hero.", "--fixture", resolve(ROOT, "tests/fixtures/harness/recorded-replies-v1-one-room.json"));
  assert.equal(out.stopReason, "success");
  assert.equal(out.firstSuccessTurn, 1);
  assert.equal(out.log.provider, "recorded");
  assert.equal(out.roundLog.length, 3);
  assert.ok(out.levelRunId);
});

test("run refuses a live model without AGON_LLM_LIVE", () => {
  const result = spawnSync(process.execPath, [CLI, "harness", "run", "--session", "live", "--request", "x", "--provider", "ollama", "--model", "m"], {
    cwd: WORK, encoding: "utf8", env: { ...process.env, AGON_HARNESS_SESSIONS_DIR: join(WORK, "sessions"), AGON_LLM_LIVE: "" },
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr + result.stdout, /AGON_LLM_LIVE=1/);
});

// #935: a denied run is saved as a regression scenario, and replayed later with no model.
test("run --export saves a denied run, and replay says whether the failure still happens", () => {
  const file = join(WORK, "scenarios", "denied.json");
  const out = agon("run", "--session", "denied", "--created-at", "2026-12-21T00:00:00.000Z", "--request", "One small room with a hero.",
    "--fixture", resolve(ROOT, "tests/fixtures/harness/recorded-replies-v1-denied-then-built.json"), "--export", file);
  assert.equal(out.firstSuccessTurn, 2);
  assert.equal(out.scenario.path, file);
  assert.ok(out.scenario.reasons.includes("refused"));
  const replay = agon("replay", "--scenario", file);
  assert.equal(replay.status, "reproduced");
  assert.deepEqual(replay.actual.outcomes, ["refused", "committed"]);
  assert.equal(replay.scenarioId, out.scenario.scenarioId);
});

test("run --export writes nothing for a run that passed first time", () => {
  const file = join(WORK, "scenarios", "clean.json");
  const out = agon("run", "--session", "clean", "--request", "One small room with a hero.",
    "--fixture", resolve(ROOT, "tests/fixtures/harness/recorded-replies-v1-one-room.json"), "--export", file);
  assert.match(out.scenario.skipped, /first attempt/);
  assert.equal(existsSync(file), false);
});
