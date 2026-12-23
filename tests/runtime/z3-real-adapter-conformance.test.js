/**
 * Z6.2/RB1/Z7.1 — conformance for the hybrid adapter behind z3-real.
 *
 * The Actor path remains a pure tuple consumer. The Allocator path compiles its
 * persona-authored integer problem through Z3 without interpreting budget meaning.
 */
"use strict";

const assert = require("node:assert/strict");
const { createRequire } = require("node:module");

async function loadConformance() {
  return import("../../packages/runtime/src/ports/solver-conformance.js");
}

async function loadAdapter() {
  return import("../../packages/adapters-cli/src/adapters/z3/index.js");
}

function actorObjective(candidates, ranks, tags = []) {
  return {
    actorDecision: {
      contract: "actor-decision-objective-v1",
      order: ["opaque_preference"],
      candidates: candidates.map((candidate, index) => ({
        candidateActionId: candidate.id,
        rank: [ranks[index]],
        features: { opaqueIndex: index },
        rationaleTags: tags[index] || [`opaque_${index}`],
      })),
    },
  };
}

// ---------------------------------------------------------------------------
// Conformance — the Z.3 gate every solver adapter must clear before a run
// touches it. This is the same suite the JS stand-in already passes; a real
// Z3 binding starts from zero credit, not from the stand-in's track record.
// ---------------------------------------------------------------------------

test("the Actor lexicographic adapter passes the shared conformance suite", async () => {
  const { checkSolverConformance } = await loadConformance();
  const { createRealZ3SolverAdapter } = await loadAdapter();
  const result = await checkSolverConformance(createRealZ3SolverAdapter());
  assert.equal(result.ok, true, result.failures.join(" | "));
});

test("the deprecated z3-real alias reports the canonical hybrid domains", async () => {
  const { describeSolverCapabilities } = await loadConformance();
  const { createRealZ3SolverAdapter } = await loadAdapter();
  const caps = describeSolverCapabilities(createRealZ3SolverAdapter());
  assert.deepEqual(
    caps.domains,
    ["allocator_budget_fit", "configurator_satisfiability"],
    "Z9.1 adopts Configurator object placement through the existing satisfiability domain. "
      + "`actor_action_selection` was RETIRED 2026-09-05 — measured at 0.0% divergence from a "
      + "plain sort with 0 Z3 initializations — so the hybrid adapter is a two-domain solver "
      + "that also answers one non-constraint envelope.",
  );
  assert.deepEqual(
    caps.contracts,
    ["runtime-decision-v1"],
    "the Actor path did not go away with the domain: the adapter still sorts its rank tuple, "
      + "and now says so as a contract rather than as a search it never performed",
  );
  assert.equal(caps.deterministic, true);
  assert.equal(createRealZ3SolverAdapter().kind, "hybrid-constraint");
});

test("the legacy factory alias never initializes Z3", async () => {
  const { createRealZ3SolverAdapter } = await loadAdapter();
  let initCalls = 0;
  const adapter = createRealZ3SolverAdapter({
    init() {
      initCalls += 1;
      throw new Error("Z3 must not initialize for independent candidate ranking");
    },
  });
  const candidates = [{ id: "wait_here", action: { kind: "wait", params: {} } }];
  const result = await adapter.solve({
    problem: {
      data: {
        contract: "runtime-decision-v1",
        candidateActions: candidates,
        objectives: actorObjective(candidates, [1]),
      },
    },
  });
  assert.equal(result.status, "fulfilled", JSON.stringify(result));
  assert.equal(result.model.selectedActionId, "wait_here");
  assert.equal(initCalls, 0);
});

// ---------------------------------------------------------------------------
// Behavior — opaque tuple comparison over the runtime-decision-v1 envelope.
// ---------------------------------------------------------------------------

test("selects the highest Actor tuple without interpreting action kinds", async () => {
  const { createRealZ3SolverAdapter } = await loadAdapter();
  const adapter = createRealZ3SolverAdapter();
  const candidateActions = [
    {
      id: "attack_hostile_1",
      action: { kind: "attack", actorId: "actor_1", tick: 3, params: { targetId: "hostile_1" } },
    },
    {
      id: "move_away",
      action: { kind: "move", actorId: "actor_1", tick: 3, params: { target: { x: 4, y: 5 } } },
    },
    { id: "wait_here", action: { kind: "wait", actorId: "actor_1", tick: 3, params: {} } },
  ];
  const envelope = {
    contract: "runtime-decision-v1",
    decisionKind: "next_move",
    tick: 3,
    actor: { id: "actor_1", position: { x: 5, y: 5 } },
    visibleActors: [{ id: "hostile_1", position: { x: 6, y: 5 } }],
    candidateActions,
    objectives: actorObjective(candidateActions, [1, 3, 2], [
      ["lower_despite_action_kind"], ["Actor chose this"], ["middle"],
    ]),
  };
  const result = await adapter.solve({ problem: { data: envelope } });
  assert.equal(result.status, "fulfilled", JSON.stringify(result));
  assert.equal(result.model?.selectedActionId, "move_away");
  assert.deepEqual(result.model?.rationaleTags, ["Actor chose this"]);
});

test("selected action always names a real candidate id — resolveActionFromSolverResult's own requirement", async () => {
  const { createRealZ3SolverAdapter } = await loadAdapter();
  const { resolveActionFromSolverResult } = await import(
    "../../packages/runtime/src/personas/_shared/runtime-decision.mts"
  );
  const adapter = createRealZ3SolverAdapter();
  const candidateActions = [
    { id: "wait_here", action: { kind: "wait", actorId: "actor_1", tick: 1, params: {} } },
  ];
  const envelope = {
    contract: "runtime-decision-v1",
    decisionKind: "next_move",
    tick: 1,
    actor: { id: "actor_1", position: { x: 0, y: 0 } },
    visibleActors: [],
    candidateActions,
    objectives: actorObjective(candidateActions, [1]),
  };
  const solverRequest = { problem: { data: envelope } };
  const solverResult = await adapter.solve(solverRequest);
  const resolved = resolveActionFromSolverResult({ solverRequest, solverResult });
  assert.equal(resolved.ok, true, JSON.stringify(resolved.errors));
  assert.equal(resolved.action.kind, "wait");
});

test("an envelope missing the runtime-decision-v1 contract defers cleanly instead of guessing", async () => {
  const { createRealZ3SolverAdapter } = await loadAdapter();
  const adapter = createRealZ3SolverAdapter();
  const result = await adapter.solve({ problem: { data: { contract: "something-else" } } });
  assert.notEqual(result.status, "fulfilled");
});

/**
 * #1017 — a Z3 context is WASM memory the garbage collector cannot see, so the adapter must
 * delete each one itself. Left to z3-solver's finalizers it leaked (the MCP server ran out of
 * memory after about 180 levels) and crashed (a finalizer freed nodes during a solve).
 *
 * These tests count the real binding's calls rather than measure memory: an RSS threshold
 * depends on the machine, a count does not.
 */
async function countingZ3() {
  // Only the CLI adapter package depends on z3-solver, so it is resolved from there.
  const { init } = createRequire(require.resolve("../../packages/adapters-cli/package.json"))("z3-solver");
  const real = await init();
  const live = new Set();
  const seen = { created: 0, deleted: 0, mostLive: 0, highLevelContexts: 0 };
  const Z3 = new Proxy(real.Z3, {
    get(target, name) {
      if (name === "mk_context_rc" || name === "mk_context") {
        return (...args) => {
          const ctx = target[name](...args);
          live.add(ctx);
          seen.created += 1;
          seen.mostLive = Math.max(seen.mostLive, live.size);
          return ctx;
        };
      }
      if (name === "del_context") {
        return (ctx) => {
          assert.ok(live.delete(ctx), "deleted a context twice, or one it did not create");
          seen.deleted += 1;
          return target.del_context(ctx);
        };
      }
      return target[name];
    },
  });
  class Context {
    constructor() {
      seen.highLevelContexts += 1;
      throw new Error("the high-level API leaves memory to finalizers");
    }
  }
  return { init: async () => ({ ...real, Z3, Context }), seen };
}

function budgetFitProblem(budget) {
  return {
    schema: "agon/ConstraintProblem",
    schemaVersion: 1,
    meta: { id: `ctx_${budget}`, runId: "ctx", createdAt: "2026-09-04T00:00:00.000Z" },
    domain: "allocator_budget_fit",
    posedBy: "allocator",
    variables: [
      { id: "floorTiles", kind: "integer", min: 0, max: 5 },
      { id: "hallwayTiles", kind: "integer", min: 0, max: 5 },
    ],
    constraints: [{
      id: "budget_cap",
      kind: "linear",
      relation: "<=",
      rightHandSide: budget,
      terms: [
        { variableId: "floorTiles", coefficient: 1 },
        { variableId: "hallwayTiles", coefficient: 9 },
      ],
    }],
    objective: {
      kind: "lexicographic",
      priorities: [{
        id: "retained_total",
        sense: "maximize",
        expression: {
          kind: "linear",
          terms: [
            { variableId: "floorTiles", coefficient: 1 },
            { variableId: "hallwayTiles", coefficient: 1 },
          ],
        },
      }],
    },
    context: {},
  };
}

test("every solve deletes its own Z3 context, whatever the outcome", async () => {
  const { createHybridConstraintSolverAdapter } = await loadAdapter();
  const { init, seen } = await countingZ3();
  const adapter = createHybridConstraintSolverAdapter({ init });

  const solved = budgetFitProblem(7);
  const impossible = budgetFitProblem(7);
  impossible.constraints.push({ ...impossible.constraints[0], id: "too_many", relation: ">=", rightHandSide: 1000 });
  const malformed = budgetFitProblem(7);
  malformed.constraints.push({ ...malformed.constraints[0], id: "odd", relation: "!=" });

  assert.equal((await adapter.solve({ problem: solved })).status, "fulfilled");
  assert.equal((await adapter.solve({ problem: impossible })).status, "unsat");
  assert.deepEqual(await adapter.solve({ problem: malformed }), {
    status: "error", reason: "constraint_compile_error", message: "unsupported constraint relation: !=",
  });
  assert.deepEqual(seen, { created: 3, deleted: 3, mostLive: 1, highLevelContexts: 0 });
});

test("solves asked for at once take turns, and one failure does not stop the next", async () => {
  const { createHybridConstraintSolverAdapter } = await loadAdapter();
  const { init, seen } = await countingZ3();
  const adapter = createHybridConstraintSolverAdapter({ init });

  const budgets = [0, 3, 9, 14, 50];
  const alone = [];
  for (const budget of budgets) alone.push(await adapter.solve({ problem: budgetFitProblem(budget) }));
  const [broken, ...together] = await Promise.all([
    adapter.solve({ problem: { ...budgetFitProblem(1), variables: null } }),
    ...budgets.map((budget) => adapter.solve({ problem: budgetFitProblem(budget) })),
  ]);

  assert.equal(broken.status, "error");
  assert.ok(alone.every((answer) => answer.status === "fulfilled"));
  assert.deepEqual(together, alone);
  assert.equal(seen.mostLive, 1);
  assert.equal(seen.created, seen.deleted);
});

// The high-level API's finalizers freed nodes on this thread during a solve on another. On these two
// problems, 6 of 6 processes then crashed, hung, answered `unknown` or gave differing models (#1017).
test("solving the same hard problems again gives the same models", async () => {
  const { createHybridConstraintSolverAdapter } = await loadAdapter();
  const { winnableCases } = await import("../../scripts/testing/winnability-ledger.mjs");
  const { buildWinnableProblem } = await import("../../scripts/testing/winnability-z3-problem.mjs");
  const problems = winnableCases("small").filter(({ id }) => id.startsWith("small wind field, wind push, mana 30"))
    .map(({ level, withinTurns }) => buildWinnableProblem({ ...level, withinTurns }).problem);
  assert.equal(problems.length, 2);
  const adapter = createHybridConstraintSolverAdapter();
  const answers = [];
  for (const problem of [...problems, ...problems]) answers.push(await adapter.solve({ problem }));
  assert.deepEqual(answers.map(({ status }) => status), Array(4).fill("fulfilled"));
  assert.deepEqual(answers.slice(2), answers.slice(0, 2));
}, 120000);

test("a solve stops at its work limit, says so, and the next one is not affected (#1004)", async () => {
  const { createHybridConstraintSolverAdapter } = await loadAdapter();
  const ids = Array.from({ length: 12 }, (_, index) => `x${index}`);
  // Twelve different numbers from 0 to 40 with a fixed weighted sum: a real search, not a lookup.
  const request = { problem: { domain: "configurator_satisfiability", contract: "constraint-problem-v1",
    variables: ids.map((id) => ({ id, kind: "integer", min: 0, max: 40 })),
    constraints: [{ kind: "linear", relation: "=", rightHandSide: 997,
      terms: ids.map((variableId, index) => ({ variableId, coefficient: 3 + index * 2 })) }],
    objective: { kind: "lexicographic", priorities: ids.map((variableId, index) => ({ sense: index % 2 ? "maximize" : "minimize",
      expression: { kind: "variable", variableId } })) } } };
  const limited = createHybridConstraintSolverAdapter({ workLimit: 300 });
  const first = await limited.solve(request);
  assert.deepEqual([first.status, first.reason], ["error", "solve_limit_reached"]);
  assert.match(first.message, /limit of 300 units of work/);
  assert.deepEqual(await limited.solve(request), first, "the limit counts work, so it stops alike every time");
  assert.equal((await createHybridConstraintSolverAdapter().solve(request)).status, "fulfilled", "the default limit is far above this");
});

// ## TODO: Test Permutations
//
// - two candidates with equal tuples: stable input order picks the SAME one on
//   every run — this is the determinism check applied to an actual tie, not just the
//   whole-envelope repeat the conformance suite already covers
// - empty `candidateActions` -> "unsat" with a `reason`, never a thrown error
// - malformed rank widths and non-integer members defer with the typed reason
// - replay determinism end-to-end: same envelope solved twice in the same process
//   AND across two fresh process invocations produces byte-identical `model`
