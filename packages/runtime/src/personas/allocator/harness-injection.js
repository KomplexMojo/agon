/**
 * #933 (H3) — the Allocator's half of a harness injection: the pool it spends from and what one
 * element costs. Decided (Darren, 2026-12-20): the injection budget is a player difficulty setting,
 * so it is the player's level grade (#422) that grants it: `levelGradeInjectionPercent` of that
 * grade's level budget (base-costs.json), separate from the level's own budget.
 *
 * The price of an element is never computed here: it is the sum of the Allocator's own receipt lines
 * for that element, from the authoring build that drafted it alone.
 *
 * Pure: no IO, no clock.
 */
import BASE_COSTS from "./base-costs.json" with { type: "json" };
import { BUDGET_RECEIPT_ARTIFACT_SCHEMA } from "../../contracts/artifacts.ts";
import { PERSONA_IDS } from "../_shared/persona-stamp.js";
import { resolveLevelGrade } from "./level-grades.js";

/** The budget of the build that drafts one element alone: never the limit that refuses it. */
export function injectionDraftBudgetTokens() {
  return BASE_COSTS.injectionDraftBudgetTokens;
}

/** The injection pool a difficulty grade grants: `{ grade, granted }` in tokens. Unknown grade throws. */
export function injectionBudgetForGrade(grade) {
  const { grade: id, budgetTokens } = resolveLevelGrade(grade);
  const percent = BASE_COSTS.levelGradeInjectionPercent[id];
  return { grade: id, granted: Math.floor((budgetTokens * percent) / 100) };
}

/** What the element costs: the Allocator's lines for its actors on the build's budget receipt. */
export function priceInjectedElement({ budgetReceipt, actorIds = [] } = {}) {
  if (budgetReceipt?.schema !== BUDGET_RECEIPT_ARTIFACT_SCHEMA || budgetReceipt?.meta?.producedBy !== PERSONA_IDS.allocator) {
    throw new Error("No price: the element's build has no budget receipt from the Allocator.");
  }
  const ids = new Set(actorIds);
  const lines = (budgetReceipt.lineItems ?? []).filter((line) => ids.has(line.subjectRef?.id));
  if (lines.length === 0) throw new Error("No price: the build priced nothing for this element.");
  return { price: lines.reduce((sum, line) => sum + (Number.isFinite(line.totalCost) ? line.totalCost : 0), 0), lines };
}

/** Whether `price` fits what is left of the pool; the pool cannot be overspent. */
export function checkInjectionSpend({ price, granted, spent = 0 } = {}) {
  const remaining = granted - spent;
  if (!Number.isFinite(price) || price < 0) return { ok: false, remainingAfter: remaining, error: "the element has no price" };
  if (price > remaining) {
    return { ok: false, remainingAfter: remaining,
      error: `over the injection budget: it costs ${price} tokens and ${remaining} of ${granted} are left` };
  }
  return { ok: true, remainingAfter: remaining - price };
}
