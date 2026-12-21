// #931: the Allocator issues the receipt for a committed harness change.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "vitest";

import { buildHarnessReceipt } from "../../../packages/runtime/src/personas/allocator/controller.js";
import { validateHarnessReceipt } from "../../../packages/runtime/src/contracts/harness.js";

const ROOT = resolve(import.meta.dirname, "../../..");
const budgetReceipt = JSON.parse(readFileSync(resolve(ROOT, "tests/fixtures/artifacts/harness-receipt-v1-basic.json"), "utf8")).budgetReceipt;
const META = { id: "s1-receipt-1", runId: "s1", createdAt: "2026-12-21T00:00:00.000Z" };
const change = { changeId: "sha256:c1" };
const verdict = { meta: { id: "s1-verdict-1" }, changeId: "sha256:c1", valid: true, price: budgetReceipt.totalCost };

test("a committed change gets a receipt carrying the Allocator's budget receipt", () => {
  const receipt = buildHarnessReceipt({ change, verdict, budgetReceipt, stateId: "sha256:s1", summary: "1 room", meta: META });
  assert.equal(receipt.meta.producedBy, "allocator");
  assert.equal(receipt.changeId, "sha256:c1");
  assert.equal(receipt.verdictId, "s1-verdict-1");
  assert.equal(receipt.appliedAtTick, null);
  assert.equal(receipt.budgetReceipt.totalCost, budgetReceipt.totalCost);
  assert.deepEqual(validateHarnessReceipt(receipt).errors, []);
});

test("no receipt for a change the verdict did not approve", () => {
  assert.throws(() => buildHarnessReceipt({ change, verdict: { ...verdict, valid: false }, budgetReceipt, stateId: "s", summary: "x", meta: META }), /approved/);
  assert.throws(() => buildHarnessReceipt({ change: { changeId: "sha256:other" }, verdict, budgetReceipt, stateId: "s", summary: "x", meta: META }), /approved/);
});

test("no receipt without a budget receipt the Allocator stamped", () => {
  assert.throws(() => buildHarnessReceipt({ change, verdict, budgetReceipt: { ...budgetReceipt, meta: { ...budgetReceipt.meta, producedBy: "cli-create" } }, stateId: "s", summary: "x", meta: META }), /Allocator/);
});

test("a commit that priced differently from its verdict is refused", () => {
  assert.throws(() => buildHarnessReceipt({ change, verdict: { ...verdict, price: budgetReceipt.totalCost + 1 }, budgetReceipt, stateId: "s", summary: "x", meta: META }), /price/);
});
