/**
 * #931 — the Allocator's receipt for a committed harness change: its own budget receipt for the
 * build, tied to the change and the verdict that approved it.
 *
 * It refuses rather than issue a receipt for something it did not price: a change the verdict did
 * not approve, a budget receipt another module stamped, or a commit priced differently from its
 * verdict (the request changed between validate and commit).
 *
 * Pure: no IO, no clock.
 */
import { BUDGET_RECEIPT_ARTIFACT_SCHEMA } from "../../contracts/artifacts.ts";
import { HARNESS_RECEIPT_SCHEMA } from "../../contracts/harness.js";
import { stampPersona, PERSONA_IDS } from "../_shared/persona-stamp.js";

/**
 * `price` is what the change spends: by default the build's whole total (a level). An injection
 * (#933) spends only its element's lines (`price` given), and a removal spends nothing and has no
 * build (`budgetReceipt` null, `price` 0).
 */
export function buildHarnessReceipt({ change, verdict, budgetReceipt, price, stateId, summary, appliedAtTick = null, meta } = {}) {
  if (!verdict?.valid || verdict.changeId !== change?.changeId) {
    throw new Error("No receipt: the change was not approved by its verdict.");
  }
  const free = budgetReceipt === null && price === 0;
  if (!free && (budgetReceipt?.schema !== BUDGET_RECEIPT_ARTIFACT_SCHEMA || budgetReceipt?.meta?.producedBy !== PERSONA_IDS.allocator)) {
    throw new Error("No receipt: the commit has no budget receipt from the Allocator.");
  }
  const charged = Number.isFinite(price) ? price : budgetReceipt.totalCost;
  if (Number.isFinite(verdict.price) && verdict.price !== charged) {
    throw new Error(`No receipt: the commit's price (${charged}) differs from its verdict's (${verdict.price}).`);
  }
  return {
    schema: HARNESS_RECEIPT_SCHEMA,
    schemaVersion: 1,
    meta: stampPersona({ ...meta }, PERSONA_IDS.allocator),
    changeId: change.changeId,
    verdictId: verdict.meta?.id,
    appliedAtTick,
    stateId,
    budgetReceipt,
    price: charged,
    summary,
  };
}

/**
 * #955 — a receipt small enough to hand back over a tool call: the Allocator's totals by category in
 * place of its priced lines, whose number grows with the level. A view, not the artifact: the whole
 * receipt is what `commit` returns and what the level's budget-receipt.json holds.
 */
export function condenseHarnessReceipt(receipt) {
  const { budgetReceipt, ...rest } = receipt;
  if (!budgetReceipt) return { ...rest, budget: null };
  const lines = budgetReceipt.lineItems || [];
  const byCategory = {};
  for (const line of lines) {
    const category = line.category || "other";
    byCategory[category] = (byCategory[category] || 0) + (line.totalCost || 0);
  }
  const { status, totalCost, remaining } = budgetReceipt;
  return { ...rest, budget: { status, totalCost, remaining, lineItemCount: lines.length, byCategory } };
}
