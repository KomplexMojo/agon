/**
 * Hybrid deterministic constraint adapter.
 *
 * Candidate feature meaning and rank construction belong to the Actor.
 * Actor requests validate and sort opaque tuples without initializing Z3. Other adopted
 * search domains compile their persona-authored integer expressions generically. Deprecated
 * factories remain compatibility aliases for existing call sites.
 */

import { init } from "z3-solver";
import { SOLVE_LIMIT_REASON } from "../../../../runtime/src/contracts/constraint-problem.js";

const RUNTIME_DECISION_CONTRACT = "runtime-decision-v1";
const ACTOR_DECISION_OBJECTIVE_CONTRACTS = new Set([
  "actor-decision-objective-v1",
  "actor-decision-objective-v2",
  "actor-decision-objective-v3",
  "actor-decision-objective-v4",
  "actor-decision-objective-v5",
  "actor-decision-objective-v6",
]);
const ALLOCATOR_DOMAIN = "allocator_budget_fit";
const CONFIGURATOR_DOMAIN = "configurator_satisfiability";

/** Z3_lbool, what `optimize_check` answers. */
const Z3_TRUE = 1;
const Z3_FALSE = -1;

/**
 * #1004: the most work one solve may do, in z3's own `rlimit` units. A count, never a clock: the same
 * problem uses the same units on every machine, so a level that builds here builds everywhere.
 *
 * Measured 2026-12-23: the heaviest of 77 ordinary placements used 0.92 million and the heaviest
 * hand-written relation that still answered 5.4 million, in 12 seconds. A `spread` over a large
 * four-room level had used 3 million after 39 seconds, and never answered.
 */
const MAX_SOLVE_WORK = 6_000_000;

let sharedZ3Promise;

function getSharedZ3() {
  sharedZ3Promise ||= init();
  return sharedZ3Promise;
}

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function validateEnvelope(envelope) {
  // Preserve the established z3_* reason ids as wire compatibility for the
  // legacy engine alias; they do not mean this adapter initialized Z3.
  if (!envelope || envelope.contract !== RUNTIME_DECISION_CONTRACT) {
    return "z3_missing_runtime_decision_envelope";
  }
  if (!Array.isArray(envelope.candidateActions)) return "z3_missing_candidate_actions";
  if (envelope.candidateActions.some((candidate) => (
    !candidate
    || typeof candidate.id !== "string"
    || candidate.id.length === 0
    || !candidate.action
    || typeof candidate.action !== "object"
  ))) {
    return "z3_invalid_candidate_action";
  }
  return null;
}

function readActorDecisionRows(envelope) {
  const objective = envelope.objectives?.actorDecision;
  if (objective === undefined) {
    return { ok: false, reason: "actor_decision_objective_missing" };
  }
  if (!isObject(objective) || !ACTOR_DECISION_OBJECTIVE_CONTRACTS.has(objective.contract)
    || !Array.isArray(objective.order) || objective.order.length === 0
    || objective.order.some((entry) => typeof entry !== "string" || entry.trim().length === 0)
    || new Set(objective.order).size !== objective.order.length) {
    return { ok: false, reason: "actor_decision_objective_invalid" };
  }
  const candidates = envelope.candidateActions;
  if (!Array.isArray(objective.candidates) || objective.candidates.length !== candidates.length) {
    return { ok: false, reason: "actor_decision_objective_invalid" };
  }
  const candidateIds = candidates.map((candidate) => candidate.id);
  if (new Set(candidateIds).size !== candidateIds.length) {
    return { ok: false, reason: "actor_decision_objective_invalid" };
  }
  for (let index = 0; index < objective.candidates.length; index += 1) {
    const row = objective.candidates[index];
    if (!isObject(row) || row.candidateActionId !== candidateIds[index]) {
      return { ok: false, reason: "actor_decision_objective_invalid" };
    }
    if (!Array.isArray(row.rank)
      || row.rank.length !== objective.order.length
      || row.rank.some((member) => !Number.isInteger(member))) {
      return { ok: false, reason: "actor_decision_objective_invalid" };
    }
    if (!isObject(row.features)
      || !Array.isArray(row.rationaleTags)
      || row.rationaleTags.some((tag) => typeof tag !== "string" || tag.trim().length === 0)) {
      return { ok: false, reason: "actor_decision_objective_invalid" };
    }
  }
  try {
    return {
      ok: true,
      rows: objective.candidates.map((row, index) => ({
        candidate: candidates[index],
        index,
        candidateActionId: row.candidateActionId,
        rank: [...row.rank],
        features: JSON.parse(JSON.stringify(row.features)),
        rationaleTags: [...row.rationaleTags],
      })),
    };
  } catch {
    return { ok: false, reason: "actor_decision_objective_invalid" };
  }
}

function compareObjectiveRows(left, right) {
  for (let index = 0; index < left.rank.length; index += 1) {
    if (left.rank[index] > right.rank[index]) return -1;
    if (left.rank[index] < right.rank[index]) return 1;
  }
  return left.index - right.index;
}

function solveActorObjective(envelope, rows) {
  const ranked = rows.slice().sort(compareObjectiveRows);
  const winner = ranked[0];
  return {
    status: "fulfilled",
    model: {
      contract: RUNTIME_DECISION_CONTRACT,
      decisionKind: envelope.decisionKind || "next_move",
      selectedActionId: winner.candidate.id,
      rationaleTags: [...winner.rationaleTags],
      rankedCandidates: ranked.map(({ candidate: _candidate, index: _index, ...row }) => row),
    },
  };
}

/** @deprecated Use createHybridConstraintSolverAdapter; retained for Actor-only callers. */
export function createActorLexicographicSolverAdapter() {
  async function solve(request) {
    try {
      const envelope = request?.problem?.data;
      const validationError = validateEnvelope(envelope);
      if (validationError) return { status: "error", reason: validationError };
      if (envelope.candidateActions.length === 0) {
        // Same compatibility reason as the former implementation.
        return { status: "unsat", reason: "z3_no_candidates" };
      }
      const objectiveRows = readActorDecisionRows(envelope);
      if (!objectiveRows.ok) return { status: "deferred", reason: objectiveRows.reason };
      return solveActorObjective(envelope, objectiveRows.rows);
    } catch (error) {
      return {
        status: "error",
        reason: "actor_decision_error",
        message: error instanceof Error ? error.message : String(error),
      };
    }
  }

  return {
    solve,
    kind: "actor-lexicographic",
    // Declares the CONTRACT it answers, not a constraint domain. `actor_action_selection` was
    // retired 2026-09-05: this is a stable sort of a rank tuple the Actor already computed, and
    // claiming a constraint domain for it was how a sort came to be described as a search.
    capabilities: { contracts: [RUNTIME_DECISION_CONTRACT], deterministic: true },
  };
}

function requireInteger(value, label) {
  if (!Number.isInteger(value)) throw new Error(`${label}: expected integer`);
  return value;
}

function readGenericProblem(problem) {
  if (!isObject(problem) || !Array.isArray(problem.variables) || !Array.isArray(problem.constraints)) {
    throw new Error("constraint problem requires variables and constraints");
  }
  const variables = new Map();
  for (const variable of problem.variables) {
    if (!isObject(variable) || variable.kind !== "integer"
      || typeof variable.id !== "string" || variable.id.length === 0
      || variables.has(variable.id)) {
      throw new Error("constraint variables must be uniquely named integers");
    }
    requireInteger(variable.min, `${variable.id}.min`);
    requireInteger(variable.max, `${variable.id}.max`);
    if (variable.min > variable.max) throw new Error(`${variable.id}: minimum exceeds maximum`);
    variables.set(variable.id, variable);
  }
  if (!isObject(problem.objective) || problem.objective.kind !== "lexicographic"
    || !Array.isArray(problem.objective.priorities) || problem.objective.priorities.length === 0) {
    throw new Error("constraint objective must be a non-empty lexicographic list");
  }
  return { variables, constraints: problem.constraints, priorities: problem.objective.priorities };
}

function readTerms(expression, variables) {
  if (!Array.isArray(expression?.terms) || expression.terms.length === 0) {
    throw new Error("linear expression requires terms");
  }
  return expression.terms.map((term) => {
    if (!isObject(term) || !variables.has(term.variableId)) {
      throw new Error("linear term references an unknown variable");
    }
    return { variableId: term.variableId, coefficient: requireInteger(term.coefficient, "coefficient") };
  });
}

/**
 * z3's low-level calls on one context. Every node made is referenced and never released one by
 * one: deleting the context frees them all.
 */
function createProblemBuilder(Z3, ctx) {
  const keep = (node) => {
    Z3.inc_ref(ctx, node);
    return node;
  };
  const integers = keep(Z3.mk_int_sort(ctx));
  const integer = (value) => keep(Z3.mk_int64(ctx, BigInt(value), integers));
  return {
    integer,
    variable: (id) => keep(Z3.mk_const(ctx, Z3.mk_string_symbol(ctx, id), integers)),
    sum: (nodes) => keep(Z3.mk_add(ctx, nodes)),
    times: (node, coefficient) => keep(Z3.mk_mul(ctx, [node, integer(coefficient)])),
    atMost: (left, right) => keep(Z3.mk_le(ctx, left, right)),
    atLeast: (left, right) => keep(Z3.mk_ge(ctx, left, right)),
    equal: (left, right) => keep(Z3.mk_eq(ctx, left, right)),
    choose: (condition, yes, no) => keep(Z3.mk_ite(ctx, condition, yes, no)),
    evaluate: (model, node) => {
      const value = Z3.model_eval(ctx, model, node, true);
      if (value === null) throw new Error("model could not evaluate a variable");
      return Number(Z3.get_numeral_string(ctx, keep(value)));
    },
  };
}

function buildCompiler(build, definitions) {
  const z3Variables = new Map(
    [...definitions.keys()].map((id) => [id, build.variable(id)]),
  );
  function linear(terms) {
    return build.sum(terms.map((term) => build.times(z3Variables.get(term.variableId), term.coefficient)));
  }
  function expression(node) {
    if (!isObject(node)) throw new Error("objective expression must be an object");
    if (node.kind === "variable") {
      if (!definitions.has(node.variableId)) throw new Error("objective references an unknown variable");
      return z3Variables.get(node.variableId);
    }
    const value = linear(readTerms(node, definitions));
    if (node.kind === "linear") return value;
    if (node.kind === "absolute_linear") {
      return build.choose(build.atLeast(value, build.integer(0)), value, build.times(value, -1));
    }
    throw new Error(`unsupported expression kind: ${node.kind}`);
  }
  return { expression, linear, z3Variables };
}

function evaluateExpression(node, assignments) {
  if (node.kind === "variable") return assignments[node.variableId];
  const value = node.terms.reduce(
    (sum, term) => sum + assignments[term.variableId] * term.coefficient,
    0,
  );
  return node.kind === "absolute_linear" ? Math.abs(value) : value;
}

function limitWork(Z3, ctx, optimizer, limit) {
  const params = Z3.mk_params(ctx);
  Z3.params_inc_ref(ctx, params);
  Z3.params_set_uint(ctx, params, Z3.mk_string_symbol(ctx, "rlimit"), limit);
  Z3.optimize_set_params(ctx, optimizer, params);
}

/** z3 words a stop at the limit several ways ("unknown", "sat.canceled"), so its own count decides. */
function workDone(Z3, ctx, optimizer) {
  const stats = Z3.optimize_get_statistics(ctx, optimizer);
  Z3.stats_inc_ref(ctx, stats);
  for (let index = 0; index < Z3.stats_size(ctx, stats); index += 1) {
    if (Z3.stats_get_key(ctx, stats, index) !== "rlimit count") continue;
    return Z3.stats_is_uint(ctx, stats, index)
      ? Z3.stats_get_uint_value(ctx, stats, index) : Z3.stats_get_double_value(ctx, stats, index);
  }
  return 0;
}

/**
 * ONE CONTEXT PER SOLVE, DELETED WHEN THE SOLVE ENDS (#1017).
 *
 * This goes through z3's low-level API on purpose. The high-level one (`Context`, `Optimize`,
 * `Int`) frees nothing itself: it leaves every node to a FinalizationRegistry, and both ways of
 * using it failed.
 *
 * - It leaks. Finalizers run when the garbage collector pleases, and it sees tiny JS wrappers, not
 *   the WASM memory behind them. A placement problem kept 9 to 17 MB, so a long-lived process
 *   (the MCP server) reached WASM's 2 GB limit after about 180 levels and hung.
 * - It crashes. A finalizer releases nodes on this thread while `optimize_check` works on the same
 *   context in another. Contexts are not thread-safe, and the process died with `memory access out
 *   of bounds`, once after 35 solves.
 *
 * Here nothing is left to a finalizer: the context owns every node, and only this function deletes
 * it, after the check has returned.
 *
 * Solves take turns. z3's build runs one asynchronous call at a time and throws on a second.
 */
function createGenericZ3Solver(getZ3, workLimit) {
  let lastSolve = Promise.resolve();

  async function solveOnOwnContext(Z3, generic) {
    const config = Z3.mk_config();
    const ctx = Z3.mk_context_rc(config);
    Z3.del_config(config);
    try {
      const build = createProblemBuilder(Z3, ctx);
      const compiler = buildCompiler(build, generic.variables);
      const optimizer = Z3.mk_optimize(ctx);
      Z3.optimize_inc_ref(ctx, optimizer);
      const add = (condition) => Z3.optimize_assert(ctx, optimizer, condition);

      for (const [id, variable] of generic.variables) {
        const z3Variable = compiler.z3Variables.get(id);
        add(build.atLeast(z3Variable, build.integer(variable.min)));
        add(build.atMost(z3Variable, build.integer(variable.max)));
      }
      for (const constraint of generic.constraints) {
        if (!isObject(constraint) || constraint.kind !== "linear") {
          throw new Error("only linear constraints are supported");
        }
        const left = compiler.linear(readTerms(constraint, generic.variables));
        const right = build.integer(requireInteger(constraint.rightHandSide, "rightHandSide"));
        if (constraint.relation === "<=") add(build.atMost(left, right));
        else if (constraint.relation === ">=") add(build.atLeast(left, right));
        else if (constraint.relation === "=") add(build.equal(left, right));
        else throw new Error(`unsupported constraint relation: ${constraint.relation}`);
      }
      for (const priority of generic.priorities) {
        if (!isObject(priority) || !["maximize", "minimize"].includes(priority.sense)) {
          throw new Error("objective priority requires maximize or minimize");
        }
        const compiled = compiler.expression(priority.expression);
        if (priority.sense === "maximize") Z3.optimize_maximize(ctx, optimizer, compiled);
        else Z3.optimize_minimize(ctx, optimizer, compiled);
      }
      limitWork(Z3, ctx, optimizer, workLimit);
      // The low-level calls record an error instead of throwing it.
      const errorCode = Z3.get_error_code(ctx);
      if (errorCode !== 0) throw new Error(Z3.get_error_msg(ctx, errorCode));

      const status = await Z3.optimize_check(ctx, optimizer, []);
      if (status === Z3_FALSE) return { status: "unsat", reason: "constraint_unsatisfiable" };
      if (status !== Z3_TRUE && workDone(Z3, ctx, optimizer) >= workLimit) {
        return {
          status: "error",
          reason: SOLVE_LIMIT_REASON,
          message: `the solver stopped at its limit of ${workLimit} units of work with no answer`,
        };
      }
      if (status !== Z3_TRUE) {
        return {
          status: "error",
          reason: Z3.optimize_get_reason_unknown(ctx, optimizer) || "constraint_optimize_unknown",
        };
      }
      const model = Z3.optimize_get_model(ctx, optimizer);
      Z3.model_inc_ref(ctx, model);
      const assignments = Object.fromEntries([...compiler.z3Variables].map(([id, variable]) => {
        const value = build.evaluate(model, variable);
        if (!Number.isSafeInteger(value)) throw new Error("model produced a non-integer assignment");
        return [id, value];
      }));
      return {
        status: "fulfilled",
        model: {
          assignments,
          objectiveValues: generic.priorities.map((priority) => (
            evaluateExpression(priority.expression, assignments)
          )),
        },
      };
    } finally {
      Z3.del_context(ctx);
    }
  }

  return async function solveGeneric(problem) {
    const turn = lastSolve.then(async () => {
      try {
        const generic = readGenericProblem(problem);
        const { Z3 } = await getZ3();
        return await solveOnOwnContext(Z3, generic);
      } catch (error) {
        return {
          status: "error",
          reason: "constraint_compile_error",
          message: error instanceof Error ? error.message : String(error),
        };
      }
    });
    lastSolve = turn;
    return turn;
  };
}

export function createHybridConstraintSolverAdapter(options = {}) {
  const actor = createActorLexicographicSolverAdapter();
  const getZ3 = typeof options.init === "function"
    ? (() => {
        let injectedZ3Promise;
        return () => {
          injectedZ3Promise ||= options.init();
          return injectedZ3Promise;
        };
      })()
    : getSharedZ3;
  const solveGeneric = createGenericZ3Solver(getZ3, options.workLimit ?? MAX_SOLVE_WORK);

  async function solve(request) {
    const domain = request?.problem?.domain;
    if (domain === ALLOCATOR_DOMAIN || domain === CONFIGURATOR_DOMAIN) return solveGeneric(request.problem);
    // Dispatched by CONTRACT alone. The `domain === ACTOR_DOMAIN` half that stood here was
    // already unreachable before `actor_action_selection` was retired -- the Actor never built
    // a ConstraintProblem, so no request ever arrived carrying that domain.
    if (request?.problem?.data?.contract === RUNTIME_DECISION_CONTRACT) {
      return actor.solve(request);
    }
    return { status: "deferred", reason: "constraint_domain_unsupported" };
  }

  return {
    solve,
    kind: "hybrid-constraint",
    capabilities: {
      domains: [ALLOCATOR_DOMAIN, CONFIGURATOR_DOMAIN],
      contracts: [RUNTIME_DECISION_CONTRACT],
      deterministic: true,
    },
  };
}

/** @deprecated Compatibility alias for AGON_SOLVER_ENGINE=z3-real call sites. */
export function createRealZ3SolverAdapter(options = {}) {
  return createHybridConstraintSolverAdapter(options);
}
