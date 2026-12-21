// #921: one pure function that turns any JSON artifact into a stable content id.
import assert from "node:assert/strict";
import { test } from "vitest";

import { canonicalizeArtifact, contentIdOf } from "../../packages/runtime/src/contracts/content-id.js";
import { sha256Hex } from "../../packages/runtime/src/contracts/sha256.js";

const utf8 = (text) => new TextEncoder().encode(text);

test("SHA-256 matches the known vectors", () => {
  assert.equal(sha256Hex(utf8("")), "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
  assert.equal(sha256Hex(utf8("abc")), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  assert.equal(sha256Hex(utf8("a".repeat(1000))), "41edece42d63e8d9bf515a9ba6932e1c20cbc9f5a5d134645adb5db1b9737ea3");
  // Multi-byte UTF-8: two- and three-byte characters and a four-byte emoji.
  assert.equal(sha256Hex(utf8("héllo wörld ✓ 😀")), "23e0a0c5e66366c058e29407717008da83f9004340e71ff074bb24bd4b80eb2a");
});

test("the id has the sha256:<64 hex> form", () => {
  assert.match(contentIdOf({ a: 1 }), /^sha256:[0-9a-f]{64}$/);
});

test("key order does not change the id, at any depth", () => {
  const a = { schema: "agon/X", meta: { id: "x", runId: "r" }, body: { z: [1, { b: 2, a: 1 }], y: { q: 1, p: { n: 2, m: 1 } } } };
  const b = { body: { y: { p: { m: 1, n: 2 }, q: 1 }, z: [1, { a: 1, b: 2 }] }, meta: { runId: "r", id: "x" }, schema: "agon/X" };
  assert.equal(contentIdOf(a), contentIdOf(b));
  assert.equal(canonicalizeArtifact(a), canonicalizeArtifact(b));
});

test("array order does change the id", () => {
  assert.notEqual(contentIdOf({ list: [1, 2] }), contentIdOf({ list: [2, 1] }));
});

test("canonical form has sorted keys and no whitespace", () => {
  assert.equal(canonicalizeArtifact({ b: [1, "x"], a: { d: null, c: true } }), '{"a":{"c":true,"d":null},"b":[1,"x"]}');
});

test("rejects what cannot round-trip through JSON", () => {
  class Thing { constructor() { this.a = 1; } }
  for (const [label, value] of [
    ["undefined", { a: undefined }],
    ["NaN", { a: Number.NaN }],
    ["Infinity", { a: Number.POSITIVE_INFINITY }],
    ["a Date", { a: new Date(0) }],
    ["a class instance", { a: new Thing() }],
    ["a function", { a: () => 1 }],
    ["undefined at the top", undefined],
  ]) {
    assert.throws(() => contentIdOf(value), /content id/i, label);
  }
});

test("an artifact has the same id after a JSON round trip", () => {
  const artifact = { schema: "agon/X", schemaVersion: 1, meta: { id: "x" }, values: [0.5, -3, "é", null, false, { k: [] }] };
  assert.equal(contentIdOf(JSON.parse(JSON.stringify(artifact))), contentIdOf(artifact));
});
