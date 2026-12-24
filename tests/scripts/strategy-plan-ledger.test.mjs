import assert from "node:assert/strict";
import {
  BORROWED_DOMAIN, CASE_SETS, STRATEGY_PLAN_VERDICT, bestByEnumeration, createZ3Planner, encounter, goalsForRole, greedyAsPlan, hitOn, judge,
  outcomeRank, planProblem, play, rolesFromAssignments,
} from "../../scripts/testing/strategy-plan-ledger.mjs";
import { OPPOSED_PAIRS } from "../../scripts/testing/logic-affinity-pair-order.mjs";
import { createHybridConstraintSolverAdapter } from "../../packages/adapters-cli/src/adapters/z3/index.js";

/**
 * #303 — keeps the recorded "reject" on docs/design/strategy-plan-ledger.md a verdict on the plan: the
 * plan reaches the Actor, its estimate treats every kind alike, and Z3 solves the problem as stated. The full run is
 * `node scripts/testing/strategy-plan-ledger.mjs`.
 */
const NUMBERS = [2000, 2002, 2003, 2005, 2009];
const actorsOf = (number) => encounter(number).level.initialState.actors;

// A subset: over the whole verdict set 15 of 140 end differently (see the page).
// 2008 was in the sample until #1147 and #1129 changed how its fight goes.
test("the greedy rule dealt through the plan's channel ends a sample of encounters as greed does", async () => {
  for (const number of NUMBERS) {
    const greedy = await play(encounter(number));
    const dealt = await play(encounter(number), async (actors) => greedyAsPlan(actors), { everyTick: true });
    assert.ok(dealt.plans > 1, `encounter ${number} was planned`);
    assert.deepEqual(outcomeRank(dealt), outcomeRank(greedy), `encounter ${number}`);
  }
}, 60_000);

// Since #1119 a badly hurt companion on its own goal retreats, and one under the plan's orders does not. The
// same side wins either way; retreating costs it a companion and a turn. Which encounters part moves with the
// order actors resolve in (#1129): 2001 no longer parts.
test("retreating is one place the two part: encounter 2028 ends worse on the companions' own goals", async () => {
  const own = outcomeRank(await play(encounter(2028)));
  const dealt = outcomeRank(await play(encounter(2028), async (actors) => greedyAsPlan(actors), { everyTick: true }));
  assert.deepEqual(own, [1, 1, 2, 31]);
  assert.deepEqual(dealt, [1, 2, 2, 32]);
}, 60_000);

test("Z3 answers the assignment as a plain loop over it does, and the Actor follows the answer", async () => {
  const adapter = createHybridConstraintSolverAdapter();
  let changed = 0;
  for (const number of NUMBERS) {
    const problem = planProblem(actorsOf(number));
    const result = await adapter.solve({ problem: { ...problem, domain: BORROWED_DOMAIN } });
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
  const played = await play(encounter(2001), createZ3Planner([], { adapter: deferring }));
  assert.equal(played.plans, 0);
  assert.deepEqual(outcomeRank(played), outcomeRank(await play(encounter(2001))));
}, 60_000);

test("a striker goes on to the other wardens; a guard and a bait get the Actor's own goals", () => {
  const actors = actorsOf(2001);
  const strike = goalsForRole("strike:t2", actors);
  assert.deepEqual(strike[0], { kind: "defeat", target: "t2" });
  assert.deepEqual(strike.map((goal) => goal.target).sort(), actors.filter((actor) => actor.alignment === "dungeon").map((actor) => actor.id).sort());
  assert.deepEqual(goalsForRole("guard", actors), [{ kind: "guard", target: "ward", radius: 3 }]);
  assert.deepEqual(goalsForRole("bait", actors), [{ kind: "survive", distance: 3 }]);
});

test("a hit is worth the health it leads to: the pool before it counts, and no harmful kind is favoured", () => {
  const pool = (current) => ({ current, max: 50, regen: 0 });
  const target = (pools = {}) => ({ id: "b", lifecycle: "alive", affinities: [], capabilities: {},
    vitals: { health: pool(20), mana: pool(5), stamina: pool(5), durability: pool(5), ...pools } });
  const caster = (kind, expression = "push") => ({ id: "a", affinities: [{ kind, expression, stacks: 1, intensity: 2 }] });
  const shares = ["fire", "water", "earth", "wind", "corrode", "dark"].map((kind) => hitOn(caster(kind), target()).share);
  assert.deepEqual(new Set(shares), new Set([8 / 25]));
  assert.equal(hitOn(caster("decay"), target()).share, 8 / 20, "decay meets health first");
  assert.ok(hitOn(caster("water"), target({ stamina: pool(200) })).share < 8 / 200, "a deep pool stands in the way");
  assert.equal(hitOn(caster("growth"), target()).share, 0, "a restoring push harms nobody");
  const drinker = { ...target(), affinities: [{ kind: "fire", expression: "draw", stacks: 1, intensity: 3 }], equippedAffinityKeys: ["fire:draw"], activeAffinityKey: "fire:draw", affinitySlots: 1 };
  assert.equal(hitOn(caster("fire"), drinker).share, 0, "what a draw absorbs harms nobody");
});

test("the verdict set is apart from the tuning set and carries both sides of every opposed pair", () => {
  const { tuning, verdict } = CASE_SETS;
  assert.ok(tuning.from + tuning.count <= verdict.from);
  const sides = { external: new Set(), dungeon: new Set() };
  for (let index = 0; index < verdict.count; index += 1) {
    for (const actor of actorsOf(verdict.from + index)) for (const { kind, expression } of actor.affinities) if (expression !== "emit") sides[actor.alignment].add(kind);
  }
  for (const [side, kinds] of Object.entries(sides)) {
    for (const pair of OPPOSED_PAIRS) {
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
// - a warden standing within guardAt tiles of the ward forces exactly one guard, unless one companion is left
// - an encounter with every warden down, or every companion down, poses no problem (planProblem returns null)
