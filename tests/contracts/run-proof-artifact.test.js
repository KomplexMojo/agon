// #924: agon/RunProof, what an attester needs to replay a run and check its result.
import assert from "node:assert/strict";
import { test } from "vitest";
import { readFixture } from "../helpers/fixtures.js";
import { RUN_PROOF_SCHEMA, RUN_SUMMARY_SCHEMA } from "../../packages/runtime/src/contracts/artifacts.ts";
import { LEVEL_OUTCOMES } from "../../packages/runtime/src/contracts/objectives.js";
import { REQUIRED_PERSONA_STAMPS, personaStampViolations } from "../../packages/runtime/src/contracts/persona-stamps.js";
import { validateRunProof } from "../../packages/runtime/src/contracts/run-proof.js";
import { filterSchemaCatalogEntries, schemaKindOf } from "../../packages/runtime/src/contracts/schema-catalog.js";
import { evaluateLevelObjectives } from "../../packages/runtime/src/personas/moderator/controller.js";

const valid = () => readFixture("run-proof-v1-basic.json");

test("the basic fixture is a valid RunProof, and a schema of its own", () => {
  assert.equal(valid().schema, RUN_PROOF_SCHEMA);
  assert.notEqual(RUN_PROOF_SCHEMA, RUN_SUMMARY_SCHEMA);
  assert.deepEqual(validateRunProof(valid()), { ok: true, errors: [] });
});

test("the price list, receipt and execution policy are optional; the level is not", () => {
  const { priceList, budgetReceipt, ...bare } = valid();
  assert.deepEqual(validateRunProof(bare).errors, []);
  for (const key of ["simConfig", "initialState"]) {
    assert.deepEqual(validateRunProof({ ...valid(), [key]: undefined }).errors, [`${key} is required`]);
  }
});

for (const [name, message] of [
  ["bad-hash", /finalStateHash/],
  ["missing-seed", /seed/],
  ["unknown-outcome", /outcome\.status/],
  ["negative-ticks", /^ticks/],
  ["wrong-stamp", /producedBy/],
  ["swapped-refs", /simConfig must point at agon\/SimConfigArtifact/],
]) {
  test(`invalid fixture ${name} is refused, for that reason only`, () => {
    const result = validateRunProof(readFixture(`invalid/run-proof-v1-${name}.json`));
    assert.equal(result.ok, false);
    assert.equal(result.errors.length, 1);
    assert.match(result.errors[0], message);
  });
}

test("a broken ref is reported under the input it belongs to", () => {
  const proof = valid();
  proof.budgetReceipt.contentId = "sha256:short";
  assert.match(validateRunProof(proof).errors.join("; "), /^budgetReceipt: contentId/);
});

test("the outcome cannot come after the run ended", () => {
  assert.match(validateRunProof({ ...valid(), outcome: { status: "won", tick: 13 } }).errors.join("; "), /after the last tick/);
});

test("an undecided outcome is dated at the last tick", () => {
  assert.match(validateRunProof({ ...valid(), outcome: { status: "playing", tick: 3 } }).errors.join("; "), /last tick/);
  assert.equal(validateRunProof({ ...valid(), outcome: { status: "playing", tick: 12 } }).ok, true);
});

test("an execution policy ref must target an ExecutionPolicy", () => {
  const policy = { ...valid().simConfig, targetSchema: "agon/ExecutionPolicy" };
  assert.deepEqual(validateRunProof({ ...valid(), executionPolicy: policy }).errors, []);
  assert.equal(validateRunProof({ ...valid(), executionPolicy: valid().simConfig }).ok, false);
});

test("the outcome words are the Moderator's own verdicts", () => {
  const verdicts = [{}, { exitedAt: { seat: 1 } }, { defeatedAt: { seat: 1 } }]
    .map((facts) => evaluateLevelObjectives({ simConfig: {}, tick: 1, seatId: "seat", ...facts }).outcome);
  assert.deepEqual(verdicts, [...LEVEL_OUTCOMES]);
});

test("it is catalogued, and the Annotator must stamp it", () => {
  assert.equal(schemaKindOf(RUN_PROOF_SCHEMA), "persisted_artifact");
  assert.equal(filterSchemaCatalogEntries({ schemaRefs: [{ schema: RUN_PROOF_SCHEMA, schemaVersion: 1 }] }).length, 1);
  assert.equal(REQUIRED_PERSONA_STAMPS[RUN_PROOF_SCHEMA], "annotator");
  assert.equal(personaStampViolations([readFixture("invalid/run-proof-v1-wrong-stamp.json")]).length, 1);
});

// ## TODO: Test Permutations
// - a proof that is null, a string or a list is refused, not thrown on
// - seed NaN is refused; seed 0 is accepted
// - ticks 0 with outcome { status: "playing", tick: 0 } is accepted
