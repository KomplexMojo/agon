/**
 * #976: the tokens spent on each element, summed from the receipt's own lines. The Allocator is the
 * only reader that totals them, so a client never adds up a price.
 */
"use strict";

const assert = require("node:assert/strict");

const line = (id, totalCost, over = {}) => ({ id: "line", kind: "actor", quantity: 1, unitCost: totalCost, totalCost, status: "approved",
  ...(id ? { subjectRef: { id, schema: "agon/ActorArtifact", schemaVersion: 1 } } : {}), ...over });

async function persona() {
  const { createAllocatorPersona } = await import("../../../packages/runtime/src/personas/allocator/persona.js");
  return createAllocatorPersona({ clock: () => "2026-12-22T00:00:00.000Z" });
}

test("elementTokenCosts sums each element's lines and leaves out lines that name nobody", async () => {
  const allocator = await persona();
  const receipt = { lineItems: [line("guard-1", 5), line("hazard_1", 40), line("guard-1", 134), line(null, 9)] };
  assert.deepEqual(allocator.elementTokenCosts(receipt), { "guard-1": 139, hazard_1: 40 });
});

test("elementTokenCosts of no receipt is empty: unknown is not zero", async () => {
  const allocator = await persona();
  assert.deepEqual(allocator.elementTokenCosts(null), {});
  assert.deepEqual(allocator.elementTokenCosts({}), {});
});

// ## TODO: Test Permutations
// - a line with a non-numeric totalCost adds nothing
// - an element whose lines are all free totals 0, and is present
