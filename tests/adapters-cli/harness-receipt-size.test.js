// #955: the summary names everything built, and the tool answer carries totals, not every line.
import assert from "node:assert/strict";
import { test } from "vitest";

import { createInProcessAuthorHost, describeBuild } from "../../packages/adapters-cli/src/adapters/harness/index.js";
import { condenseHarnessReceipt } from "../../packages/runtime/src/personas/allocator/controller.js";

const LEVEL = {
  room: ["size=large;count=2"],
  hazard: ["affinity=fire;expression=emit;proximityRadius=2"],
  resource: ["permanenceMode=level;vital=health;delta=5"],
  delver: ["count=1;affinity=fire;motivation=user_controlled"],
  warden: ["count=2;affinity=water;motivation=defending"],
  budgetTokens: 20000,
};

async function build() {
  return createInProcessAuthorHost({ seed: 3 })(LEVEL, { dryRun: true, runId: "r955", createdAt: "2026-12-21T00:00:00.000Z" });
}

test("the summary counts every element kind built", async () => {
  const outcome = await build();
  assert.match(outcome.summary, /^2 room, 1 delver, 2 warden, 1 hazard, 1 resource, total cost \d+ tokens$/);
  assert.equal(describeBuild(undefined), "nothing recorded");
});

test("a condensed receipt keeps the totals and drops the priced lines", async () => {
  const { budgetReceipt } = await build();
  const small = condenseHarnessReceipt({ price: budgetReceipt.totalCost, budgetReceipt });
  assert.equal(small.budgetReceipt, undefined);
  assert.equal(small.budget.lineItemCount, budgetReceipt.lineItems.length);
  assert.equal(Object.values(small.budget.byCategory).reduce((sum, value) => sum + value, 0), budgetReceipt.totalCost);
  assert.equal(condenseHarnessReceipt({ price: 0, budgetReceipt: null }).budget, null);
});

// ## TODO: Test Permutations
