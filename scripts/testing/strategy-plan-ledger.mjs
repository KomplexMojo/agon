#!/usr/bin/env node
/**
 * #303 — does a solver-made group plan beat companions that each follow their own greedy
 * Strategy? The measurement behind `docs/design/strategy-plan-ledger.md`, which holds the rule
 * (written before the run) and the numbers. Nothing here ships: `actor_strategy_plan` is not an
 * adopted domain unless that page says so.
 *
 *   node scripts/testing/strategy-plan-ledger.mjs                 # the verdict set
 *   node scripts/testing/strategy-plan-ledger.mjs --grid          # every weight setting, tuning set only
 *   node scripts/testing/strategy-plan-ledger.mjs --ceiling 40    # also play every assignment, first 40
 *
 * ONE WORLD FOR BOTH SIDES. Every encounter is played by the real runtime: the real Actor
 * persona proposes from its own scoped observation and core decides. The two sides differ only
 * in what the companions are told: nothing (the greedy side adopts its own goal each turn), or
 * the role the plan gave each one, as ordinary `strategy.js` goals.
 *
 * THE RANK IS HOW THE ENCOUNTER ENDED, never the plan's own objective. Z3 maximises that
 * objective, so ranking by it would only ask whether Z3 can maximise.
 */
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createCore } from "../../packages/core-ts/src/index.ts";
import { actorAffinityMagnitude, getActorAffinityEffect } from "../../packages/core-ts/src/rules/actor-affinity.ts";
import { receiverAbsorbedAmount, receiverUnabsorbedAmount } from "../../packages/core-ts/src/rules/actor-receiver.ts";
import { AFFINITY_TABLE } from "../../packages/core-ts/src/state/affinity-table.ts";
import { createRuntime } from "../../packages/runtime/src/runner/runtime.js";
import { createHybridConstraintSolverAdapter } from "../../packages/adapters-cli/src/adapters/z3/index.js";
import { buildUnifiedLevel } from "../../tests/fixtures/ui-ascii/unified-level.mjs";
import { compareRank, runSolverLedger } from "../../tests/helpers/solver-ledger.mjs";

/** The rule, fixed 2026-12-23 before any encounter was scored. The page explains each number. */
export const STRATEGY_PLAN_VERDICT = Object.freeze({ minSolverBetterFraction: 0.10, maxFallbackBetterFraction: 0.05 });
export const CASE_SETS = Object.freeze({ tuning: { from: 2000, count: 60 }, verdict: { from: 3000, count: 140 } });
export const HORIZON = 40;
const WARD = "ward";
/** The shipped adapter compiles adopted domains only; a request borrows one's name, and nothing else of it. */
export const BORROWED_DOMAIN = "configurator_satisfiability";
const HARMFUL = AFFINITY_TABLE.filter((row) => row.outward === "damage").map((row) => row.kind);
const KINDS = AFFINITY_TABLE.map((row) => row.kind);

// ── encounters ────────────────────────────────────────────────────────────────

/** A small seeded generator (mulberry32), so a case is its number and nothing else. */
function seeded(seed) {
  let state = (seed + 1) * 0x9e3779b1 >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Encounter `number`: a ward that stays put, two or three companions beside it, two or three
 * wardens that attack. Harmful kinds are dealt round-robin so every one is carried on both sides,
 * and each actor's second slot is any kind, so opposite and same-kind slots both occur.
 * Every kind must be able to hurt, or a kind's place in the table would decide encounters: casts
 * and steps are free, so mana and stamina are only what a dark, water or wind hit must empty first,
 * and those two pools and durability are dealt alike (one point or seven, no regen).
 */
export function encounter(number) {
  const random = seeded(number);
  const pick = (low, high) => low + Math.floor(random() * (high - low + 1));
  const width = pick(9, 12);
  const height = pick(6, 8);
  const taken = new Set();
  const place = (low, high) => {
    for (;;) {
      const at = { x: pick(low, high), y: pick(1, height - 2) };
      if (!taken.has(`${at.x},${at.y}`)) { taken.add(`${at.x},${at.y}`); return at; }
    }
  };
  const pool = (current, regen = 0) => ({ current, max: current, regen });
  const make = (category, id, at, motivations, slot) => {
    const attack = { kind: HARMFUL[(number + slot) % HARMFUL.length], expression: "push", stacks: pick(1, 3), intensity: pick(1, 2) };
    const second = { kind: KINDS[pick(0, KINDS.length - 1)], expression: random() < 0.5 ? "pull" : "push", stacks: 1, intensity: 1 };
    // A lantern each, so both sides see the room; a level is unlit without one.
    const lantern = { kind: "light", expression: "emit", stacks: 6, intensity: 1 };
    const affinities = [attack, ...(`${second.kind}:${second.expression}` === `${attack.kind}:push` ? [] : [second]), lantern];
    return { category, id, position: at, motivations, affinities, affinitySlots: 3,
      equippedAffinityKeys: affinities.map((entry) => `${entry.kind}:${entry.expression}`),
      activeAffinityKey: `${attack.kind}:push`,
      vitals: { health: pool(pick(8, 30)), mana: pool(pick(0, 1) * 6 + 1), stamina: pool(pick(0, 1) * 6 + 1), durability: pool(pick(0, 1) * 6 + 1) } };
  };
  const companions = pick(2, 3);
  const wardens = pick(2, 3);
  const actors = [make("delver", WARD, place(1, 2), ["stationary"], 0)];
  for (let index = 0; index < companions; index += 1) {
    // The last of three defends, the rest attack.
    const stance = index === 2 ? "defending" : "attacking";
    actors.push(make("delver", `c${index + 1}`, place(2, 4), [stance, "strategy_focused"], index + 1));
  }
  for (let index = 0; index < wardens; index += 1) {
    actors.push(make("warden", `t${index + 1}`, place(width - 5, width - 2), ["attacking"], index + 4));
  }
  const pillars = new Set(Array.from({ length: pick(0, 3) }, () => place(3, width - 3)).map(({ x, y }) => `${x},${y}`));
  const tiles = Array.from({ length: height }, (_, y) => Array.from({ length: width }, (__, x) => (
    x === 0 || y === 0 || x === width - 1 || y === height - 1 || pillars.has(`${x},${y}`) ? "#" : ".")).join(""));
  // A level needs both ends; they sit in the walls, out of the fight.
  tiles[1] = `S${tiles[1].slice(1, -1)}E`;
  const level = buildUnifiedLevel({ id: `plan_${number}`, tiles, actors, seed: number });
  const { actionCosts } = level.simConfig;
  for (const prices of [actionCosts.castManaBase, actionCosts.movementStamina]) for (const key of Object.keys(prices)) prices[key] = 0;
  return { number, level };
}

// ── playing one ───────────────────────────────────────────────────────────────

const alive = (actor) => actor.lifecycle === "alive";
const isCompanion = (actor) => actor.alignment === "external" && actor.id !== WARD;
const isThreat = (actor) => actor.alignment === "dungeon";

/**
 * Play `problem` for HORIZON ticks. `planFor(actors)` gives each companion its goals; it is asked
 * at the start and again whenever someone falls (a goal completed or a member lost), never every
 * tick (`everyTick` is the control's). A new plan takes effect without costing a turn, as one kept in the Actor's context would.
 */
export async function play(problem, planFor = null, { everyTick = false } = {}) {
  const { simConfig } = problem.level;
  const initialState = structuredClone(problem.level.initialState);
  const runtime = createRuntime({ core: createCore(), adapters: {} });
  await runtime.init({ seed: simConfig.seed, simConfig, initialState });
  let actors = runtime.getActorSnapshot().actors;
  let standing = "";
  let plans = 0;
  let tick = 0;
  for (; tick < HORIZON; tick += 1) {
    const now = actors.filter(alive).map((actor) => actor.id).join();
    if (planFor && (everyTick || now !== standing)) {
      const goals = await planFor(actors);
      if (goals) {
        const progress = runtime.getTickFrames().at(-1)?.personaViews?.actor?.context?.strategies ?? {};
        initialState.strategies ??= {};
        for (const [id, next] of Object.entries(goals)) {
          // The Actor counts goals by place, so the ones behind it stay in front of the new ones.
          const behind = (initialState.strategies[id]?.goals ?? []).slice(0, progress[id]?.goal ?? 0);
          initialState.strategies[id] = { goals: [...behind, ...next] };
        }
        plans += 1;
      }
    }
    standing = now;
    if (!actors.some((actor) => isThreat(actor) && alive(actor)) || !actors.some((actor) => !isThreat(actor) && alive(actor))) break;
    await runtime.step();
    actors = runtime.getActorSnapshot().actors;
  }
  return { ticks: tick, plans, actors, progress: runtime.getTickFrames().at(-1)?.personaViews?.actor?.context?.strategies ?? {} };
}

/**
 * THE CONTROL: the greedy side's own rule, dealt every tick through the plan's channel. How far it
 * ends from the greedy side is the channel's own noise, reported beside the verdict; the page says
 * where the difference comes from.
 */
export function greedyAsPlan(actors) {
  const threats = actors.filter((actor) => isThreat(actor) && alive(actor));
  return Object.fromEntries(actors.filter((actor) => isCompanion(actor) && alive(actor) && actor.motivations.includes("attacking"))
    .map((companion) => [companion.id, threats.reduce((near, threat) => (!near || chebyshev(companion, threat) < chebyshev(companion, near) ? threat : near), null)])
    .filter(([, near]) => near).map(([id, near]) => [id, [{ kind: "defeat", target: near.id }]]));
}

/** [ward stands, companions standing, wardens down, turns left when it was over]. Higher is better. */
export function outcomeRank({ actors, ticks }) {
  return [
    actors.some((actor) => actor.id === WARD && alive(actor)) ? 1 : 0,
    actors.filter((actor) => isCompanion(actor) && alive(actor)).length,
    actors.filter((actor) => isThreat(actor) && !alive(actor)).length,
    actors.some((actor) => isThreat(actor) && alive(actor)) ? 0 : HORIZON - ticks,
  ];
}

// ── the plan ──────────────────────────────────────────────────────────────────

const chebyshev = (a, b) => Math.max(Math.abs(a.position.x - b.position.x), Math.abs(a.position.y - b.position.y));
/**
 * The largest share of `to` that one of `from`'s equipped casts takes off a turn, and the health a
 * turn it is worth. Core's order: a hit empties its kind's own vital, then spills into health, so
 * what stands in its way is that pool and the health behind it. What a lit draw absorbs harms nobody.
 */
export function hitOn(from, to) {
  let best = { share: 0, harm: 0 };
  for (const pair of from.affinities) {
    if (!["push", "pull"].includes(pair.expression)) continue;
    const effect = getActorAffinityEffect(pair.kind, pair.expression);
    if (!effect.overflow) continue;
    const amount = actorAffinityMagnitude(pair.expression, pair.intensity);
    const lands = receiverUnabsorbedAmount(to, pair, amount - receiverAbsorbedAmount(to, pair, amount));
    const health = to.vitals.health.current;
    const between = effect.vital === "health" ? 0 : to.vitals[effect.vital]?.current ?? 0;
    const share = Math.min(1, lands / (health + between));
    if (share > best.share) best = { share, harm: share * health };
  }
  return best;
}
const reachOf = (actor) => Math.max(1, ...actor.affinities.filter((pair) => pair.expression === "push").map((pair) => pair.stacks));

/** Weights on the plan's estimate: the best of `WEIGHT_GRID` on the tuning set, then fixed. */
export const PLAN_WEIGHTS = Object.freeze({ killTurns: 2, near: 1, risk: 0, guardAt: 0 });
/** `guardAt: 0` never asks for a guard; otherwise one is required while a warden is that near the ward. */
export const WEIGHT_GRID = Object.freeze([2, 4, 8].flatMap((killTurns) => [1, 4].flatMap((near) => [0, 1, 3].flatMap((risk) => (
  [0, 3].map((guardAt) => Object.freeze({ killTurns, near, risk, guardAt })))))));

/**
 * The group assignment as a constraint problem: x[companion, role] in {0, 1}, roles being
 * `strike:<warden>`, `guard` (the ward) and `bait` (keep away and draw a chase).
 *   - one role each; a warden takes no more strikers than fell it in `killTurns` turns, so a third
 *     hitter goes elsewhere; one guard at most, and one at least while a warden stands within
 *     `guardAt` tiles of the ward;
 *   - first the harm taken off the board (the most health a warden takes off anyone a turn,
 *     times the share of it this companion takes off a turn), less the companion's own risk, which a
 *     defending companion weighs double; baiting is worth nothing; then the fewest steps.
 * The plan sees every vital and slot of every actor, which is MORE than the Actor's own
 * observation shows. That favours the solver on purpose: see the page's rule.
 */
export function planProblem(actors, weights = PLAN_WEIGHTS) {
  const ward = actors.find((actor) => actor.id === WARD && alive(actor));
  const companions = actors.filter((actor) => isCompanion(actor) && alive(actor));
  const threats = actors.filter((actor) => isThreat(actor) && alive(actor));
  if (companions.length === 0 || threats.length === 0) return null;
  const party = [...companions, ...(ward ? [ward] : [])];
  const roles = [...threats.map((threat) => `strike:${threat.id}`), ...(ward ? ["guard"] : []), "bait"];
  const id = (companion, role) => `${companion.id}|${role}`;
  const variables = companions.flatMap((companion) => roles.map((role) => ({ id: id(companion, role), kind: "integer", min: 0, max: 1 })));
  const sum = (terms, relation, rightHandSide) => ({ kind: "linear", terms, relation, rightHandSide });
  const constraints = companions.map((companion) => sum(roles.map((role) => ({ variableId: id(companion, role), coefficient: 1 })), "=", 1));
  for (const threat of threats) {
    const best = companions.map((companion) => hitOn(companion, threat).share).sort((a, b) => b - a);
    let needed = 0;
    let dealt = 0;
    while (needed < best.length && dealt * weights.killTurns < 1) { dealt += best[needed]; needed += 1; }
    constraints.push(sum(companions.map((companion) => ({ variableId: id(companion, `strike:${threat.id}`), coefficient: 1 })), "<=", Math.max(1, needed)));
  }
  if (ward) {
    const guards = companions.map((companion) => ({ variableId: id(companion, "guard"), coefficient: 1 }));
    constraints.push(sum(guards, "<=", 1));
    if (companions.length > 1 && weights.guardAt > 0 && threats.some((threat) => chebyshev(threat, ward) <= weights.guardAt)) constraints.push(sum(guards, ">=", 1));
  }
  const worth = [];
  const steps = [];
  for (const companion of companions) {
    for (const threat of threats) {
      const variableId = id(companion, `strike:${threat.id}`);
      const deals = Math.max(...party.map((member) => hitOn(threat, member).harm));
      const walk = Math.max(0, chebyshev(companion, threat) - reachOf(companion));
      const kill = hitOn(companion, threat).share;
      const riskWeight = companion.motivations.includes("defending") ? 2 * weights.risk : weights.risk;
      const risk = riskWeight * hitOn(threat, companion).share;
      worth.push({ variableId, coefficient: Math.round(1000 * (deals * kill * weights.near / (weights.near + walk) - risk)) });
      steps.push({ variableId, coefficient: walk });
    }
  }
  return {
    variables, constraints,
    objective: { kind: "lexicographic", priorities: [
      { sense: "maximize", expression: { kind: "linear", terms: worth } },
      { sense: "minimize", expression: { kind: "linear", terms: steps } },
    ] },
    context: { companions: companions.map((entry) => entry.id), threats: threats.map((entry) => entry.id), roles },
  };
}

/** A chosen role as the goals the Actor already follows. A striker goes on to the rest, most harmful first. */
export function goalsForRole(role, actors) {
  if (role === "guard") return [{ kind: "guard", target: WARD, radius: 3 }];
  if (role === "bait") return [{ kind: "survive", distance: 3 }];
  const first = role.slice("strike:".length);
  const strength = (threat) => Math.max(...actors.filter((actor) => !isThreat(actor)).map((member) => hitOn(threat, member).harm));
  const rest = actors.filter((actor) => isThreat(actor) && alive(actor) && actor.id !== first)
    .sort((a, b) => strength(b) - strength(a) || (a.id < b.id ? -1 : 1));
  return [first, ...rest.map((threat) => threat.id)].map((target) => ({ kind: "defeat", target }));
}

export const goalsOf = (roleOf, actors) => Object.fromEntries(Object.entries(roleOf).map(([id, role]) => [id, goalsForRole(role, actors)]));

export function rolesFromAssignments(assignments) {
  return Object.fromEntries(Object.entries(assignments).filter(([, value]) => value === 1).map(([variable]) => variable.split("|")));
}

/** Every assignment `planProblem` allows, scored by its objective: what a plain loop answers. */
export function bestByEnumeration(problem) {
  const { companions, roles } = problem.context;
  const total = (terms, chosen) => terms.reduce((sum, term) => sum + (chosen.has(term.variableId) ? term.coefficient : 0), 0);
  const holds = ({ terms, relation, rightHandSide }, chosen) => {
    const value = total(terms, chosen);
    return relation === "<=" ? value <= rightHandSide : relation === ">=" ? value >= rightHandSide : value === rightHandSide;
  };
  let best = null;
  for (const choice of assignmentsOf(companions, roles)) {
    const chosen = new Set(Object.entries(choice).map(([id, role]) => `${id}|${role}`));
    if (!problem.constraints.every((constraint) => holds(constraint, chosen))) continue;
    const [worth, steps] = problem.objective.priorities.map((priority) => total(priority.expression.terms, chosen));
    if (!best || worth > best.worth || (worth === best.worth && steps < best.steps)) best = { roles: choice, worth, steps };
  }
  return best;
}

export function* assignmentsOf(companions, roles) {
  const [first, ...rest] = companions;
  if (first === undefined) { yield {}; return; }
  for (const role of roles) for (const others of assignmentsOf(rest, roles)) yield { [first]: role, ...others };
}

/**
 * The solver's planner over the shipped Z3 adapter. `seen` collects what each solve
 * cost and whether a plain loop over the same problem agrees with it.
 */
export function createZ3Planner(seen = [], { adapter = createHybridConstraintSolverAdapter(), weights = PLAN_WEIGHTS } = {}) {
  return async (actors) => {
    const problem = planProblem(actors, weights);
    if (!problem) return null;
    let started = performance.now();
    const result = await adapter.solve({ problem: { ...problem, domain: BORROWED_DOMAIN } });
    const solverMs = performance.now() - started;
    started = performance.now();
    const loop = bestByEnumeration(problem);
    const loopMs = performance.now() - started;
    const agrees = result.status === "fulfilled"
      ? Boolean(loop) && result.model.objectiveValues[0] === loop.worth && result.model.objectiveValues[1] === loop.steps
      : result.status === "unsat" && !loop;
    seen.push({ status: result.status, agrees, solverMs, loopMs });
    // Anything but an answer leaves the companions on their own Strategy; nobody waits for a plan.
    return result.status === "fulfilled" ? goalsOf(rolesFromAssignments(result.model.assignments), actors) : null;
  };
}

/** The best any fixed opening assignment does in play: what a better objective could still win. */
export async function ceilingRank(problem) {
  const { actors } = problem.level.initialState;
  const { context } = planProblem(actors);
  let best = null;
  for (const roleOf of assignmentsOf(context.companions, context.roles)) {
    let asked = false;
    const rank = outcomeRank(await play(problem, (now) => (asked ? null : (asked = true, goalsOf(roleOf, now)))));
    if (best === null || compareRank(rank, best) > 0) best = rank;
  }
  return best;
}

// ── the run ───────────────────────────────────────────────────────────────────

export async function measureCase(number, { ceiling = false } = {}) {
  const problem = encounter(number);
  const seen = [];
  const greedy = outcomeRank(await play(problem));
  const planned = outcomeRank(await play(problem, createZ3Planner(seen)));
  const control = outcomeRank(await play(problem, async (actors) => greedyAsPlan(actors), { everyTick: true }));
  return { number, greedy, planned, control, seen, ...(ceiling ? { ceiling: await ceilingRank(problem) } : {}) };
}

/** One tuning encounter under every setting. The loop stands in for Z3: same answers, far quicker. */
export async function gridCase(number) {
  const problem = encounter(number);
  const greedy = outcomeRank(await play(problem));
  const signs = [];
  for (const weights of WEIGHT_GRID) {
    const planned = await play(problem, async (actors) => {
      const posed = planProblem(actors, weights);
      const best = posed && bestByEnumeration(posed);
      return best && goalsOf(best.roles, actors);
    });
    signs.push(compareRank(outcomeRank(planned), greedy));
  }
  return { number, signs };
}

/** Feed measured rows to the shared ledger (#298), which owns the verdict. */
export async function judge(rows) {
  return runSolverLedger({
    domain: "actor_strategy_plan (proposed)", cases: rows,
    fallback: async (row) => row.greedy, solver: async (row) => row.planned, rank: (answer) => answer,
    verdictRule: { minSolverBetterFraction: STRATEGY_PLAN_VERDICT.minSolverBetterFraction,
      maxFallbackBetter: Math.floor(STRATEGY_PLAN_VERDICT.maxFallbackBetterFraction * rows.length) },
  });
}

function flag(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  return index < 0 ? fallback : process.argv[index + 1];
}

/** One process per job: `--worker <n>` measures every jobs-th case and prints a row a line. */
async function runWorker(numbers, measure) {
  for (const number of numbers) process.stdout.write(`${JSON.stringify(await measure(number))}\n`);
  process.exit(0);
}

function collect(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url), ...args], { stdio: ["ignore", "pipe", "inherit"] });
    let text = "";
    child.stdout.on("data", (chunk) => { text += chunk; });
    child.on("close", (code) => (code === 0 ? resolve(text.trim().split("\n").filter(Boolean).map((line) => JSON.parse(line)))
      : reject(new Error(`worker ${args.join(" ")} exited ${code}`))));
  });
}

async function main() {
  const grid = process.argv.includes("--grid");
  const setName = grid ? "tuning" : flag("set", "verdict");
  const set = CASE_SETS[setName];
  if (!set) throw new Error(`--set must be one of ${Object.keys(CASE_SETS).join(", ")}`);
  const jobs = Number(flag("jobs", "4"));
  const ceilingBelow = set.from + Number(flag("ceiling", "0"));
  const numbers = Array.from({ length: set.count }, (_, index) => set.from + index);
  const worker = flag("worker", null);
  if (worker !== null) return runWorker(numbers.filter((_, index) => index % jobs === Number(worker)),
    grid ? gridCase : (number) => measureCase(number, { ceiling: number < ceilingBelow }));

  const passed = [...(grid ? ["--grid"] : []), "--set", setName, "--jobs", String(jobs), "--ceiling", flag("ceiling", "0")];
  const rows = (await Promise.all(Array.from({ length: jobs }, (_, index) => collect([...passed, "--worker", String(index)]))))
    .flat().sort((a, b) => a.number - b.number);
  if (rows.length !== set.count) throw new Error(`measured ${rows.length} of ${set.count} cases`);
  if (grid) {
    const count = (index, sign) => rows.filter((row) => row.signs[index] === sign).length;
    const settings = WEIGHT_GRID.map((weights, index) => ({ ...weights, better: count(index, 1), worse: count(index, -1) }));
    for (const setting of settings.sort((a, b) => (b.better - b.worse) - (a.better - a.worse))) console.log(JSON.stringify(setting));
    return undefined;
  }
  const report = await judge(rows);
  const solves = rows.flatMap((row) => row.seen);
  const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
  const withCeiling = rows.filter((row) => row.ceiling);
  const wins = (rank) => rank[0] === 1 && rank[3] > 0;
  console.log(JSON.stringify({
    set: setName, verdict: report.verdict, reasons: report.reasons, counters: report.counters,
    encountersWon: { greedy: rows.filter((row) => wins(row.greedy)).length, planned: rows.filter((row) => wins(row.planned)).length },
    control: { better: rows.filter((row) => compareRank(row.control, row.greedy) > 0).length,
      worse: rows.filter((row) => compareRank(row.control, row.greedy) < 0).length },
    solves: { count: solves.length, notFulfilled: solves.filter((entry) => entry.status !== "fulfilled").length,
      loopDisagrees: solves.filter((entry) => !entry.agrees).length,
      medianSolverMs: median(solves.map((entry) => entry.solverMs)), medianLoopMs: median(solves.map((entry) => entry.loopMs)) },
    ...(withCeiling.length > 0 ? { ceiling: { cases: withCeiling.length,
      someAssignmentBeatsGreedy: withCeiling.filter((row) => compareRank(row.ceiling, row.greedy) > 0).length,
      planReachesIt: withCeiling.filter((row) => compareRank(row.planned, row.ceiling) >= 0).length } } : {}),
    ...(process.argv.includes("--rows") ? { rows: rows.map(({ seen, ...row }) => row) } : {}),
  }, null, 2));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await main();
