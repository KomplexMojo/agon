// #1010, #1012: whether two runs did the same thing, and what each actor lost, from their frames.
import assert from "node:assert/strict";
import { test } from "vitest";
import { compareRunFrames, damageFromFrames, firstDifference } from "../../packages/runtime/src/commands/run-helpers.js";

const frame = (tick, changes = {}) => ({ schema: "agon/TickFrame", schemaVersion: 1, meta: { id: `f${tick}`, runId: "r", createdAt: "t" },
  tick, phase: "execute", phaseDetail: "apply", acceptedActions: [], ...changes });

test("ids and timestamps are not a difference; what the run did is", () => {
  const renamed = { ...frame(1), meta: { id: "other", runId: "r2", createdAt: "later" } };
  assert.equal(compareRunFrames([frame(1)], [renamed]).match, true);
  for (const changes of [
    { acceptedActions: [{ kind: "wait", actorId: "a", tick: 1 }] },
    { preCoreRejections: [{ reason: "BlockedByWall" }] },
    { emittedEffects: [{ kind: "log" }] },
    { emittedSnapshot: { view: { registry: { actors: [] } } } },
  ]) {
    const { match, firstMismatch } = compareRunFrames([frame(1), frame(2)], [frame(1), frame(2, changes)]);
    assert.equal(match, false, Object.keys(changes)[0]);
    assert.equal(firstMismatch.tick, 2);
    assert.ok(firstMismatch.difference.path.startsWith(changes.emittedSnapshot ? "registry" : Object.keys(changes)[0]));
  }
});

test("a longer run is a mismatch at its first extra frame", () => {
  const { mismatches, firstMismatch } = compareRunFrames([frame(1)], [frame(1), frame(2), frame(3)]);
  assert.equal(mismatches, 2);
  assert.deepEqual([firstMismatch.reason, firstMismatch.tick, firstMismatch.expected], ["missing_expected_frame", 2, null]);
});

test("firstDifference names the path, and reads absent as undefined", () => {
  assert.equal(firstDifference({ a: 1, b: undefined }, { a: 1 }), null);
  assert.deepEqual(firstDifference({ a: [{ b: 1 }, { b: 2 }] }, { a: [{ b: 1 }, { b: 3 }] }), { path: "a[1].b", expected: 2, actual: 3 });
  assert.deepEqual(firstDifference({ a: null }, { a: {} }), { path: "a", expected: null, actual: {} });
  assert.equal(firstDifference([], {}).path, "");
});

test("damage is the net loss to others, over all vitals", () => {
  const vital = (targetId, delta, regen) => ({ event: "vital", targetId, vital: "health", delta, regen });
  const log = [vital("a", -4, 1), vital("a", 2, 2), vital("b", -1, 0), { event: "move", sourceId: "a" }];
  const { total, byActorId } = damageFromFrames([frame(1), { tick: 1, phaseDetail: "emit", telemetry: { battleLog: log } }]);
  assert.deepEqual([total, byActorId.get("a"), byActorId.get("b")], [6, 5, 1]);
});

test("a run recorded before #1006 counts a tick once, from its whole first copy", () => {
  const vital = { event: "vital", targetId: "a", vital: "health", delta: -4, regen: 0 };
  // The second copy lacked the field entry, which shifted every id after it.
  const first = [{ meta: { id: "1" }, event: "field", targetId: "a" }, { meta: { id: "2" }, ...vital }];
  const second = [{ meta: { id: "1" }, ...vital }];
  assert.equal(damageFromFrames([{ tick: 2, telemetry: [{ battleLog: first }, { battleLog: second }] }]).total, 4);
});

test("a run with no battle log has no damage to report, which is not zero", () => {
  assert.equal(damageFromFrames([frame(1), { tick: 1, telemetry: null }]), null);
  assert.equal(damageFromFrames([{ tick: 1, telemetry: { battleLog: [] } }]).total, 0);
});

// ## TODO: Test Permutations
// - a frame whose tick differs is reported at the expected run's tick
// - two empty runs match
