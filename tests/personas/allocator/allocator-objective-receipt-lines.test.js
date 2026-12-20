/**
 * #893 item 2 — objectives are free (#867), and the receipt lists them: one zero-cost line per
 * objective, so a reader of the receipt sees what the level asks of the player. Totals unchanged.
 */
"use strict";

const assert = require("node:assert/strict");

const RECEIPT = Object.freeze({
  schema: "agon/BudgetReceiptArtifact",
  schemaVersion: 1,
  meta: { id: "receipt_1" },
  status: "approved",
  totalCost: 12,
  remaining: 88,
  lineItems: [{ id: "actor_spawn", kind: "actor", quantity: 1, unitCost: 12, totalCost: 12, status: "approved" }],
});

const OBJECTIVES = [
  { id: "objective_1", kind: "reach_exit", params: {}, required: true },
  { id: "objective_2", kind: "survive", params: { ticks: 30 }, required: false },
];

async function persona() {
  const { createAllocatorPersona } = await import("../../../packages/runtime/src/personas/allocator/persona.js");
  return createAllocatorPersona({ clock: () => "2026-12-20T00:00:00.000Z" });
}

test("withObjectiveLines appends one free line per objective and leaves the totals alone", async () => {
  const allocator = await persona();
  const next = allocator.withObjectiveLines({ receipt: RECEIPT, objectives: OBJECTIVES });
  assert.equal(next.totalCost, 12);
  assert.equal(next.remaining, 88);
  assert.equal(next.status, "approved");
  const lines = next.lineItems.filter((line) => line.kind === "objective");
  assert.deepEqual(lines.map((line) => line.id), ["objective:objective_1", "objective:objective_2"]);
  for (const line of lines) {
    assert.equal(line.unitCost, 0);
    assert.equal(line.totalCost, 0);
    assert.equal(line.status, "approved");
  }
  assert.deepEqual(lines[1].detail, { objectiveKind: "survive", required: false });
  assert.equal(RECEIPT.lineItems.length, 1, "the input receipt is not mutated");
});

test("withObjectiveLines returns the receipt unchanged when there are no objectives or no receipt", async () => {
  const allocator = await persona();
  assert.equal(allocator.withObjectiveLines({ receipt: RECEIPT, objectives: [] }), RECEIPT);
  assert.equal(allocator.withObjectiveLines({ receipt: RECEIPT }), RECEIPT);
  assert.equal(allocator.withObjectiveLines({ receipt: null, objectives: OBJECTIVES }), null);
});

// ## TODO: Test Permutations
// - a receipt that already lists an objective line is not given a second one
