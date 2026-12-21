// #931: the harness session's three artifacts, their validators and fixtures.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "vitest";

import {
  HARNESS_CHANGE_SCHEMA,
  HARNESS_RECEIPT_SCHEMA,
  HARNESS_SCENARIO_SCHEMA,
  HARNESS_VERDICT_SCHEMA,
  harnessChangeId,
  resolveCapabilityProfile,
  validateHarnessChange,
  validateHarnessReceipt,
  validateHarnessScenario,
  validateHarnessVerdict,
} from "../../packages/runtime/src/contracts/harness.js";
import { REQUIRED_PERSONA_STAMPS } from "../../packages/runtime/src/contracts/persona-stamps.js";
import { formatToolArgumentErrors, validateToolArguments } from "../../packages/runtime/src/contracts/tool-arguments.js";

const ROOT = resolve(import.meta.dirname, "../..");
const FIXTURES = resolve(ROOT, "tests/fixtures/artifacts");
const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));

const VALIDATORS = {
  [HARNESS_CHANGE_SCHEMA]: validateHarnessChange,
  [HARNESS_VERDICT_SCHEMA]: validateHarnessVerdict,
  [HARNESS_RECEIPT_SCHEMA]: validateHarnessReceipt,
  [HARNESS_SCENARIO_SCHEMA]: validateHarnessScenario,
};

test("each harness artifact is stamped by its persona", () => {
  assert.equal(REQUIRED_PERSONA_STAMPS[HARNESS_CHANGE_SCHEMA], "orchestrator");
  assert.equal(REQUIRED_PERSONA_STAMPS[HARNESS_VERDICT_SCHEMA], "configurator");
  assert.equal(REQUIRED_PERSONA_STAMPS[HARNESS_RECEIPT_SCHEMA], "allocator");
  assert.equal(REQUIRED_PERSONA_STAMPS[HARNESS_SCENARIO_SCHEMA], "orchestrator");
});

for (const name of ["harness-change-v1-basic.json", "harness-verdict-v1-basic.json", "harness-receipt-v1-basic.json", "harness-scenario-v1-denied-then-built.json"]) {
  test(`fixture ${name} is valid`, () => {
    const artifact = readJson(resolve(FIXTURES, name));
    const result = VALIDATORS[artifact.schema](artifact);
    assert.deepEqual(result.errors, []);
    assert.equal(result.ok, true);
  });
}

const invalid = readdirSync(resolve(FIXTURES, "invalid")).filter((file) => file.startsWith("harness-"));
test("there are negative fixtures for all three artifacts", () => {
  for (const prefix of ["harness-change-", "harness-verdict-", "harness-receipt-", "harness-scenario-"]) {
    assert.ok(invalid.some((file) => file.startsWith(prefix)), `no invalid fixture for ${prefix}`);
  }
});

for (const name of invalid) {
  test(`invalid fixture ${name} is refused`, () => {
    const artifact = readJson(resolve(FIXTURES, "invalid", name));
    const validator = VALIDATORS[artifact.schema]
      || VALIDATORS[name.startsWith("harness-change") ? HARNESS_CHANGE_SCHEMA : name.startsWith("harness-verdict") ? HARNESS_VERDICT_SCHEMA : name.startsWith("harness-scenario") ? HARNESS_SCENARIO_SCHEMA : HARNESS_RECEIPT_SCHEMA];
    const result = validator(artifact);
    assert.equal(result.ok, false);
    assert.ok(result.errors.length > 0);
  });
}

test("a change whose id is not the content id of its request is refused", () => {
  const change = readJson(resolve(FIXTURES, "harness-change-v1-basic.json"));
  assert.equal(change.changeId, harnessChangeId({ kind: change.kind, args: change.args }));
  const tampered = { ...change, args: { ...change.args, budgetTokens: 99999 } };
  assert.match(validateHarnessChange(tampered).errors.join("\n"), /changeId/);
});

test("change id ignores key order of the request", () => {
  assert.equal(
    harnessChangeId({ kind: "author", args: { room: ["size=small"], budgetTokens: 500 } }),
    harnessChangeId({ args: { budgetTokens: 500, room: ["size=small"] }, kind: "author" }),
  );
});

test("capability profiles default to native tools and keep what they are given", () => {
  assert.deepEqual(resolveCapabilityProfile(), { nativeTools: true, forcedToolChoice: true, contextTokens: null, maxTurns: null });
  assert.equal(resolveCapabilityProfile({ nativeTools: false }).nativeTools, false);
  assert.equal(resolveCapabilityProfile({ contextTokens: 16384 }).contextTokens, 16384);
  assert.throws(() => resolveCapabilityProfile({ contextTokens: -1 }), /contextTokens/);
});

test("tool arguments are checked against the tool's JSON schema", () => {
  const schema = {
    type: "object",
    required: ["room"],
    properties: {
      room: { type: "array", items: { type: "string" } },
      budgetTokens: { type: "integer", minimum: 1 },
      grade: { type: "string", enum: ["H", "S"] },
    },
  };
  assert.deepEqual(validateToolArguments(schema, { room: ["size=small"] }), []);
  const errors = validateToolArguments(schema, { budgetTokens: 0, grade: "Q" });
  assert.deepEqual(formatToolArgumentErrors(errors), [
    "room is required",
    "budgetTokens must be >= 1 (got 0)",
    "grade must be one of: H, S (got \"Q\")",
  ]);
  const anyOf = { anyOf: [{ required: ["room"] }, { required: ["hazard"] }] };
  assert.deepEqual(formatToolArgumentErrors(validateToolArguments(anyOf, {})), ["arguments needs at least one of: room, hazard"]);
});
