import assert from "node:assert/strict";
import { configurator } from "../helpers/winnability-levels.mjs";
import { buildWinnableProblem } from "../../scripts/testing/winnability-z3-problem.mjs";
import { keepZ3Nodes, VERDICT_RULE, winnableCases } from "../../scripts/testing/winnability-ledger.mjs";
import { validateConstraintProblem } from "../../packages/runtime/src/contracts/constraint-problem.js";

/**
 * #304 — keeps the recorded ledger honest: the Z3 encoding it measured still says what core says, so the
 * "reject" on docs/design/winnability-solver-ledger.md stays a verdict on the solver and not on a stale model.
 * The full run is `node scripts/testing/winnability-ledger.mjs`.
 */

test("the encoding and the search over core agree where health, mana or neither decides", async () => {
  const cases = winnableCases("small").filter(({ id }) => id.startsWith("small wind field, wind push"));
  keepZ3Nodes();
  const { createHybridConstraintSolverAdapter } = await import("../../packages/adapters-cli/src/adapters/z3/index.js");
  const adapter = createHybridConstraintSolverAdapter();
  const answers = [];
  for (const { level, withinTurns } of cases) {
    const { problem } = buildWinnableProblem({ ...level, withinTurns });
    assert.deepEqual(validateConstraintProblem(problem).errors, []);
    const result = await adapter.solve({ problem });
    const searched = configurator.checkLevelWinnable({ ...level, withinTurns, nameLimits: false }).status;
    assert.equal(result.status === "fulfilled" ? "winnable" : result.status === "unsat" ? "not_winnable" : result.status, searched);
    answers.push(searched);
  }
  assert.deepEqual([...new Set(answers)].sort(), ["not_winnable", "winnable"], "the cases cover both answers");
}, 30_000);

test("the ledger covers every harmful kind and both sides of its pair, under the rule written before it ran", () => {
  assert.deepEqual(VERDICT_RULE, { minSolverBetterFraction: 0.1, maxFallbackBetter: 0 });
  const ids = winnableCases("all").map(({ id }) => id);
  assert.equal(new Set(ids).size, ids.length);
  for (const [field, opposite] of [["fire", "water"], ["earth", "wind"], ["decay", "growth"], ["corrode", "fortify"], ["dark", "light"]]) {
    for (const held of [field, opposite]) assert.ok(ids.some((id) => id.startsWith(`small ${field} field, ${held} push`)), `${field} against ${held}`);
  }
});
