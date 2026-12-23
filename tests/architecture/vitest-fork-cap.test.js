import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import config, { forkCap } from "../../vitest.config.mjs";

/**
 * #1046 — with six forks on 4 cores, workers sometimes timed out reporting to Vitest's main process
 * ("Timeout calling onTaskUpdate"), and the run exited 1 with every test passing.
 */
test("the fork cap leaves a core for the main process and never passes six", () => {
  assert.deepEqual([1, 2, 4, 7, 12, 64].map(forkCap), [1, 1, 3, 6, 6, 6]);
});

test("the suite runs under that cap here, and CI does not carry a second one", () => {
  assert.equal(config.test.poolOptions.forks.maxForks, forkCap(availableParallelism()));
  assert.doesNotMatch(readFileSync(new URL("../../.github/workflows/ci.yml", import.meta.url), "utf8"), /maxForks/);
});
