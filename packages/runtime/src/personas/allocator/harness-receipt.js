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

export function buildHarnessReceipt({ change, verdict, budgetReceipt, stateId, summary, appliedAtTick = null, meta } = {}) {
  if (!verdict?.valid || verdict.changeId !== change?.changeId) {
    throw new Error("No receipt: the change was not approved by its verdict.");
  }
  if (budgetReceipt?.schema !== BUDGET_RECEIPT_ARTIFACT_SCHEMA || budgetReceipt?.meta?.producedBy !== PERSONA_IDS.allocator) {
    throw new Error("No receipt: the commit has no budget receipt from the Allocator.");
  }
  if (Number.isFinite(verdict.price) && verdict.price !== budgetReceipt.totalCost) {
    throw new Error(`No receipt: the commit's price (${budgetReceipt.totalCost}) differs from its verdict's (${verdict.price}).`);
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
    summary,
  };
}
