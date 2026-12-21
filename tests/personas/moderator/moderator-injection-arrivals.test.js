// #933 (H3): the Moderator decides when and in what order a harness's injections reach the level.
import assert from "node:assert/strict";
import { test } from "vitest";

import { planInjectionArrivals } from "../../../packages/runtime/src/personas/moderator/controller.js";

test("everything queued lands at the next tick, withdrawals first, each in commit order", () => {
  const plan = planInjectionArrivals({
    tick: 7,
    queued: [
      { op: "add", id: "a1" },
      { op: "remove", id: "r1" },
      { op: "add", id: "a2" },
      { op: "remove", id: "r2" },
    ],
  });
  assert.deepEqual(plan.map((item) => item.id), ["r1", "r2", "a1", "a2"]);
  assert.ok(plan.every((item) => item.appliedAtTick === 7));
});

test("an unknown op is not applied, and the queue itself is never changed", () => {
  const queued = [{ op: "teleport", id: "x" }, { op: "add", id: "a" }];
  const plan = planInjectionArrivals({ tick: 1, queued });
  assert.deepEqual(plan.map((item) => item.id), ["a"]);
  assert.equal(queued[1].appliedAtTick, undefined);
});

test("the tick is required", () => {
  assert.throws(() => planInjectionArrivals({ queued: [] }), /tick/);
});
