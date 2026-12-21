// #933 (H3): the Allocator grants a harness's injection pool from the player's difficulty grade,
// prices an injected element from its own receipt lines, and never lets the pool be overspent.
import assert from "node:assert/strict";
import { test } from "vitest";

import { checkInjectionSpend, injectionBudgetForGrade, priceInjectedElement } from "../../../packages/runtime/src/personas/allocator/controller.js";
import { BUDGET_RECEIPT_ARTIFACT_SCHEMA } from "../../../packages/runtime/src/contracts/artifacts.ts";

const receipt = (lineItems, producedBy = "allocator") => ({ schema: BUDGET_RECEIPT_ARTIFACT_SCHEMA, meta: { producedBy }, lineItems });

test("the pool is a share of the grade's level budget, and harder grades grant more", () => {
  const easy = injectionBudgetForGrade("H");
  const hard = injectionBudgetForGrade("s");
  assert.equal(easy.grade, "H");
  assert.equal(hard.grade, "S");
  assert.ok(easy.granted > 0 && hard.granted > easy.granted);
  assert.throws(() => injectionBudgetForGrade("Z"), /unknown level grade/);
});

test("an element costs its own lines on the Allocator's receipt, never the scaffolding's", () => {
  const lines = [
    { id: "layout", totalCost: 15, subjectRef: { id: "layout" } },
    { id: "actor_spawn", totalCost: 5, subjectRef: { id: "imp-1" } },
    { id: "motivation_stationary", totalCost: 7, subjectRef: { id: "imp-1" } },
  ];
  assert.equal(priceInjectedElement({ budgetReceipt: receipt(lines), actorIds: ["imp-1"] }).price, 12);
  assert.throws(() => priceInjectedElement({ budgetReceipt: receipt(lines, "glue"), actorIds: ["imp-1"] }), /Allocator/);
  assert.throws(() => priceInjectedElement({ budgetReceipt: receipt(lines), actorIds: ["ghost"] }), /priced nothing/);
});

test("the pool cannot be overspent", () => {
  assert.deepEqual(checkInjectionSpend({ price: 30, granted: 100, spent: 60 }), { ok: true, remainingAfter: 10 });
  const over = checkInjectionSpend({ price: 50, granted: 100, spent: 60 });
  assert.equal(over.ok, false);
  assert.match(over.error, /over the injection budget: it costs 50 tokens and 40 of 100 are left/);
});
