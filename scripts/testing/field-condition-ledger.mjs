/**
 * #302 — the ledger behind docs/design/field-condition-solver-ledger.md: Z3 against the plain search, on the
 * cheapest emitters that make a room favour a kind by k.
 *
 *   node scripts/testing/field-condition-ledger.mjs [--jobs 3] [--limit-ms 60000] [--take n]
 *
 * Verdicts are deterministic apart from the wall-clock limit that stops a Z3 solve; each solve has its own process.
 */
import { fork } from "node:child_process";
import { fileURLToPath } from "node:url";
import { runSolverLedger } from "../../tests/helpers/solver-ledger.mjs";
import { AFFINITY_TABLE } from "../../packages/core-ts/src/state/affinity-table.ts";
import { getOppositeAffinityKind } from "../../packages/core-ts/src/state/affinity.ts";
import { AFFINITY_KIND_BY_CODE } from "../../packages/core-ts/src/affinity-readers.ts";
import { projectActorFieldsFromSnapshot } from "../../packages/core-ts/src/rules/actor-fields.ts";
import { createConfiguratorPersona } from "../../packages/runtime/src/personas/configurator/persona.js";
import { createAllocatorPersona } from "../../packages/runtime/src/personas/allocator/persona.js";
import { UNUSED_CLOCK } from "../../packages/runtime/src/personas/_shared/require-clock.js";
import { buildConstraintProblem, CONSTRAINT_DOMAINS } from "../../packages/runtime/src/contracts/constraint-problem.js";

/** Written down in docs/design/field-condition-solver-ledger.md before the first run. */
export const VERDICT_RULE = Object.freeze({ minSolverBetterFraction: 0.1, maxFallbackBetter: 0 });

const configurator = createConfiguratorPersona({ clock: UNUSED_CLOCK });
const allocator = createAllocatorPersona({ clock: UNUSED_CLOCK, normalizeMotivations: configurator.normalizeMotivations });
const quote = (hazard) => allocator.pricing.quoteActor({ type: "warden", vitals: hazard.vitals, affinities: hazard.affinityStacks,
  affinitySlots: 1, motivations: [] }).cost;
const CODES = Object.fromEntries(Object.entries(AFFINITY_KIND_BY_CODE).map(([code, name]) => [name, Number(code)]));

function emitter(id, { x, y, kind, range, intensity }) {
  return { id, position: { x, y }, alignment: "dungeon", lifecycle: "alive", defeatVital: "durability",
    vitals: { durability: { current: 9, max: 9, regen: 0 }, mana: { current: 9, max: 9, regen: 9 } },
    capabilities: { canMove: false, canCast: true, canEquip: false, canTake: false, canExit: false, blocksMovement: false, blocksSight: false },
    motivations: [], affinities: [{ kind, expression: "emit", stacks: range, intensity }], activeAffinityKey: `${kind}:emit`, holdings: [] };
}

/** Rooms of 4x4 to 9x9 with seeded interior walls, every kind, k from 1 to 3, half with an opposite emitter. */
export function fieldConditionCases() {
  const cases = [];
  AFFINITY_TABLE.forEach(({ kind }, kindIndex) => [4, 5, 6, 7, 8, 9].forEach((size, sizeIndex) => [0, 1].forEach((opposed) => {
    let state = 7919 * (kindIndex + 1) + 104_729 * (sizeIndex + 1) + opposed;
    const next = (count) => { state = (state * 1_103_515_245 + 12_345) % 2_147_483_648; return (state >>> 8) % count; };
    const side = size + 2;
    const terrain = Array.from({ length: side * side }, (_, index) => {
      const x = index % side; const y = Math.floor(index / side);
      return x === 0 || y === 0 || x === side - 1 || y === side - 1 ? "wall" : "floor";
    });
    for (let walls = 0; walls < Math.floor((size * size) / 6); walls += 1) terrain[(1 + next(size)) * side + 1 + next(size)] = "wall";
    const cells = terrain.flatMap((tile, index) => (tile === "wall" ? [] : [{ x: index % side, y: Math.floor(index / side) }]));
    const foe = { ...cells[next(cells.length)], kind: AFFINITY_KIND_BY_CODE[getOppositeAffinityKind(CODES[kind])], range: 2, intensity: 1 };
    const by = 1 + ((kindIndex + sizeIndex + opposed) % 3);
    cases.push({ id: `${size}x${size} ${kind} by ${by}${opposed ? " against its opposite" : ""}`,
      args: { layout: { width: side, height: side, terrain }, actors: opposed ? [emitter("foe", foe)] : [], condition: { kind, by, cells }, quote } });
  })));
  return cases;
}

/** The cover as 0/1 variables: the same candidates the search is given. */
export function fieldConditionProblem({ needed, options }) {
  const term = (index, coefficient = 1) => ({ variableId: `use_${index}`, coefficient });
  const seats = new Map();
  options.forEach(({ x, y }, index) => seats.set(`${x},${y}`, [...(seats.get(`${x},${y}`) ?? []), index]));
  return buildConstraintProblem({
    domain: CONSTRAINT_DOMAINS.CONFIGURATOR_SATISFIABILITY, posedBy: "configurator",
    meta: { id: "field_condition", runId: "field_condition", createdAt: "2026-12-23T00:00:00.000Z", producedBy: "configurator" },
    variables: options.map((_option, index) => ({ id: `use_${index}`, kind: "integer", min: 0, max: 1 })),
    constraints: [
      ...needed.map((_cell, cell) => ({ id: `cover_${cell}`, kind: "linear", relation: ">=", rightHandSide: 1,
        terms: options.flatMap(({ covers }, index) => (covers.includes(cell) ? [term(index)] : [])) })),
      ...[...seats.values()].filter((indexes) => indexes.length > 1).map((indexes, seat) => ({ id: `seat_${seat}`, kind: "linear",
        relation: "<=", rightHandSide: 1, terms: indexes.map((index) => term(index)) })),
    ],
    objective: { kind: "lexicographic", priorities: [{ id: "tokens", sense: "minimize",
      expression: { kind: "linear", terms: options.map(({ tokens }, index) => term(index, tokens)) } }] },
    context: { problemKind: "field_condition" },
  });
}

/** Whether core leaves at least k of the kind on every cell once these emitters stand. */
export function conditionHolds({ layout, actors, condition: { kind, by, cells } }, emitters) {
  const { fields } = projectActorFieldsFromSnapshot({ dimensions: { width: layout.width, height: layout.height }, terrain: layout.terrain,
    actors: [...actors, ...emitters.map((entry, index) => emitter(`new_${index}`, entry))] });
  return cells.every(({ x, y }) => fields.some((field) => field.kind === kind && field.expression === "emit"
    && field.position.x === x && field.position.y === y && field.intensity >= by));
}

async function solveOne({ args }) {
  // z3-solver's finalizers free nodes while a solve runs in another thread (#1017); this process solves once and exits.
  globalThis.FinalizationRegistry = class { register() {} unregister() {} };
  const { createHybridConstraintSolverAdapter } = await import("../../packages/adapters-cli/src/adapters/z3/index.js");
  const problem = configurator.fieldConditionOptions(args);
  if (problem.needed.length === 0) return { status: "met", tokens: 0, emitters: [] };
  const started = performance.now();
  const result = await createHybridConstraintSolverAdapter().solve({ problem: fieldConditionProblem(problem) });
  if (result.status !== "fulfilled") return { status: result.status, reason: result.reason };
  const emitters = problem.options.filter((_option, index) => result.model.assignments[`use_${index}`] === 1);
  return { status: "planned", emitters, tokens: emitters.reduce((sum, { tokens }) => sum + tokens, 0), solveMs: Math.round(performance.now() - started) };
}

function inChild(index, limitMs) {
  return new Promise((resolve) => {
    const child = fork(fileURLToPath(import.meta.url), ["--child", String(index)], { stdio: ["ignore", "ignore", "inherit", "ipc"] });
    const timer = setTimeout(() => child.kill("SIGKILL"), limitMs);
    let answer = { status: "deferred", reason: "stopped_at_limit" };
    child.on("message", (message) => { answer = message; child.kill("SIGKILL"); });
    child.on("exit", () => { clearTimeout(timer); resolve(answer); });
  });
}

async function main(argv) {
  const flag = (name, fallback) => (argv.includes(name) ? Number(argv[argv.indexOf(name) + 1]) : fallback);
  const cases = fieldConditionCases().slice(0, flag("--take", Infinity));
  const answers = [];
  const work = cases.map((_entry, index) => index);
  await Promise.all(Array.from({ length: flag("--jobs", 3) }, async () => {
    for (let index = work.shift(); index !== undefined; index = work.shift()) answers[index] = await inChild(index, flag("--limit-ms", 60_000));
  }));
  const rows = cases.map((entry, index) => ({ ...entry, solver: answers[index] }));
  const rank = (answer, { args }) => (answer.emitters && conditionHolds(args, answer.emitters) ? [-answer.tokens] : null);
  const greedy = (args) => { const chosen = configurator.greedyFieldCover(configurator.fieldConditionOptions(args)); return { emitters: chosen, tokens: chosen?.reduce((sum, { tokens }) => sum + tokens, 0) }; };
  let greedyBeaten = 0;
  let proven = 0;
  const ledger = await runSolverLedger({ domain: "configurator_satisfiability (field_condition)", cases: rows, rank, verdictRule: VERDICT_RULE,
    fallback: ({ args }) => configurator.planFieldCondition(args), solver: ({ solver }) => solver, gap: (solver, fallback) => (solver?.[0] ?? 0) - (fallback?.[0] ?? 0) });
  for (const { id, args, solver } of rows) {
    const plan = configurator.planFieldCondition(args);
    const { options, needed } = configurator.fieldConditionOptions(args);
    const first = greedy(args);
    if (plan.exact) proven += 1;
    if (first.tokens > plan.tokens) greedyBeaten += 1;
    console.log(`${id}: ${needed.length} cells, ${options.length} candidates; greedy ${first.tokens}; search ${plan.tokens}${plan.exact ? "" : " (stopped)"}; `
      + `z3 ${solver.tokens ?? solver.reason ?? solver.status} ${solver.solveMs ?? ""}`);
  }
  const times = rows.map(({ solver }) => solver.solveMs).filter(Number.isFinite).sort((a, b) => a - b);
  ledger.timingMs.solver = { median: times[Math.floor(times.length / 2)], max: times.at(-1), finished: times.length };
  console.log(JSON.stringify({ searchProvenCheapest: proven, greedyBeatenBySearch: greedyBeaten, ...ledger }, null, 2));
}

if (process.argv[2] === "--child") process.send(await solveOne(fieldConditionCases()[Number(process.argv[3])]));
else if (process.argv[1] === fileURLToPath(import.meta.url)) await main(process.argv.slice(2));
