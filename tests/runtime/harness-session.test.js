// #931: the harness session's four verbs over the authoring path (Director, Configurator,
// Allocator), with the change, verdict and receipt each stamped by its persona.
import assert from "node:assert/strict";
import { test } from "vitest";

import { authorLevel } from "../../packages/runtime/src/commands/author-level.js";
import { createHarnessSession } from "../../packages/runtime/src/runner/harness-session.js";
import { HARNESS_EMPTY_STATE_ID, validateHarnessChange, validateHarnessReceipt, validateHarnessVerdict } from "../../packages/runtime/src/contracts/harness.js";
import { personaStampViolations } from "../../packages/runtime/src/contracts/persona-stamps.js";

const CREATED_AT = "2026-12-21T00:00:00.000Z";

// A minimal author host: the real `agon create` build, in process, for the few arguments used here.
// (The engine's host, with the whole agon_create vocabulary, is adapters-cli's; see harness-agent.)
function testAuthor(calls = []) {
  return async (args, { dryRun, runId, createdAt }) => {
    calls.push({ dryRun, runId });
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
        summary: `${(args.room || []).length} room spec(s), total cost ${buildResult.budgetReceipt.totalCost} tokens`,
        detail: { dryRun },
      };
    } catch (error) {
      return { ok: false, errors: [error.message], detail: { dryRun } };
    }
  };
}

const ROOM = { room: ["size=small;count=1"], delver: ["count=1;id=hero;motivation=user_controlled"], budgetTokens: 600 };

test("observe before anything is committed: the empty design-time state", () => {
  const session = createHarnessSession({ author: testAuthor(), runId: "h1", createdAt: CREATED_AT });
  const observation = session.observe();
  assert.equal(observation.knowledgeLevel, "designer");
  assert.equal(observation.stateId, HARNESS_EMPTY_STATE_ID);
  assert.equal(observation.level, null);
  assert.deepEqual(observation.events, []);
});

test("propose, validate, commit: one level, three stamped artifacts", async () => {
  const calls = [];
  const session = createHarnessSession({ author: testAuthor(calls), runId: "h1", createdAt: CREATED_AT });
  const { change } = session.propose(ROOM);
  assert.deepEqual(validateHarnessChange(change).errors, []);
  assert.equal(change.basisStateId, HARNESS_EMPTY_STATE_ID);

  const { verdict, detail } = await session.validate(change);
  assert.deepEqual(validateHarnessVerdict(verdict).errors, []);
  assert.equal(verdict.valid, true);
  assert.equal(verdict.stateId, HARNESS_EMPTY_STATE_ID);
  assert.equal(verdict.budget.granted, 600);
  assert.ok(verdict.price > 0);
  assert.deepEqual(detail, { dryRun: true });
  // Validating never mutates.
  assert.equal(session.observe().stateId, HARNESS_EMPTY_STATE_ID);

  const { receipt } = await session.commit(change, verdict);
  assert.deepEqual(validateHarnessReceipt(receipt).errors, []);
  assert.equal(receipt.budgetReceipt.totalCost, verdict.price);
  assert.match(receipt.stateId, /^sha256:/);
  assert.deepEqual(personaStampViolations([change, verdict, receipt, receipt.budgetReceipt]), []);
  assert.deepEqual(calls.map((call) => call.dryRun), [true, false]);

  const observation = session.observe();
  assert.equal(observation.stateId, receipt.stateId);
  assert.equal(observation.level.changeId, change.changeId);
  assert.deepEqual(observation.level.budget, { granted: 600, spent: verdict.price, remaining: 600 - verdict.price });
  assert.deepEqual(observation.events, [{ kind: "committed", changeId: change.changeId, stateId: receipt.stateId }]);
  // Events are reported once.
  assert.deepEqual(session.observe().events, []);
});

test("the same request has the same change id, and the same level the same state id", async () => {
  const run = async () => {
    const session = createHarnessSession({ author: testAuthor(), runId: "h1", createdAt: CREATED_AT });
    const { change } = session.propose(ROOM);
    const { verdict } = await session.validate(change);
    return { change, receipt: (await session.commit(change, verdict)).receipt };
  };
  const [a, b] = [await run(), await run()];
  assert.equal(a.change.changeId, b.change.changeId);
  assert.equal(a.receipt.stateId, b.receipt.stateId);
});

test("an invalid change gets an invalid verdict with the engine's words, and cannot be committed", async () => {
  const session = createHarnessSession({ author: testAuthor(), runId: "h1", createdAt: CREATED_AT });
  const { change } = session.propose({ room: ["size=gigantic;count=1"] });
  const { verdict } = await session.validate(change);
  assert.equal(verdict.valid, false);
  assert.ok(verdict.errors[0].length > 0);
  const refused = await session.commit(change, verdict);
  assert.equal(refused.refused.code, "not_approved");
  assert.equal(session.observe().stateId, HARNESS_EMPTY_STATE_ID);
});

test("an over-budget request is refused with a question for the person", async () => {
  const session = createHarnessSession({ author: testAuthor(), runId: "h1", createdAt: CREATED_AT });
  const { change } = session.propose({ ...ROOM, budgetTokens: 10 });
  const { verdict } = await session.validate(change);
  assert.equal(verdict.valid, false);
  assert.match(verdict.ask[0], /10 tokens/);
});

test("a commit whose verdict was for another state is refused as stale", async () => {
  const session = createHarnessSession({ author: testAuthor(), runId: "h1", createdAt: CREATED_AT });
  const first = session.propose(ROOM).change;
  const second = session.propose({ ...ROOM, budgetTokens: 700 }).change;
  const firstVerdict = (await session.validate(first)).verdict;
  const secondVerdict = (await session.validate(second)).verdict;
  await session.commit(first, firstVerdict);
  const refused = await session.commit(second, secondVerdict);
  assert.equal(refused.refused.code, "stale");
  assert.match(refused.refused.message, /changed/);
});

test("a verdict for a different change is not an approval", async () => {
  const session = createHarnessSession({ author: testAuthor(), runId: "h1", createdAt: CREATED_AT });
  const a = session.propose(ROOM).change;
  const b = session.propose({ ...ROOM, budgetTokens: 700 }).change;
  const verdictA = (await session.validate(a)).verdict;
  assert.equal((await session.commit(b, verdictA)).refused.code, "not_approved");
});

test("a tampered change is refused before the engine is asked", async () => {
  const calls = [];
  const session = createHarnessSession({ author: testAuthor(calls), runId: "h1", createdAt: CREATED_AT });
  const { change } = session.propose(ROOM);
  const tampered = { ...change, args: { ...change.args, budgetTokens: 5000 } };
  const { verdict } = await session.validate(tampered);
  assert.equal(verdict.valid, false);
  assert.match(verdict.errors.join("\n"), /changeId/);
  assert.equal(calls.length, 0);
});

test("a session saves and resumes as plain data", async () => {
  const session = createHarnessSession({ author: testAuthor(), runId: "h1", createdAt: CREATED_AT });
  const { change } = session.propose(ROOM);
  const { verdict } = await session.validate(change);
  const { receipt } = await session.commit(change, verdict);
  const saved = JSON.parse(JSON.stringify(session.save()));
  const resumed = createHarnessSession({ author: testAuthor(), from: saved });
  assert.equal(resumed.observe().stateId, receipt.stateId);
  // Ids keep counting from where the saved session stopped.
  assert.notEqual(resumed.propose(ROOM).change.meta.id, change.meta.id);
});

test("a session needs an author host, a run id and a creation time", () => {
  assert.throws(() => createHarnessSession({ runId: "h1", createdAt: CREATED_AT }), /author/);
  assert.throws(() => createHarnessSession({ author: testAuthor(), createdAt: CREATED_AT }), /runId/);
  assert.throws(() => createHarnessSession({ author: testAuthor(), runId: "h1" }), /createdAt/);
});
