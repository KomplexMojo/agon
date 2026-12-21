// #931: the Orchestrator takes a harness request in as a HarnessChange (request intake).
import assert from "node:assert/strict";
import { test } from "vitest";

import { buildHarnessChange } from "../../../packages/runtime/src/personas/orchestrator/controller.js";
import { harnessChangeId, validateHarnessChange } from "../../../packages/runtime/src/contracts/harness.js";

const META = { id: "s1-change-1", runId: "s1", createdAt: "2026-12-21T00:00:00.000Z" };

test("a request becomes a stamped, content-addressed change", () => {
  const args = { room: ["size=small;count=1"], budgetTokens: 600 };
  const change = buildHarnessChange({ args, basisStateId: "sha256:abc", meta: META });
  assert.equal(change.meta.producedBy, "orchestrator");
  assert.equal(change.kind, "author");
  assert.equal(change.changeId, harnessChangeId({ kind: "author", args }));
  assert.deepEqual(validateHarnessChange(change).errors, []);
});

test("a change does not share the caller's argument object", () => {
  const args = { room: ["size=small"] };
  const change = buildHarnessChange({ args, basisStateId: "sha256:abc", meta: META });
  args.room.push("size=large");
  assert.deepEqual(change.args.room, ["size=small"]);
});

test("a caller cannot stamp the change as another persona", () => {
  const change = buildHarnessChange({ args: {}, basisStateId: "sha256:abc", meta: { ...META, producedBy: "director" } });
  assert.equal(change.meta.producedBy, "orchestrator");
});

test("an unknown kind, non-object args or args that cannot round-trip through JSON are refused", () => {
  assert.throws(() => buildHarnessChange({ kind: "teleport", args: {}, basisStateId: "s", meta: META }), /kind/);
  assert.throws(() => buildHarnessChange({ args: ["room"], basisStateId: "s", meta: META }), /args/);
  assert.throws(() => buildHarnessChange({ args: { seed: Number.NaN }, basisStateId: "s", meta: META }), /content id/i);
});
