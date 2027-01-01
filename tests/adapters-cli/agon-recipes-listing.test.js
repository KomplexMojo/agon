// #1244: `agon recipes` lists every kind in text, encounter rows included (it crashed when they had no printer).
import { test } from "vitest";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

test("the text listing prints encounter recipes and exits clean", () => {
  const run = spawnSync("node", ["packages/adapters-cli/src/cli/agon.mjs", "recipes"], { encoding: "utf8" });
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.match(run.stdout, /boss-with-minions\s+encounter/);
});

// ## TODO: Test Permutations
