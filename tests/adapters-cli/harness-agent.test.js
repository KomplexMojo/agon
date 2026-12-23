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

test("a model that builds leaves one committed level in one round", async () => {
  const { provider, session, now } = setup([call("agon_create", LEVEL)]);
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
  assert.equal(result.rounds, 1);
});

test("the build tool's schema names the motivations a player and an AI need, and a level built that way can be ordered (#969)", async () => {
  const { delver, warden } = defaultHarnessTools().find((tool) => tool.verb === "commit").parameters.properties;
  assert.match(delver.description, /motivation=user_controlled/);
  assert.match(warden.description, /motivation=ai_controlled/);
  // The example in the schema is a real one: it builds, and the warden it makes can be seated.
  const example = /motivation=(ai_controlled\+\w+)/.exec(warden.description)[1];
  const { authorLevel } = await import("../../packages/runtime/src/commands/author-level.js");
  const { createPlaySession } = await import("../../packages/runtime/src/runner/play-session.js");
  const { buildResult } = await authorLevel(["--room", "size=medium;count=1", "--delver", "count=1;id=hero;affinity=fire;motivation=user_controlled",
    "--warden", `count=1;id=keeper;affinity=decay;motivation=${example}`, "--budget-tokens", "8000", "--seed", "1", "--run-id", "motives", "--created-at", "2026-12-23T00:00:00.000Z"]);
  const session = await createPlaySession({ simConfig: buildResult.simConfig, initialState: buildResult.initialState });
  assert.equal(session.switchTo("keeper-1").ok, true);
});

test("an over-budget build is refused with the engine's words, and the corrected one builds", async () => {
  const { provider, session, now } = setup([call("agon_create", { ...LEVEL, budgetTokens: 10 }), call("agon_create", LEVEL)]);
  const result = await runHarnessAgent({ provider, session, tools: defaultHarnessTools(), request: "One small room.", now });
  assert.equal(result.turns[0].outcome, "refused");
  assert.match(provider.requests[1].messages.at(-1).content, /^Not built \(this did not use one of your attempts\):\n.*insufficient_budget/);
  assert.equal(result.turns[0].verdict.ask.length, 1);
  assert.equal(result.firstSuccessTurn, 2);
  assert.equal(result.turnsUsed, 1);
});

test("the model cannot set what the host owns: output paths and ids are dropped", async () => {
  const { provider, session, now } = setup([call("agon_create", { ...LEVEL, outDir: "/etc", runId: "pwned" })], {});
  const result = await runHarnessAgent({ provider, session, tools: defaultHarnessTools(), request: "x", now });
  assert.equal(result.turns[0].outcome, "committed");
  assert.equal(result.turns[0].detail.runId, "agent-1-level-3");
});

test("no provider reply is an llm_error, not a build", async () => {
  const { provider, session, now } = setup([]);
  const result = await runHarnessAgent({ provider, session, tools: defaultHarnessTools(), request: "x", now });
  assert.equal(result.stopReason, "llm_error");
  assert.equal(result.turns.length, 0);
});
