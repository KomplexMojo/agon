// #931: the Configurator judges a harness change from the authoring outcome, and asks when it should.
import assert from "node:assert/strict";
import { test } from "vitest";

import { buildHarnessVerdict } from "../../../packages/runtime/src/personas/configurator/controller.js";
import { validateHarnessVerdict } from "../../../packages/runtime/src/contracts/harness.js";

const META = { id: "s1-verdict-1", runId: "s1", createdAt: "2026-12-21T00:00:00.000Z" };
const change = (args) => ({ changeId: "sha256:c1", kind: "author", args });
const receipt = { schema: "agon/BudgetReceiptArtifact", totalCost: 79, remaining: 2421, status: "approved" };

test("an accepted build is valid, priced from the Allocator's receipt", () => {
  const verdict = buildHarnessVerdict({
    change: change({ room: ["size=small"] }), stateId: "sha256:s0", meta: META,
    outcome: { ok: true, budgetReceipt: receipt, warnings: ["w"] },
  });
  assert.equal(verdict.meta.producedBy, "configurator");
  assert.equal(verdict.valid, true);
  assert.equal(verdict.price, 79);
  assert.deepEqual(verdict.budget, { granted: 2500, remainingAfter: 2421 });
  assert.deepEqual(verdict.warnings, ["w"]);
  assert.deepEqual(verdict.ask, []);
  assert.deepEqual(validateHarnessVerdict(verdict).errors, []);
});

test("an estimate stands in for a receipt the host could not return", () => {
  const verdict = buildHarnessVerdict({
    change: change({ room: ["size=small"] }), stateId: "sha256:s0", meta: META,
    outcome: { ok: true, estimate: { granted: 600, price: 120, remaining: 480 } },
  });
  assert.equal(verdict.price, 120);
  assert.deepEqual(verdict.budget, { granted: 600, remainingAfter: 480 });
});

test("a refusal is invalid, carries the engine's words and has no price", () => {
  const verdict = buildHarnessVerdict({
    change: change({ room: ["size=nope"] }), stateId: "sha256:s0", meta: META,
    outcome: { ok: false, errors: ["room size must be small, medium or large"] },
  });
  assert.equal(verdict.valid, false);
  assert.deepEqual(verdict.errors, ["room size must be small, medium or large"]);
  assert.equal(verdict.price, null);
  assert.deepEqual(verdict.ask, []);
  assert.deepEqual(validateHarnessVerdict(verdict).errors, []);
});

test("an over-budget refusal asks whether to raise the budget or cut the request", () => {
  const verdict = buildHarnessVerdict({
    change: change({ room: ["size=small"], budgetTokens: 10 }), stateId: "sha256:s0", meta: META,
    outcome: { ok: false, errors: ["create infeasible (insufficient_budget): hard budget is 10 tokens but minimum required spend is 91 tokens."] },
  });
  assert.equal(verdict.ask.length, 1);
  assert.match(verdict.ask[0], /budget/i);
  assert.match(verdict.ask[0], /10/);
});

test("a request that names nothing to build asks what the level should contain", () => {
  const verdict = buildHarnessVerdict({
    change: change({ text: "a scary dungeon" }), stateId: "sha256:s0", meta: META,
    outcome: { ok: false, errors: ["nothing authored"] },
  });
  assert.equal(verdict.ask.length, 1);
  assert.match(verdict.ask[0], /room, hazard, resource, delver or warden/);
});

test("a refusal with no words still names an error", () => {
  const verdict = buildHarnessVerdict({ change: change({ room: ["x"] }), stateId: "s", meta: META, outcome: { ok: false } });
  assert.deepEqual(verdict.errors, ["the engine refused the change without a reason"]);
});
