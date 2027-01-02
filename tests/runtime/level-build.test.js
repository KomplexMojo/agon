// #1242: build a level from recipes. The host sequences Orchestrator (model round), Director (plan),
// Configurator (assembly), Allocator (budget, receipts, cost) and the challenge check. These tests use a
// recorded model and the real `agon create` path; no network, no live model.
import { test } from "vitest";
import assert from "node:assert/strict";
import { runLevelBuild } from "../../packages/runtime/src/commands/level-build.js";
import { createSolverAdapter } from "../../packages/adapters-cli/src/cli/commands/shared.mjs";
import { createRecordedHarnessProvider } from "../../packages/adapters-cli/src/adapters/harness/index.js";

const CHOICES = [
  { layer: "entry", id: "encounter:lit-halls" },
  { layer: "threat", id: "archer", count: 1 },
  { layer: "reward", id: "encounter:health-cache" },
  { layer: "final", id: "encounter:boss-with-minions", params: { recipe: "tank" } },
];
const BASE = { grade: "C", delver: "recipe=shadowblade", seed: 7, runId: "lb", createdAt: "2027-01-01T00:00:00Z", now: () => 0 };
const call = (name, args, id) => ({ message: { content: "", toolCalls: [{ id, name, arguments: JSON.stringify(args) }] }, usage: { inputTokens: 100, outputTokens: 20, totalTokens: 120 } });

test("given choices build a stamped, approved level inside the dungeon share (#1247, #1248)", async () => {
  const r = await runLevelBuild({ ...BASE, choices: CHOICES, adapter: await createSolverAdapter({}) });
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  assert.equal(r.plan.schema, "agon/LevelBuildPlan");
  assert.ok(r.envelope.dungeonTokens > 0 && r.spend.status === "approved" && r.spend.spentTokens <= r.envelope.budgetTokens && r.cost.spend.spentTokens === r.spend.spentTokens);
  assert.equal(r.cost.money.known, true, "no model call, so the money is a known zero");
});

test("the same grade, delver, seed and choices rebuild the same plan and level (#1251)", async () => {
  const adapter = await createSolverAdapter({});
  const a = await runLevelBuild({ ...BASE, choices: CHOICES, adapter });
  const b = await runLevelBuild({ ...BASE, choices: CHOICES, adapter });
  assert.equal(a.plan.body?.planId ?? a.plan.planId, b.plan.body?.planId ?? b.plan.planId);
  assert.deepEqual(a.buildResult.initialState, b.buildResult.initialState);
});

test("a recorded model looks recipes up, chooses, and its usage prices only when rates are given (#1246, #1249)", async () => {
  const replies = [call("recipes_find", { layer: "threat" }, "c1"), call("choose_recipes", { choices: CHOICES }, "c2"), { message: { content: "DONE", toolCalls: [] }, usage: { inputTokens: 5, outputTokens: 1, totalTokens: 6 } }];
  const adapter = await createSolverAdapter({});
  const unpriced = await runLevelBuild({ ...BASE, provider: createRecordedHarnessProvider({ replies, model: "fake" }), adapter });
  assert.equal(unpriced.ok, true, JSON.stringify(unpriced.errors));
  assert.ok(unpriced.cost.usage.tokens.total > 0);
  assert.equal(unpriced.cost.money.known, false, "unknown money is never zero");
  const priced = await runLevelBuild({ ...BASE, provider: createRecordedHarnessProvider({ replies, model: "fake" }), adapter, modelPricing: { currency: "USD", inputPerMTok: 1, outputPerMTok: 2 } });
  assert.equal(priced.cost.money.known, true);
  assert.ok(priced.cost.money.amount > 0);
});

test("a choice the Allocator cannot price is refused, not priced at a guess (#1248)", async () => {
  const r = await runLevelBuild({ ...BASE, choices: [{ layer: "final", id: "encounter:no-such-thing" }], adapter: await createSolverAdapter({}) });
  assert.equal(r.ok, false);
  assert.ok(r.errors.length > 0);
});

test("a built level reports a challenge verdict (#1250)", async () => {
  const { checkLevelChallenge } = await import("../../packages/runtime/src/commands/challenge-check.js");
  const r = await runLevelBuild({ ...BASE, choices: CHOICES, adapter: await createSolverAdapter({}) });
  const verdict = await checkLevelChallenge({ simConfig: r.buildResult.simConfig, initialState: r.buildResult.initialState, delverId: "delver-1" });
  assert.ok(["winnable", "not_winnable", "bounded", "deferred"].includes(verdict.status), verdict.status);
});

test("the first prompt carries a delver- and grade-scoped shortlist, so a build can commit in one round (#1257)", async () => {
  const seen = [];
  const recorded = createRecordedHarnessProvider({ replies: [call("choose_recipes", { choices: CHOICES }, "c1"), { message: { content: "DONE", toolCalls: [] }, usage: { inputTokens: 5, outputTokens: 1, totalTokens: 6 } }], model: "fake" });
  const provider = Object.assign(Object.create(Object.getPrototypeOf(recorded)), recorded, { complete: (...args) => { seen.push(JSON.stringify(args)); return recorded.complete(...args); } });
  const r = await runLevelBuild({ ...BASE, provider, adapter: await createSolverAdapter({}) });
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  assert.equal(r.usage.infoCalls, 0, "no look-up round was needed");
  const first = seen[0];
  assert.match(first, /Shortlist/);
  for (const layer of ["entry", "threat", "reward", "final"]) assert.ok(first.includes(`${layer}:`), layer);
  const dungeon = r.envelope.dungeonTokens;
  assert.ok(!/encounter:boss-with-minions \(cost (\d+)/.test(first) || Number(/encounter:boss-with-minions \(cost (\d+)/.exec(first)[1]) <= dungeon, "nothing dearer than the dungeon share is listed");
});

test("a smaller grade's shortlist holds only what its dungeon share can hold (#1257)", async () => {
  const seen = { H: "", S: "" };
  for (const grade of ["H", "S"]) {
    const recorded = createRecordedHarnessProvider({ replies: [call("choose_recipes", { choices: [{ layer: "entry", id: "encounter:health-cache" }, { layer: "threat", id: "encounter:winding-halls" }, { layer: "reward", id: "encounter:health-cache" }, { layer: "final", id: "encounter:winding-halls" }] }, "c1"), { message: { content: "DONE", toolCalls: [] }, usage: { inputTokens: 5, outputTokens: 1, totalTokens: 6 } }], model: "fake" });
    const provider = Object.assign(Object.create(Object.getPrototypeOf(recorded)), recorded, { complete: (...args) => { seen[grade] += JSON.stringify(args); return recorded.complete(...args); } });
    await runLevelBuild({ ...BASE, grade, provider, adapter: await createSolverAdapter({}) });
  }
  const costs = (text) => [...text.matchAll(/\(cost (\d+)/g)].map((m) => Number(m[1]));
  assert.ok(Math.max(...costs(seen.H)) <= 500, "H's dungeon share is 500 tokens");
  assert.ok(costs(seen.S).length >= costs(seen.H).length);
});

// ## TODO: Test Permutations
