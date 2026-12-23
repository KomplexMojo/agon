// #922: agon/ContentRef, a pointer from one artifact to another by content id.
import assert from "node:assert/strict";
import { test } from "vitest";
import { readFixture } from "../helpers/fixtures.js";
import { CONTENT_REF_SCHEMA } from "../../packages/runtime/src/contracts/artifacts.ts";
import { contentIdOf } from "../../packages/runtime/src/contracts/content-id.js";
import { validateContentRef } from "../../packages/runtime/src/contracts/content-refs.js";
import { REQUIRED_PERSONA_STAMPS } from "../../packages/runtime/src/contracts/persona-stamps.js";
import { filterSchemaCatalogEntries, schemaKindOf } from "../../packages/runtime/src/contracts/schema-catalog.js";

const valid = () => readFixture("content-ref-v1-basic.json");

test("the basic fixture is a valid ContentRef", () => {
  assert.equal(valid().schema, CONTENT_REF_SCHEMA);
  assert.deepEqual(validateContentRef(valid()), { ok: true, errors: [] });
});

test("an id made by contentIdOf is accepted", () => {
  assert.equal(validateContentRef({ ...valid(), contentId: contentIdOf({ any: "artifact" }) }).ok, true);
});

for (const [name, message] of [
  ["content-ref-v1-missing-content-id.json", /contentId/],
  ["content-ref-v1-wrong-prefix.json", /contentId/],
  ["content-ref-v1-uppercase-hex.json", /contentId/],
  ["content-ref-v1-wrong-length.json", /contentId/],
  ["content-ref-v2.json", /schemaVersion/],
]) {
  test(`invalid fixture ${name} is refused, for that reason only`, () => {
    const result = validateContentRef(readFixture(`invalid/${name}`));
    assert.equal(result.ok, false);
    assert.equal(result.errors.length, 1);
    assert.match(result.errors[0], message);
  });
}

test("the target is named by an agon schema and a positive whole version, and meta is required", () => {
  for (const [change, message] of [
    [{ targetSchema: "SimConfig" }, /targetSchema/],
    [{ targetSchema: "agon/" }, /targetSchema/],
    [{ targetSchema: undefined }, /targetSchema/],
    [{ targetSchemaVersion: 0 }, /targetSchemaVersion/],
    [{ targetSchemaVersion: "1" }, /targetSchemaVersion/],
    [{ meta: undefined }, /meta/],
    [{ meta: { ...valid().meta, runId: " " } }, /meta\.runId/],
  ]) {
    const result = validateContentRef({ ...valid(), ...change });
    assert.equal(result.ok, false);
    assert.match(result.errors.join("; "), message);
  }
});

test("a value that is not an object is refused, not thrown on", () => {
  for (const value of [null, undefined, "sha256:x", []]) assert.equal(validateContentRef(value).ok, false);
});

test("it is catalogued, and no single persona is required to stamp it", () => {
  assert.equal(schemaKindOf(CONTENT_REF_SCHEMA), "persisted_artifact");
  assert.equal(filterSchemaCatalogEntries({ schemaRefs: [{ schema: CONTENT_REF_SCHEMA, schemaVersion: 1 }] }).length, 1);
  assert.equal(CONTENT_REF_SCHEMA in REQUIRED_PERSONA_STAMPS, false);
});

// ## TODO: Test Permutations
// - a contentId with a non-hex character or surrounding whitespace is refused
// - targetSchemaVersion 1.5 is refused
// - meta without createdAt or producedBy is refused
