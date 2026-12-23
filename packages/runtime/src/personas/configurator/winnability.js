/**
 * #304 — "is this level winnable?": can the level's delver reach the exit alive within a bounded
 * number of turns? A feasibility report; only a caller that asks for a guarantee is refused one.
 *
 * It is a search, not a second rulebook: each step is one real core turn (`createActorTurn`) taken on
 * a detached copy of the level, so move legality, costs, fields, upkeep, regeneration and exit dwell
 * are core's own. Nothing here ticks a live game or mutates the level it is given.
 *
 * What it covers: one delver, with walls, hazards, blockers and resources. A level where any other
 * actor acts (a warden, a companion, an AI) is `deferred`, since what they do is theirs to decide.
 * The delver may wait, step, sprint in a line, cast an equipped push or pull at an actor in reach
 * (itself included), equip at any level held, unequip and take. `not_winnable` is a claim about those actions: raising
 * barriers, watching and casts at an empty tile are not searched, nor is looting a defeated actor of
 * an affinity that lasts or tops up (see `steadyPair`).
 *
 * The bound is a count of core turns, never a clock, so the same level always gets the same answer.
 * Z3 was measured against this search and not adopted: docs/design/winnability-solver-ledger.md.
 */
import { createActorRegistry } from "../../../../core-ts/src/state/actor-registry.ts";
import { affinityIntensity, affinityKey, affinityPayableMana, equippedActorAffinities } from "../../../../core-ts/src/state/actor-inventory.ts";
import { actorHoldingsClaimableBy } from "../../../../core-ts/src/state/actor-holdings.ts";
import { createActorTurn } from "../../../../core-ts/src/rules/actor-turn.ts";
import { actorCastableAffinities } from "../../../../core-ts/src/rules/actor-cast.ts";
import { affinityRole } from "../../../../core-ts/src/state/affinity-table.ts";
import { EXIT_DWELL_TICKS } from "../../../../core-ts/src/rules/actor-exit.ts";
import { EIGHT_WAY_DELTAS } from "../_shared/movement-directions.js";
import { chebyshev } from "./placement-constraints.js";

/** Core turns the search for a way out may take, and each search that asks what binds. */
export const WINNABLE_MAX_CORE_TURNS = 4000;
/** The default horizon: this many turns for each step of the shortest walk, and never fewer than the floor. */
const TURNS_PER_STEP = 3;
const MIN_TURNS = 20;
/** How many times the horizon is stretched to ask whether time was what ran out. */
const LONGER_HORIZON = 4;
/** A pool no level can spend, for asking which limit binds. */
const AMPLE = 1_000_000;

const alive = (actor) => actor.lifecycle === "alive";
const motivationKinds = (actor) => (Array.isArray(actor?.motivations) ? actor.motivations : [])
  .map((entry) => (typeof entry === "string" ? entry : entry?.kind)).filter(Boolean);
const deferred = (reason, detail) => ({ status: "deferred", reason, ...(detail ? { detail } : {}) });

/** Steps from every cell to the nearest exit over open terrain, blockers ignored; absent when none reaches. */
function stepsToExit({ dimensions: { width, height }, terrain }) {
  const steps = new Map();
  const queue = [];
  terrain.forEach((tile, index) => { if (tile === "exit") { steps.set(index, 0); queue.push(index); } });
  for (let head = 0; head < queue.length; head += 1) {
    const index = queue[head];
    const x = index % width;
    const y = Math.floor(index / width);
    for (const { dx, dy } of EIGHT_WAY_DELTAS) {
      const next = (y + dy) * width + x + dx;
      if (x + dx < 0 || y + dy < 0 || x + dx >= width || y + dy >= height || steps.has(next) || terrain[next] === "wall") continue;
      steps.set(next, steps.get(index) + 1);
      queue.push(next);
    }
  }
  return ({ x, y }) => steps.get(y * width + x);
}

/** The fewest further turns that could still leave: a sprint covers two steps, and leaving takes the dwell. */
function fewestTurns(delver, stepsFrom) {
  const steps = stepsFrom(delver.position);
  if (steps === undefined) return Infinity;
  return steps === 0 ? EXIT_DWELL_TICKS - (delver.exitDwell ?? 0) : Math.ceil(steps / 2) + EXIT_DWELL_TICKS - 1;
}

/**
 * A pair whose use never does better for its holder having less: a cast (push or pull) that is not a
 * restoring steal, which takes only what its caster lacks. While the delver holds only these, and no one
 * else draws, a state with every pool at least as full can copy any plan of the emptier one.
 */
const steadyPair = ({ kind, expression }) => (expression === "push" || expression === "pull") && affinityRole(kind, expression) !== "defence";
const holdingPair = (holding) => ({ kind: holding.affinity, expression: holding.expression });

function poolsComparable(snapshot, delverId) {
  return snapshot.actors.every((actor) => (actor.id === delverId ? actor.affinities.every(steadyPair)
    : actor.affinities.every((pair) => pair.expression !== "draw")
      && actor.holdings.every((holding) => holding.kind !== "affinity" || steadyPair(holdingPair(holding)))));
}

/** Every slot change: unequip, or equip any held affinity at any level it holds, over any slot when all are full. */
function equipOptions(delver) {
  const running = new Map(equippedActorAffinities(delver).map((pair) => [affinityKey(pair), pair]));
  const list = [...running.keys()].map((key) => ({ kind: "unequip_affinity", params: { affinityKey: key } }));
  const full = running.size >= (delver.affinitySlots ?? 1);
  for (const held of delver.affinities) {
    const key = affinityKey(held);
    const now = running.get(key);
    const replaced = full && !now ? [...running.keys()] : [undefined];
    for (let stacks = held.stacks; stacks >= 1; stacks -= 1) for (let intensity = affinityIntensity(held); intensity >= 1; intensity -= 1) {
      if (now && now.stacks === stacks && affinityIntensity(now) === intensity) continue;
      for (const replaceKey of replaced) {
        list.push({ kind: "equip_affinity", params: { affinityKey: key, ...(replaceKey ? { replaceKey } : {}), stacks, intensity } });
      }
    }
  }
  return list;
}

/** Everything worth trying from a state, as `{ command, action }`: the play command and core's action. */
function options({ registry, snapshot, delver, prices, comparable }) {
  const list = [{ command: { kind: "wait" }, action: { kind: "wait" } }];
  for (const { dx, dy, direction } of EIGHT_WAY_DELTAS) {
    const step = { x: delver.position.x + dx, y: delver.position.y + dy };
    if (registry.explainMove(delver.id, step) !== null) continue;
    list.push({ command: { kind: "move", params: { direction } }, action: { kind: "move", params: { target: step } } });
    const far = { x: step.x + dx, y: step.y + dy };
    if (registry.explainMove(delver.id, far, step) !== null) continue;
    list.push({ command: { kind: "move", params: { direction, sprint: true } }, action: { kind: "move", params: { target: far, via: step } } });
  }
  const same = (command) => list.push({ command, action: command });
  for (const [key, { range, mana }] of Object.entries(actorCastableAffinities(delver, prices))) {
    if (mana === undefined || mana > affinityPayableMana(delver, key)) continue;
    for (const target of snapshot.actors) {
      if (alive(target) && chebyshev(delver.position, target.position) <= range) {
        same({ kind: "cast_affinity", params: { targetId: target.id, affinityKey: key } });
      }
    }
  }
  if (delver.capabilities.canEquip) {
    for (const command of equipOptions(delver)) same(command);
  }
  for (const source of snapshot.actors) {
    if (source.id === delver.id || chebyshev(delver.position, source.position) > 1 || !actorHoldingsClaimableBy(delver, source)) continue;
    for (const holding of source.holdings) {
      if (holding.claimedBy !== null || comparable && holding.kind === "affinity" && !steadyPair(holdingPair(holding))) continue;
      same({ kind: "take", params: { targetId: source.id, holdingId: holding.id } });
    }
  }
  return list;
}

/** One core turn on a detached copy: the registry snapshot after it, or null when core refuses the action. */
function coreTurn({ registry, action, delverId, tick, costs, seed }) {
  const turn = createActorTurn(registry, tick, costs, undefined, { seed });
  if (!turn.apply({ ...action, actorId: delverId, tick })) return null;
  turn.closeActions();
  turn.resolveFields();
  turn.regenerate();
  turn.resolveExits();
  return registry.snapshot();
}

/** A state's identity, and the delver's pools when a fuller one may stand for an emptier one. */
function describe(snapshot, delver, turn, comparable) {
  const pools = Object.values(delver.vitals);
  const { terrain: _terrain, dimensions: _dimensions, ...rest } = snapshot;
  // Creeping fields move by the tick, so while one is on the board the turn is part of the state.
  const clock = snapshot.spreadEmbers ? turn : null;
  if (!comparable) return { key: JSON.stringify([clock, rest]), levels: [] };
  const vitals = Object.fromEntries(Object.entries(delver.vitals).map(([vital, { max, regen }]) => [vital, { max, regen }]));
  const actors = snapshot.actors.map((actor) => (actor.id === delver.id ? { ...actor, vitals } : actor));
  return { key: JSON.stringify([clock, { ...rest, actors }]), levels: pools.map(({ current }) => current) };
}

/** Remember a state unless one at least as good, no later, is already known; false when one is. */
function remember(seen, { key, levels }, turn, prune) {
  const known = seen.get(key) ?? [];
  const covers = (a, b) => a.turn <= b.turn && a.levels.every((level, index) => level >= b.levels[index]);
  const entry = { turn, levels };
  if (known.some((other) => covers(other, entry) && (prune || covers(entry, other)))) return false;
  seen.set(key, prune ? [...known.filter((other) => !covers(entry, other)), entry] : [...known, entry]);
  return true;
}

/**
 * Search core's turns from `start`. `{ found, plan }`, `{ found: false, ranOut }` once every state
 * within the horizon is settled (`ranOut`: some were cut only by the horizon), or `{ bounded: true }`.
 */
function search({ start, delverId, costs, seed, withinTurns, budget, prune }) {
  const stepsFrom = stepsToExit(start);
  const comparable = poolsComparable(start, delverId);
  const seen = new Map();
  const buckets = [];
  let ranOut = false;
  const push = (node) => {
    // Toward the exit first, then sooner: a plan is wanted, not the shortest one.
    const rank = node.turn + 4 * (stepsFrom(node.delver.position) ?? 0);
    (buckets[rank] ??= { items: [], head: 0 }).items.push(node);
  };
  const delverOf = (snapshot) => snapshot.actors.find((actor) => actor.id === delverId);
  push({ snapshot: start, delver: delverOf(start), turn: 0, parent: null, command: null });
  for (;;) {
    const bucket = buckets.find((entry) => entry && entry.head < entry.items.length);
    if (!bucket) return { found: false, ranOut };
    const node = bucket.items[bucket.head];
    bucket.items[bucket.head] = undefined;
    bucket.head += 1;
    const turn = node.turn + 1;
    for (const { command, action } of options({ registry: createActorRegistry(node.snapshot), snapshot: node.snapshot,
      delver: node.delver, prices: { castManaBase: costs.castManaBase }, comparable })) {
      if (budget.left <= 0) return { bounded: true };
      budget.left -= 1;
      const snapshot = coreTurn({ registry: createActorRegistry(node.snapshot), action, delverId, tick: turn, costs, seed });
      const delver = snapshot && delverOf(snapshot);
      if (!delver || delver.lifecycle === "defeated") continue;
      const next = { snapshot, delver, turn, parent: node, command };
      if (delver.lifecycle === "exited") {
        const plan = [];
        for (let at = next; at.command; at = at.parent) plan.unshift(at.command);
        return { found: true, plan };
      }
      const fewest = fewestTurns(delver, stepsFrom);
      if (fewest === Infinity) continue;
      if (turn + fewest > withinTurns) { ranOut = true; continue; }
      if (remember(seen, describe(snapshot, delver, turn, comparable), turn, prune)) push(next);
    }
  }
}

/** The start with some of the delver's pools made ample. */
function withAmple(start, delverId, vitals) {
  return { ...start, actors: start.actors.map((actor) => (actor.id !== delverId ? actor : { ...actor, vitals: { ...actor.vitals,
    ...Object.fromEntries(vitals.map((vital) => [vital, { regen: actor.vitals[vital]?.regen ?? 0, current: AMPLE, max: AMPLE }])) } })) };
}

/**
 * What binds: each limit that, lifted alone, lets the delver out; else the three pools if lifting
 * them together does. Empty when nothing tried does, or the bound came first (`bindingIncomplete`).
 */
function nameBinding(ask, delver, ranOut) {
  const { start, delverId } = ask;
  const pools = [delver.defeatVital, "mana", "stamina"];
  let incomplete = false;
  const lifts = (change) => {
    const result = search({ ...ask, ...change, budget: { left: ask.maxCoreTurns } });
    if (result.bounded) incomplete = true;
    return result.found === true;
  };
  const binding = pools.filter((vital) => lifts({ start: withAmple(start, delverId, [vital]) }));
  const blocks = (actor) => actor.id !== delverId && alive(actor) && actor.capabilities.blocksMovement;
  if (start.actors.some(blocks) && lifts({ start: { ...start, actors: start.actors.filter((actor) => !blocks(actor)) } })) binding.push("blockers");
  if (ranOut && lifts({ withinTurns: ask.withinTurns * LONGER_HORIZON })) binding.push("turns");
  const together = binding.length === 0 && lifts({ start: withAmple(start, delverId, pools) });
  return { binding: together ? pools : binding, ...(together ? { bindingTogether: true } : {}),
    ...(incomplete ? { bindingIncomplete: true } : {}) };
}

function chooseDelver({ actors, presentation, delverId }) {
  const candidates = actors.filter((actor) => alive(actor) && actor.capabilities.canExit);
  if (delverId !== undefined) return candidates.find((actor) => actor.id === delverId);
  return candidates.find((actor) => motivationKinds(actor).includes("user_controlled"))
    ?? candidates.find((actor) => presentation?.[actor.id]?.category === "delver");
}

/**
 * @param {object} args
 * @param {object} args.simConfig      the built level's SimConfigArtifact
 * @param {object} args.initialState   its InitialStateArtifact
 * @param {string} [args.delverId]     who must get out; by default the first playable delver, else the first delver
 * @param {number} [args.withinTurns]  the horizon; by default three turns a step of the shortest walk, at least 20
 * @param {number} [args.maxCoreTurns] how many core turns each search may take
 * @param {boolean} [args.nameLimits]  false skips the extra searches that name what binds (`binding` is then absent)
 * @param {boolean} [args.prune]       false keeps dominated states (a cross-check for tests; same verdict, slower)
 * @returns {{ status: "winnable", delverId: string, withinTurns: number, turns: number, plan: object[] }
 *   | { status: "not_winnable", delverId: string, withinTurns: number, anyHorizon: boolean, binding?: string[],
 *       bindingTogether?: true, bindingIncomplete?: true }
 *   | { status: "deferred", reason: string, detail?: string }}
 *   `plan` is play commands, one a turn. `anyHorizon`: no number of turns would do, with the actions searched.
 */
export function checkLevelWinnable({ simConfig, initialState, delverId, withinTurns, maxCoreTurns = WINNABLE_MAX_CORE_TURNS, nameLimits = true, prune = true } = {}) {
  const data = simConfig?.layout?.data;
  const costs = { castManaBase: simConfig?.actionCosts?.castManaBase, movementStamina: simConfig?.actionCosts?.movementStamina };
  if (!data || !Array.isArray(initialState?.actors)) return deferred("no_level");
  if (!costs.castManaBase || !costs.movementStamina) return deferred("unpriced_level", "the level carries no action costs");
  if (withinTurns !== undefined && (!Number.isSafeInteger(withinTurns) || withinTurns < 1)) throw new Error("withinTurns must be a whole number of at least 1.");
  const others = (simConfig.objectives ?? []).filter((objective) => objective.required !== false && objective.kind !== "reach_exit");
  if (others.length > 0) return deferred("objective_not_exit", `the level also asks for ${others.map(({ kind }) => kind).join(", ")}`);

  const start = createActorRegistry({ dimensions: { width: data.width, height: data.height }, terrain: data.terrain, actors: initialState.actors }).snapshot();
  const delver = chooseDelver({ actors: start.actors, presentation: initialState.presentation, delverId });
  if (!delver) return deferred("no_delver", "no living delver that can leave by the exit");
  const acting = start.actors.filter((actor) => actor.id !== delver.id && alive(actor)
    && (motivationKinds(actor).length > 0 || initialState.strategies?.[actor.id]));
  if (acting.length > 0) return deferred("other_actors_act", `${acting.map(({ id }) => id).join(", ")} would act too`);

  const steps = stepsToExit(start)(delver.position);
  const horizon = withinTurns ?? Math.max(MIN_TURNS, TURNS_PER_STEP * (steps ?? 0));
  const about = { delverId: delver.id, withinTurns: horizon };
  if (steps === undefined) return { status: "not_winnable", ...about, anyHorizon: true, binding: ["walls"] };

  const ask = { start, delverId: delver.id, costs, seed: simConfig.seed ?? 0, withinTurns: horizon, prune, maxCoreTurns };
  const outcome = search({ ...ask, budget: { left: maxCoreTurns } });
  if (outcome.bounded) return deferred("search_bound", `no way out found in ${maxCoreTurns} core turns`);
  if (outcome.found) return { status: "winnable", ...about, turns: outcome.plan.length, plan: outcome.plan };
  return { status: "not_winnable", ...about, anyHorizon: !outcome.ranOut,
    ...(nameLimits ? nameBinding(ask, delver, outcome.ranOut) : {}) };
}

/**
 * The guarantee a caller asked for: throws unless the report says `winnable`. A level that could not be
 * judged carries no guarantee either, so it is refused with the reason.
 */
export function requireLevelWinnable(report) {
  if (report.status === "winnable") return;
  throw new Error(`${describeWinnable(report)} (a winnable level was required)`);
}

/** One sentence on a report that is not `winnable`. */
export function describeWinnable({ status, withinTurns, anyHorizon, binding = [], bindingTogether, reason, detail }) {
  if (status === "deferred") return `this level cannot be shown winnable: ${detail ?? reason}`;
  const limits = binding.length > 0 ? `; what binds: ${binding.join(bindingTogether ? " and " : ", ")}` : "";
  return `this level is not winnable within ${withinTurns} turns${anyHorizon ? ", or any number," : ""} by the moves searched${limits}`;
}
