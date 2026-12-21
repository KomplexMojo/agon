// #948: the harness hosts the same solver adapter as `agon create`, so placement tactics build.
import assert from "node:assert/strict";
import { test } from "vitest";

import { createInProcessAuthorHost } from "../../packages/adapters-cli/src/adapters/harness/index.js";
import { createSolverAdapter } from "../../packages/adapters-cli/src/cli/commands/shared.mjs";

const ARGS = { room: ["size=medium;count=3"], resource: ["permanenceMode=consumable;vital=health;delta=5"],
  delver: ["count=1;affinity=wind;motivation=exploring"], tactics: ["minefield;hazards=3"], seed: 4 };
const CTX = { dryRun: true, runId: "wiring-1", createdAt: "2026-12-21T00:00:00.000Z" };

test("a minefield tactic builds through the harness author host once it hosts the solver", async () => {
  const withSolver = await createInProcessAuthorHost({ adapter: await createSolverAdapter({}) })(ARGS, CTX);
  assert.equal(withSolver.ok, true, JSON.stringify(withSolver.errors));
});

test("with no adapter the same request is refused (the bug this guards)", async () => {
  const bare = await createInProcessAuthorHost()(ARGS, CTX);
  assert.equal(bare.ok, false);
  assert.match(bare.errors.join(" "), /solver/);
});
