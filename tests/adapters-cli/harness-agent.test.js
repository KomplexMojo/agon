// #931: a harness agent end to end: a recorded model, the in-process author host (the real
// `agon create` build) and the session's four verbs. No live model.
import assert from "node:assert/strict";
import { test } from "vitest";

import { createInProcessAuthorHost, createRecordedHarnessProvider, defaultHarnessTools } from "../../packages/adapters-cli/src/adapters/harness/index.js";
import { runHarnessAgent } from "../../packages/runtime/src/commands/harness-host.js";
import { createHarnessSession } from "../../packages/runtime/src/runner/harness-session.js";
import { personaStampViolations } from "../../packages/runtime/src/contracts/persona-stamps.js";

const CREATED_AT = "2026-12-21T00:00:00.000Z";
const call = (name, args) => ({ message: { content: "", toolCalls: [{ id: `c_${name}`, name, arguments: JSON.stringify(args) }] }, usage: { totalTokens: 50 } });
const words = (content) => ({ message: { content, toolCalls: [] }, usage: { totalTokens: 5 } });
const LEVEL = { room: [{ size: "small", count: 1 }], delver: [{ count: 1, id: "hero", motivation: "user_controlled" }], budgetTokens: 600 };

function setup(replies, extra = {}) {
  const provider = createRecordedHarnessProvider({ replies, model: "recorded-1", ...extra });
  const session = createHarnessSession({ author: createInProcessAuthorHost(), runId: "agent-1", createdAt: CREATED_AT });
  let clock = 0;
  return { provider, session, now: () => (clock += 1) };
}

test("a model that validates, builds and confirms leaves one committed level", async () => {
  const { provider, session, now } = setup([call("agon_validate", LEVEL), call("agon_create", LEVEL), words("DONE")]);
  const result = await runHarnessAgent({ provider, session, tools: defaultHarnessTools(), request: "One small room with a hero, 600 tokens.", now });
  assert.equal(result.stopReason, "success");
  assert.equal(result.firstSuccessTurn, 1);
  const turn = result.turns[result.best];
  assert.equal(turn.outcome, "committed");
  assert.deepEqual(personaStampViolations([turn.verdict, turn.receipt, turn.receipt.budgetReceipt]), []);
  assert.match(turn.receipt.summary, /total cost \d+ tokens/);
  assert.equal(session.observe().stateId, turn.receipt.stateId);
  // The model's choice is recorded with the run.
  assert.equal(result.log.provider, "recorded");
  assert.equal(result.log.model, "recorded-1");
  assert.equal(result.log.knowledgeLevel, "designer");
  assert.match(result.log.policyId, /^sha256:/);
  // The default prompt names the build tool and its attempts.
  assert.match(provider.requests[0].messages[0].content, /agon_create attempts/);
  // The validate answer the model saw was the engine's.
  assert.equal(provider.requests[1].messages.at(-1).content, "Valid: the engine would accept these arguments.");
});

test("an over-budget build is refused with the engine's words, and the corrected one builds", async () => {
  const { provider, session, now } = setup([call("agon_create", { ...LEVEL, budgetTokens: 10 }), call("agon_create", LEVEL), words("DONE")]);
  const result = await runHarnessAgent({ provider, session, tools: defaultHarnessTools(), request: "One small room.", now });
  assert.equal(result.turns[0].outcome, "refused");
  assert.match(provider.requests[1].messages.at(-1).content, /^Build failed:\n.*insufficient_budget/);
  assert.equal(result.turns[0].verdict.ask.length, 1);
  assert.equal(result.firstSuccessTurn, 2);
});

test("the model cannot set what the host owns: output paths and ids are dropped", async () => {
  const { provider, session, now } = setup([call("agon_create", { ...LEVEL, outDir: "/etc", runId: "pwned" })], {});
  const result = await runHarnessAgent({ provider, session, tools: defaultHarnessTools(), request: "x", policy: { finalCheck: false }, now });
  assert.equal(result.turns[0].outcome, "committed");
  assert.equal(result.turns[0].detail.runId, "agent-1-level-3");
});

test("no provider reply is an llm_error, not a build", async () => {
  const { provider, session, now } = setup([]);
  const result = await runHarnessAgent({ provider, session, tools: defaultHarnessTools(), request: "x", now });
  assert.equal(result.stopReason, "llm_error");
  assert.equal(result.turns.length, 0);
});
