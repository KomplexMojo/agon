/**
 * #304 — the ledger behind docs/design/winnability-solver-ledger.md: Z3 against the search that steps core,
 * on the question "can this level's delver get out alive within T turns?".
 *
 *   node scripts/testing/winnability-ledger.mjs [--jobs 3] [--limit-ms 40000] [--tier small|room] [--take n]
 *
 * Offline and deterministic in its verdicts, apart from the wall-clock limit that stops a Z3 solve which does
 * not finish: each solve runs in its own process, and one that is stopped counts as no answer.
 */
import { fork } from "node:child_process";
import { fileURLToPath } from "node:url";
import { blocker, configurator, drawnLevel, hazard, pool } from "../../tests/helpers/winnability-levels.mjs";
import { runSolverLedger } from "../../tests/helpers/solver-ledger.mjs";
import { AFFINITY_TABLE } from "../../packages/core-ts/src/state/affinity-table.ts";
import { getOppositeAffinityKind } from "../../packages/core-ts/src/state/affinity.ts";
import { AFFINITY_KIND_BY_CODE } from "../../packages/core-ts/src/affinity-readers.ts";
import { createPlaySession } from "../../packages/runtime/src/runner/play-session.js";
import { buildWinnableProblem } from "./winnability-z3-problem.mjs";

/** Written down in docs/design/winnability-solver-ledger.md before the first run. */
export const VERDICT_RULE = Object.freeze({ minSolverBetterFraction: 0.1, maxFallbackBetter: 0 });
const TRUTH_CORE_TURNS = 200_000;

const KIND_CODES = Object.fromEntries(Object.entries(AFFINITY_KIND_BY_CODE).map(([code, name]) => [name, Number(code)]));
const oppositeOf = (kind) => AFFINITY_KIND_BY_CODE[getOppositeAffinityKind(KIND_CODES[kind])];
/**
 * The corridor's gate stands beside the trap, whose field wears it down (#991). It holds out for the whole
 * horizon on its own and falls in time to casts, so what the delver can pay for still decides.
 */
const gateDurability = (field) => (AFFINITY_TABLE.find((row) => row.kind === field).trait === "breach" ? 14 : 7);
const HARMFUL = AFFINITY_TABLE.filter((row) => row.outward === "damage").map((row) => row.kind);

/** Small corridors both sides can finish, and rooms where the search nears its own bound. */
export function winnableCases(tier) {
  const cases = [];
  const add = (id, rows, withinTurns, field, held, vitals, others) => cases.push({ id, withinTurns,
    level: drawnLevel(rows, { delver: { vitals, affinities: [{ kind: held, expression: "push", stacks: 1, intensity: 1 }] }, others }) });
  for (const field of HARMFUL) {
    if (tier !== "room") for (const held of [field, oppositeOf(field)]) for (const mana of [1, 30]) for (const health of [1, 8]) {
      add(`small ${field} field, ${held} push, mana ${mana}, health ${health}`, ["######", "#@..E#", "######"], 7, field, held,
        { health: pool(health), mana: pool(mana), stamina: pool(4, 2) },
        [blocker("gate", 2, 1, gateDurability(field)), hazard("trap", 3, 1, field, { durability: pool(4) })]);
    }
    if (tier !== "small") for (const mana of [5, 30]) {
      add(`room ${field} field, ${field} push, mana ${mana}`, ["#######", "#@....#", "#.....#", "###.###", "#..E..#", "#######"], 10, field, field,
        { health: pool(12), mana: pool(mana), stamina: pool(6, 1) },
        [blocker("gate", 3, 3, 6), hazard("trap", 2, 2, field, { durability: pool(4) })]);
    }
  }
  return cases;
}

async function replays(level, plan) {
  const session = await createPlaySession(level);
  for (const command of plan) await session.act(command);
  return session.view().status.exited === true;
}

const search = ({ level, withinTurns }, extra = {}) => configurator.checkLevelWinnable({ ...level, withinTurns, nameLimits: false, ...extra });

/**
 * z3-solver's finalizers free nodes on this thread while a solve runs in another, which corrupts its memory:
 * the same problem then crashes, hangs or answers `unknown` at random (#1017). A child solves once and exits,
 * so nothing is lost by never freeing. Call it before z3 is loaded.
 */
export function keepZ3Nodes() {
  globalThis.FinalizationRegistry = class { register() {} unregister() {} };
}

async function solveOne(problem) {
  keepZ3Nodes();
  const { createHybridConstraintSolverAdapter } = await import("../../packages/adapters-cli/src/adapters/z3/index.js");
  const built = buildWinnableProblem({ ...problem.level, withinTurns: problem.withinTurns });
  const result = await createHybridConstraintSolverAdapter().solve({ problem: built.problem });
  if (result.status === "unsat") return { status: "not_winnable" };
  if (result.status !== "fulfilled") return { status: "deferred", reason: result.reason };
  const plan = built.planOf(result.model.assignments);
  return { status: await replays(problem.level, plan) ? "winnable" : "replay_failed", plan };
}

function inChild(tier, index, job, limitMs) {
  return new Promise((resolve) => {
    const started = performance.now();
    const child = fork(fileURLToPath(import.meta.url), ["--child", job, tier, String(index)], { stdio: ["ignore", "ignore", "inherit", "ipc"] });
    const timer = setTimeout(() => { child.kill("SIGKILL"); }, limitMs);
    let answer = { status: "deferred", reason: "stopped_at_limit" };
    child.on("message", (message) => { answer = message; child.kill("SIGKILL"); });
    child.on("exit", () => { clearTimeout(timer); resolve({ ...answer, ms: Math.round(performance.now() - started) }); });
  });
}

async function main(argv) {
  const flag = (name, fallback) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : fallback);
  const tier = flag("--tier", "all");
  const limitMs = Number(flag("--limit-ms", 40_000));
  const cases = winnableCases(tier).slice(0, Number(flag("--take", Infinity)));
  const answers = cases.map(() => ({}));
  const work = cases.flatMap((_entry, index) => [["solver", index], ["truth", index]]);
  await Promise.all(Array.from({ length: Number(flag("--jobs", 3)) }, async () => {
    for (let next = work.shift(); next; next = work.shift()) {
      const [job, index] = next;
      answers[index][job] = await inChild(tier, index, job, job === "solver" ? limitMs : 120_000);
    }
  }));
  // A case the unpruned search cannot settle has no truth to be judged by; it is listed, not counted.
  const settled = cases.map((entry, index) => ({ ...entry, ...answers[index] })).filter(({ truth }) => truth.status !== "deferred");
  const rank = (answer, { truth }) => (answer.status === "winnable" || answer.status === "not_winnable" ? [answer.status === truth.status ? 1 : 0] : null);
  const ledger = await runSolverLedger({ domain: "configurator_satisfiability (level_winnable)", cases: settled, rank, verdictRule: VERDICT_RULE,
    fallback: (entry) => search(entry), solver: ({ solver }) => solver, oracle: () => [1] });
  ledger.timingMs.solver = settled.map(({ solver }) => solver.ms).sort((a, b) => a - b).filter((_ms, index, all) => [Math.floor(all.length / 2), all.length - 1].includes(index));
  for (const { id, truth, solver, ...entry } of settled) {
    console.log(`${id}: truth ${truth.status}; search ${search(entry).status}; z3 ${solver.status}${solver.reason ? ` (${solver.reason})` : ""} ${solver.ms} ms`);
  }
  console.log(JSON.stringify({ unsettled: cases.length - settled.length, ...ledger }, null, 2));
}

if (process.argv[2] === "--child") {
  const [, , , job, tier, index] = process.argv;
  const entry = winnableCases(tier)[Number(index)];
  process.send(job === "truth" ? { status: search(entry, { prune: false, maxCoreTurns: TRUTH_CORE_TURNS }).status } : await solveOne(entry));
} else if (process.argv[1] === fileURLToPath(import.meta.url)) await main(process.argv.slice(2));
