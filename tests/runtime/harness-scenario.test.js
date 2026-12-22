// #935: a failed or denied harness run exports as a replayable scenario; a replay calls no model.
import assert from "node:assert/strict";
import { test } from "vitest";

import { authorLevel } from "../../packages/runtime/src/commands/author-level.js";
import { exportHarnessScenario, replayHarnessScenario } from "../../packages/runtime/src/commands/harness-scenario.js";
import { runHarnessAgent } from "../../packages/runtime/src/commands/harness-host.js";
import { createHarnessSession } from "../../packages/runtime/src/runner/harness-session.js";
import { validateHarnessScenario } from "../../packages/runtime/src/contracts/harness.js";
import { createRecordedHarnessProvider, defaultHarnessTools } from "../../packages/adapters-cli/src/adapters/harness/index.js";

const CREATED_AT = "2026-12-21T00:00:00.000Z";
const GOOD = { room: ["size=small;count=1"], delver: ["count=1;id=hero;motivation=user_controlled"], budgetTokens: 600 };
const BAD = { room: ["size=small;count=1"], delver: ["count=1;id=hero;motivation=user_controlled"], budgetTokens: 1 };

function author(refuseAll = false) {
  return async (args, { runId, createdAt }) => {
    if (refuseAll) return { ok: false, errors: ["the engine refused every build"] };
    const argv = [];
    for (const room of args.room || []) argv.push("--room", room);
    for (const delver of args.delver || []) argv.push("--delver", delver);
    if (args.budgetTokens !== undefined) argv.push("--budget-tokens", String(args.budgetTokens));
    try {
      const { buildResult } = await authorLevel([...argv, "--run-id", runId, "--created-at", createdAt]);
      return {
        ok: true,
        budgetReceipt: buildResult.budgetReceipt,
        level: { simConfig: buildResult.simConfig, initialState: buildResult.initialState },
        summary: `total cost ${buildResult.budgetReceipt.totalCost} tokens`,
      };
    } catch (error) {
      return { ok: false, errors: [error.message] };
    }
  };
}

const call = (args, id) => ({ message: { content: "", toolCalls: [{ id, name: "agon_create", arguments: JSON.stringify(args) }] }, usage: { totalTokens: 10 } });
const done = { message: { content: "DONE", toolCalls: [] }, usage: { totalTokens: 1 } };

async function run(replies, { refuseAll = false } = {}) {
  const tools = defaultHarnessTools();
  const session = createHarnessSession({ author: author(refuseAll), runId: "h5", createdAt: CREATED_AT });
  const provider = createRecordedHarnessProvider({ replies, model: "fake-model" });
  const result = await runHarnessAgent({ provider, session, tools, request: "a small room with one hero", now: () => 0,
    // The counted turns and final check these scenarios are recorded under.
    policy: { finalCheck: true, invalidCommitUsesTurn: true } });
  return { result, tools };
}

test("a run that passes on its first attempt is not exported", async () => {
  const { result, tools } = await run([call(GOOD, "c1"), done]);
  assert.equal(result.firstSuccessTurn, 1);
  const out = exportHarnessScenario({ result, request: "a small room with one hero", tools, runId: "h5", createdAt: CREATED_AT });
  assert.match(out.skipped, /first attempt/);
});

test("a denied build exports as a valid, stamped, content-addressed scenario", async () => {
  const { result, tools } = await run([call(BAD, "c1"), call(GOOD, "c2"), done]);
  assert.deepEqual(result.turns.map((turn) => turn.outcome), ["refused", "committed"]);
  const { scenario } = exportHarnessScenario({ result, request: "a small room with one hero", tools, runId: "h5", createdAt: CREATED_AT });
  assert.deepEqual(validateHarnessScenario(scenario).errors, []);
  assert.equal(scenario.meta.producedBy, "orchestrator");
  assert.deepEqual(scenario.reasons.sort(), ["late_success", "refused"]);
  assert.equal(scenario.replies.length, 3);
  assert.equal(scenario.source.model, "fake-model");
  assert.equal(scenario.expect.firstSuccessTurn, 2);
  assert.ok(scenario.expect.errors.length > 0);

  const again = exportHarnessScenario({ result, request: "a small room with one hero", tools, runId: "other", createdAt: CREATED_AT }).scenario;
  assert.equal(again.scenarioId, scenario.scenarioId, "the same failure is one scenario, whatever the run id");
});

test("replay with no model reproduces the failure on the same engine", async () => {
  const { result, tools } = await run([call(BAD, "c1"), call(GOOD, "c2"), done]);
  const { scenario } = exportHarnessScenario({ result, request: "a small room with one hero", tools, runId: "h5", createdAt: CREATED_AT });
  const session = createHarnessSession({ author: author(), runId: "replay", createdAt: CREATED_AT });
  const report = await replayHarnessScenario({ scenario, session, now: () => 0 });
  assert.equal(report.status, "reproduced");
  assert.deepEqual(report.actual.outcomes, ["refused", "committed"]);
  assert.equal(report.repliesExhausted, false);
  assert.equal(report.engineVersion, scenario.source.engineVersion);
});

test("replay reports fixed when the engine now accepts what it denied", async () => {
  const { result, tools } = await run([call(BAD, "c1"), call(BAD, "c2"), call(BAD, "c3")]);
  assert.equal(result.firstSuccessTurn, null);
  const { scenario } = exportHarnessScenario({ result, request: "a small room with one hero", tools, runId: "h5", createdAt: CREATED_AT });
  assert.ok(scenario.reasons.includes("stop:turn_cap"));
  // An engine that is lenient about budget with the very same replies.
  const real = author();
  const lenient = createHarnessSession({ author: (args, context) => real({ ...args, budgetTokens: 600 }, context), runId: "replay", createdAt: CREATED_AT });
  const report = await replayHarnessScenario({ scenario, session: lenient, now: () => 0 });
  assert.equal(report.status, "fixed");
  assert.equal(report.actual.firstSuccessTurn, 1);
});

test("replay reports reproduced for a failure the engine still has", async () => {
  const { result, tools } = await run([call(GOOD, "c1"), call(GOOD, "c2"), call(GOOD, "c3")], { refuseAll: true });
  const { scenario } = exportHarnessScenario({ result, request: "x", tools, runId: "h5", createdAt: CREATED_AT });
  const report = await replayHarnessScenario({ scenario, session: createHarnessSession({ author: author(true), runId: "r", createdAt: CREATED_AT }), now: () => 0 });
  assert.equal(report.status, "reproduced");
});

test("replay reports diverged when the engine does worse than before", async () => {
  const { result, tools } = await run([call(GOOD, "c1"), call(GOOD, "c2"), done]);
  assert.equal(result.firstSuccessTurn, 1);
  // Force an export of a passing run by making it late: use a refusing first build instead.
  const first = await run([call(BAD, "c1"), call(GOOD, "c2"), done]);
  const { scenario } = exportHarnessScenario({ result: first.result, request: "x", tools: first.tools, runId: "h5", createdAt: CREATED_AT });
  const report = await replayHarnessScenario({ scenario, session: createHarnessSession({ author: author(true), runId: "r", createdAt: CREATED_AT }), now: () => 0 });
  assert.equal(report.status, "diverged");
  void tools;
});

test("a run that ended on a model error has nothing to replay", async () => {
  const tools = defaultHarnessTools();
  const session = createHarnessSession({ author: author(), runId: "h5", createdAt: CREATED_AT });
  const provider = createRecordedHarnessProvider({ replies: [{ error: { message: "boom", status: null } }] });
  const result = await runHarnessAgent({ provider, session, tools, request: "x", now: () => 0 });
  const out = exportHarnessScenario({ result, request: "x", tools, runId: "h5", createdAt: CREATED_AT });
  assert.match(out.skipped, /model error/);
});

test("a tampered scenario is refused before replaying", async () => {
  const { result, tools } = await run([call(BAD, "c1"), call(GOOD, "c2"), done]);
  const { scenario } = exportHarnessScenario({ result, request: "x", tools, runId: "h5", createdAt: CREATED_AT });
  const tampered = { ...scenario, request: "something else" };
  assert.ok(validateHarnessScenario(tampered).errors.some((error) => /scenarioId/.test(error)));
  await assert.rejects(replayHarnessScenario({ scenario: tampered, session: createHarnessSession({ author: author(), runId: "r", createdAt: CREATED_AT }) }), /Not a valid harness scenario/);
});

// ## TODO: Test Permutations
