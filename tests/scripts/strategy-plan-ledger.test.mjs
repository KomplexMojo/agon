import assert from "node:assert/strict";
import {
  CASE_SETS, STRATEGY_PLAN_VERDICT, bestByEnumeration, createZ3Planner, encounter, goalsForRole, greedyAsPlan, judge,
  outcomeRank, planProblem, play, rolesFromAssignments,
} from "../../scripts/testing/strategy-plan-ledger.mjs";
import { createHybridConstraintSolverAdapter } from "../../packages/adapters-cli/src/adapters/z3/index.js";

/**
 * #303 — keeps the recorded "reject" on docs/design/strategy-plan-ledger.md a verdict on the plan: the
 * plan reaches the Actor, its channel is no handicap, and Z3 solves the problem as stated. The full run is
 * `node scripts/testing/strategy-plan-ledger.mjs`.
 */
const NUMBERS = [0, 1, 3, 5, 8];
const actorsOf = (number) => encounter(number).level.initialState.actors;

test("the greedy rule dealt through the plan's channel ends as the greedy side does", async () => {
  for (const number of NUMBERS) {
    const greedy = await play(encounter(number));
    const dealt = await play(encounter(number), async (actors) => greedyAsPlan(actors), { everyTick: true });
    assert.ok(dealt.plans > 1, `encounter ${number} was planned`);
    assert.deepEqual(outcomeRank(dealt), outcomeRank(greedy), `encounter ${number}`);
  }
}, 60_000);

test("Z3 answers the assignment as a plain loop over it does, and the Actor follows the answer", async () => {
  const adapter = createHybridConstraintSolverAdapter();
  let changed = 0;
  for (const number of NUMBERS) {
    const problem = planProblem(actorsOf(number));
    const result = await adapter.solve({ problem: { ...problem, domain: "configurator_satisfiability" } });
    const loop = bestByEnumeration(problem);
    assert.equal(result.status, "fulfilled");
    assert.deepEqual(result.model.objectiveValues, [loop.worth, loop.steps], `encounter ${number}`);
    assert.deepEqual(Object.keys(rolesFromAssignments(result.model.assignments)).sort(), [...problem.context.companions].sort());

    const seen = [];
    const planned = await play(encounter(number), createZ3Planner(seen, { adapter }));
    assert.ok(seen.length > 0 && seen.every((entry) => entry.agrees));
    assert.ok(Object.keys(planned.progress).length > 0, "the companions keep progress on the plan's goals");
    if (JSON.stringify(outcomeRank(planned)) !== JSON.stringify(outcomeRank(await play(encounter(number))))) changed += 1;
  }
  assert.ok(changed > 0, "a plan that never changes how an encounter ends was not followed");
}, 60_000);

test("a solver with no answer leaves the companions on their own Strategy", async () => {
  const deferring = { solve: async () => ({ status: "deferred", reason: "test" }) };
  const played = await play(encounter(1), createZ3Planner([], { adapter: deferring }));
  assert.equal(played.plans, 0);
  assert.deepEqual(outcomeRank(played), outcomeRank(await play(encounter(1))));
}, 60_000);

test("a striker goes on to the other wardens; a guard and a bait get the Actor's own goals", () => {
  const actors = actorsOf(1);
  const strike = goalsForRole("strike:t2", actors);
  assert.deepEqual(strike[0], { kind: "defeat", target: "t2" });
  assert.deepEqual(strike.map((goal) => goal.target).sort(), ["t1", "t2", "t3"]);
  assert.deepEqual(goalsForRole("guard", actors), [{ kind: "guard", target: "ward", radius: 2 }]);
  assert.deepEqual(goalsForRole("bait", actors), [{ kind: "survive", distance: 3 }]);
});

test("the verdict set is apart from the tuning set and carries both sides of every opposed pair", () => {
  const { tuning, verdict } = CASE_SETS;
  assert.ok(tuning.from + tuning.count <= verdict.from);
  const sides = { external: new Set(), dungeon: new Set() };
  for (let index = 0; index < verdict.count; index += 1) {
    for (const actor of actorsOf(verdict.from + index)) for (const { kind } of actor.affinities) sides[actor.alignment].add(kind);
  }
  for (const [side, kinds] of Object.entries(sides)) {
    for (const pair of [["fire", "water"], ["earth", "wind"], ["growth", "decay"], ["corrode", "fortify"], ["light", "dark"]]) {
      for (const kind of pair) assert.ok(kinds.has(kind), `${side} carries ${kind}`);
    }
  }
});

test("the rule written before the run can say yes and no", async () => {
  assert.deepEqual(STRATEGY_PLAN_VERDICT, { minSolverBetterFraction: 0.10, maxFallbackBetterFraction: 0.05 });
  const rows = (better, worse) => Array.from({ length: 100 }, (_, index) => ({ greedy: [1], planned: [index < better ? 2 : index < better + worse ? 0 : 1] }));
  assert.equal((await judge(rows(10, 5))).verdict, "adopt");
  assert.equal((await judge(rows(9, 0))).verdict, "reject");
  assert.equal((await judge(rows(50, 6))).verdict, "reject");
});

// ## TODO: Test Permutations
// - a warden standing within three tiles of the ward forces exactly one guard, unless one companion is left
// - an encounter with every warden down, or every companion down, poses no problem (planProblem returns null)
