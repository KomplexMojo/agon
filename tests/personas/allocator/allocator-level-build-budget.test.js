// #1248/#1249: the Allocator's build envelope, spend fit and the cost report.
import { test } from "vitest";
import assert from "node:assert/strict";
import { resolveBuildEnvelope, planBuildSpend, buildLevelBuildCost, priceModelUsage } from "../../../packages/runtime/src/personas/allocator/persona.js";

test("the envelope splits the grade budget into the dungeon and delver shares", () => {
  const e = resolveBuildEnvelope({ grade: "C" });
  assert.equal(e.budgetTokens, 4100);
  assert.equal(e.dungeonTokens, 2460);
});

test("a spend over the dungeon share backs the lower priority quote off; an unpriced one is refused", () => {
  const envelope = resolveBuildEnvelope({ grade: "C" });
  const fit = planBuildSpend({ envelope, quotes: [{ key: 0, cost: 2000, priority: 0, required: true }, { key: 1, cost: 2000, priority: 1 }] });
  assert.deepEqual(fit.approved, [0]);
  assert.ok(fit.refused.some((r) => r.code === "backed_off"));
  const unpriced = planBuildSpend({ envelope, quotes: [{ key: 0, cost: undefined, priority: 0 }] });
  assert.ok(unpriced.refused.some((r) => r.code === "unpriced"));
});

test("money is unknown, never zero, without rates or an input/output split (#1249)", () => {
  const usage = { provider: "p", model: "m", rounds: 1, tokens: { total: 100, input: null, output: null } };
  assert.equal(priceModelUsage({ usage, modelPricing: { currency: "USD", inputPerMTok: 1, outputPerMTok: 2 } }).known, false);
  assert.equal(priceModelUsage({ usage: { ...usage, tokens: { total: 100, input: 60, output: 40 } } }).known, false);
  const ok = priceModelUsage({ usage: { ...usage, tokens: { total: 1e6, input: 1e6, output: 0 } }, modelPricing: { currency: "USD", inputPerMTok: 3, outputPerMTok: 15 } });
  assert.equal(ok.known, true);
  assert.equal(ok.amount, 3);
  assert.equal(typeof buildLevelBuildCost, "function");
});

// ## TODO: Test Permutations
