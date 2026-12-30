/**
 * Strategies (Phase 2b): standing orders an actor follows on its own turns.
 *
 * A strategy is data: an ordered list of GOALS and, optionally, conditional TACTICS.
 *   goals    reach · defeat · guard · follow · lead · take · hold · survive
 *   tactics  { when: <condition>, do: <action> }, first match wins, checked before goals; an actor
 *            with a temperament (#675) draws among the matches instead, earlier ones likelier
 *   when     vital/below (optionally with hostileWithin, #758) · hostileWithin · defeated · tickAtLeast
 *            hitBy (a kind, optionally by cast or field) · hitByCast · structureOnRoute (#718)
 *
 * Every condition reads only what the actor can observe (the seat rule): its own record, the
 * actors and cells in its scoped view, the hits it felt last turn (core's `readActorReceivedHits`:
 * its own only, an unseen source unnamed) and the tick. `STRATEGY_CONDITION_INPUTS` names the
 * context each one reads; a guard test fails any condition that reads anything else.
 *
 * How much of it an actor follows is set by its thinking motivation (decision 5,
 * 2026-10-14). The tiers are monotonic:
 *   none or reflexive        nothing: the actor plays its motivations as before
 *   goal_oriented            the goals, in order
 *   strategy_focused         the goals and the tactics
 *   user_controlled or ai_controlled  the goals and the tactics, on every turn it is not commanded
 * The parts an actor cannot follow are ignored and reported, never refused.
 *
 * Goals run in order. A goal that finishes hands over to the next; a standing goal
 * (guard, follow, survive) never finishes. A goal whose target is out of sight leaves
 * the turn to the actor's motivations ("searching"); one that cannot be met ("stalled":
 * an unknown target, no route, a guarded or followed ally gone) does the same and says
 * why. Progress is kept per actor in the Actor's own serializable context.
 *
 * Everything here is pure: a function of the strategy, the actor's progress entry and
 * this turn's observation. Legality stays core's.
 */
import {
  DEFAULT_DELTAS,
  chebyshevDistance,
  isDiagonalStepAllowed,
  isOccupied,
  isPassable,
  isSqueezeAllowed,
} from "./proposal-helpers.js";
import { actorHoldingsClaimableBy, actorHoldingsOpen } from "../../../../core-ts/src/state/actor-holdings.ts";
import { equippedActorAffinities, equippedActorAffinityKeys } from "../../../../core-ts/src/state/actor-inventory.ts";
import { readOppositeAffinityKind } from "../../../../core-ts/src/rules/actor-observation.ts";
import { AFFINITY_KINDS } from "../../contracts/domain-constants.js";

export const STRATEGY_GOAL_KINDS = Object.freeze(["reach", "defeat", "guard", "follow", "lead", "take", "hold", "survive"]);
export const STRATEGY_VITALS = Object.freeze(["health", "mana", "stamina", "durability"]);
/** A tactic's `do` may name this instead of an id: the nearest hostile the actor can see. */
export const NEAREST_HOSTILE = "nearest_hostile";
/** A tactic's `do` may name this instead of an id: whoever struck the actor last turn, when it saw them (#718). */
export const LAST_ATTACKER = "attacker";
/** A tactic's `do` may name this instead of an id: the structure `structureOnRoute` found (#718). */
export const ROUTE_STRUCTURE = "route_structure";
/** A tactic's `do` may name this instead of an id: the nearest ally it can see, for a restoring cast (#719). */
export const NEAREST_ALLY = "nearest_ally";
export const TARGET_SELECTORS = Object.freeze([NEAREST_HOSTILE, LAST_ATTACKER, ROUTE_STRUCTURE, NEAREST_ALLY]);
/** A tactic action beyond the command vocabulary: step away from the nearest hostile. */
export const RETREAT = "retreat";
/** How a hit reached the actor (#718): another's cast, or a lasting field it stood in. */
export const HIT_EVENTS = Object.freeze(["cast", "field"]);

export const STRATEGY_DEPTH = Object.freeze({ NONE: "none", GOALS: "goals", FULL: "full" });
export const STRATEGY_STATUS = Object.freeze({
  ACTIVE: "active", SEARCHING: "searching", STALLED: "stalled", DONE: "done", IGNORED: "ignored",
});

const GOAL_DEFAULTS = Object.freeze({ guard: { radius: 2 }, follow: { distance: 1 }, lead: { distance: 3 }, survive: { distance: 3 } });

const isPlainObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const isId = (value) => typeof value === "string" && value.trim().length > 0;
const isNonNegativeInteger = (value) => Number.isInteger(value) && value >= 0;
const isPositiveInteger = (value) => Number.isInteger(value) && value > 0;

function fail(message) {
  throw new Error(`Actor strategy: ${message}`);
}

function normalizePlace(place, label, { allowExit }) {
  if (allowExit && place === "exit") return "exit";
  if (isPlainObject(place) && isNonNegativeInteger(place.x) && isNonNegativeInteger(place.y)) {
    return { x: place.x, y: place.y };
  }
  return fail(`${label} needs a place {x, y}${allowExit ? " or \"exit\"" : ""} (received ${JSON.stringify(place)}).`);
}

function normalizeTarget(target, label) {
  if (!isId(target)) fail(`${label} needs a target actor id (received ${JSON.stringify(target)}).`);
  return target.trim();
}

function normalizeGoal(goal, index) {
  const label = `goals[${index}]`;
  if (!isPlainObject(goal)) fail(`${label} must be an object { kind, ... }.`);
  if (!STRATEGY_GOAL_KINDS.includes(goal.kind)) {
    fail(`${label} has unknown kind ${JSON.stringify(goal.kind)} (expected ${STRATEGY_GOAL_KINDS.join(", ")}).`);
  }
  const range = (key) => {
    const value = goal[key] ?? GOAL_DEFAULTS[goal.kind][key];
    if (!isPositiveInteger(value)) fail(`${label} ${goal.kind} ${key} must be a positive integer (received ${JSON.stringify(goal[key])}).`);
    return value;
  };
  switch (goal.kind) {
    case "reach":
      return { kind: "reach", place: normalizePlace(goal.place, `${label} reach`, { allowExit: true }) };
    case "defeat":
    case "take":
      return { kind: goal.kind, target: normalizeTarget(goal.target, `${label} ${goal.kind}`) };
    case "guard":
      return { kind: "guard", target: normalizeTarget(goal.target, `${label} guard`), radius: range("radius") };
    case "follow":
      return { kind: "follow", target: normalizeTarget(goal.target, `${label} follow`), distance: range("distance") };
    case "lead":
      return { kind: "lead", target: normalizeTarget(goal.target, `${label} lead`),
        place: normalizePlace(goal.place ?? "exit", `${label} lead`, { allowExit: true }), distance: range("distance") };
    case "hold": {
      if (!isPositiveInteger(goal.ticks)) fail(`${label} hold ticks must be a positive integer (received ${JSON.stringify(goal.ticks)}).`);
      return { kind: "hold", place: normalizePlace(goal.place, `${label} hold`, { allowExit: false }), ticks: goal.ticks };
    }
    default:
      return { kind: "survive", distance: range("distance") };
  }
}

function normalizeCondition(when, label) {
  if (!isPlainObject(when)) fail(`${label} when must be an object.`);
  const keys = Object.keys(when);
  if (keys.includes("vital")) {
    if (!STRATEGY_VITALS.includes(when.vital)) fail(`${label} when.vital must be one of ${STRATEGY_VITALS.join(", ")}.`);
    if (!Number.isFinite(when.below) || when.below <= 0 || when.below > 100) {
      fail(`${label} when.below must be a percentage in (0, 100] (received ${JSON.stringify(when.below)}).`);
    }
    // #758: a vital condition may also need a hostile within N tiles (break-off retreats only then).
    if (when.hostileWithin !== undefined && !isNonNegativeInteger(when.hostileWithin)) {
      fail(`${label} when.hostileWithin must be a whole number of tiles.`);
    }
    return { vital: when.vital, below: when.below, ...(when.hostileWithin !== undefined ? { hostileWithin: when.hostileWithin } : {}) };
  }
  if (keys.includes("hostileWithin")) {
    if (!isNonNegativeInteger(when.hostileWithin)) fail(`${label} when.hostileWithin must be a whole number of tiles.`);
    return { hostileWithin: when.hostileWithin };
  }
  if (keys.includes("defeated")) return { defeated: normalizeTarget(when.defeated, `${label} when.defeated`) };
  if (keys.includes("tickAtLeast")) {
    if (!isNonNegativeInteger(when.tickAtLeast)) fail(`${label} when.tickAtLeast must be a whole tick number.`);
    return { tickAtLeast: when.tickAtLeast };
  }
  if (keys.includes("hitBy")) {
    if (!AFFINITY_KINDS.includes(when.hitBy)) {
      fail(`${label} when.hitBy must be an affinity kind (${AFFINITY_KINDS.join(", ")}), received ${JSON.stringify(when.hitBy)}.`);
    }
    if (when.by !== undefined && !HIT_EVENTS.includes(when.by)) {
      fail(`${label} when.by must be ${HIT_EVENTS.join(" or ")} (received ${JSON.stringify(when.by)}).`);
    }
    return { hitBy: when.hitBy, ...(when.by !== undefined ? { by: when.by } : {}) };
  }
  if (keys.includes("hitByCast")) {
    if (when.hitByCast !== true) fail(`${label} when.hitByCast must be true (received ${JSON.stringify(when.hitByCast)}).`);
    return { hitByCast: true };
  }
  if (keys.includes("structureOnRoute")) {
    if (when.structureOnRoute !== true) fail(`${label} when.structureOnRoute must be true (received ${JSON.stringify(when.structureOnRoute)}).`);
    return { structureOnRoute: true };
  }
  return fail(`${label} when must name vital/below, hostileWithin, defeated, tickAtLeast, hitBy, hitByCast or structureOnRoute.`);
}

/**
 * Check a strategy's shape and return its canonical form. Only the shape: whether a
 * target exists or a place is reachable is decided turn by turn ("stalled"). The tactic
 * actions are the Actor's command vocabulary, checked by `normalizeCommand`.
 */
export function normalizeStrategy(strategy, normalizeCommand) {
  if (!isPlainObject(strategy)) fail("must be an object { goals, tactics? }.");
  const unknown = Object.keys(strategy).filter((key) => !["goals", "tactics"].includes(key));
  if (unknown.length) fail(`unknown field${unknown.length === 1 ? "" : "s"} ${unknown.join(", ")} (expected goals, tactics).`);
  const goals = strategy.goals ?? [];
  const tactics = strategy.tactics ?? [];
  if (!Array.isArray(goals)) fail("goals must be an array.");
  if (!Array.isArray(tactics)) fail("tactics must be an array.");
  if (goals.length === 0 && tactics.length === 0) fail("needs at least one goal or tactic.");
  const normalized = { goals: goals.map(normalizeGoal) };
  if (tactics.length > 0) {
    normalized.tactics = tactics.map((tactic, index) => {
      const label = `tactics[${index}]`;
      if (!isPlainObject(tactic)) fail(`${label} must be an object { when, do }.`);
      const action = tactic.do;
      if (isPlainObject(action) && action.kind === RETREAT) {
        return { when: normalizeCondition(tactic.when, label), do: { kind: RETREAT } };
      }
      // A target selector (nearest hostile, last attacker, route structure) is resolved each turn; the rest is a plain command.
      const command = normalizeCommand(action);
      if (command.kind === "cast_affinity" && TARGET_SELECTORS.includes(action.params?.targetId)) command.params.targetId = action.params.targetId;
      return { when: normalizeCondition(tactic.when, label), do: command };
    });
  }
  return normalized;
}

/** How deep this actor's thinking reaches into a strategy, from its motivations. */
export function strategyDepth(motivationKinds = []) {
  const kinds = new Set(motivationKinds);
  if (kinds.has("strategy_focused") || kinds.has("user_controlled") || kinds.has("ai_controlled")) return STRATEGY_DEPTH.FULL;
  if (kinds.has("goal_oriented")) return STRATEGY_DEPTH.GOALS;
  return STRATEGY_DEPTH.NONE;
}

/** The parts of `strategy` an actor at `depth` ignores: [] | ["tactics"] | ["goals", "tactics"]. */
export function ignoredStrategyParts(strategy, depth) {
  const parts = [];
  if (depth === STRATEGY_DEPTH.NONE && strategy.goals.length > 0) parts.push("goals");
  if (depth !== STRATEGY_DEPTH.FULL && Array.isArray(strategy.tactics) && strategy.tactics.length > 0) parts.push("tactics");
  return parts;
}

// ── turn-by-turn following ────────────────────────────────────────────────────

function samePosition(left, right) {
  return Boolean(left && right) && left.x === right.x && left.y === right.y;
}

/**
 * Walking distance to `to` (eight-way, no corner cutting), counted back from `to`, for `from` and
 * every cell nearer than it. A step toward `to` only ever takes a nearer cell, so the search stops at
 * `from`; a cell no nearer may or may not have a distance. `undefined` for `from` means no route. `to`
 * and `from` count even when they read as blocked (an actor stands there); other actors' cells are
 * walked round. Works on cell indexes, not a key per cell, which large maps pay for (#361).
 */
export function distancesTo(to, from, tileKinds, baseTiles, stepAllowed = isDiagonalStepAllowed) {
  const height = tileKinds?.length ?? baseTiles?.length ?? 0;
  const width = tileKinds?.[0]?.length ?? String(baseTiles?.[0] ?? "").length;
  // One cell of border: a strategy may name a place just off the map, which its edge cells can near.
  const stride = width + 2;
  const inReach = (x, y) => x >= -1 && y >= -1 && x <= width && y <= height;
  const indexOf = (x, y) => (y + 1) * stride + x + 1;
  if (!inReach(to.x, to.y)) return () => undefined;
  const UNSEEN = -1;
  const distances = new Int32Array(stride * (height + 2)).fill(UNSEEN);
  const queue = new Int32Array(distances.length);
  const start = inReach(from.x, from.y) ? indexOf(from.x, from.y) : UNSEEN;
  queue[0] = indexOf(to.x, to.y);
  distances[queue[0]] = 0;
  let tail = 1;
  for (let head = 0; head < tail && (start === UNSEEN || distances[start] === UNSEEN); head += 1) {
    const at = queue[head];
    const current = { x: (at % stride) - 1, y: Math.floor(at / stride) - 1 };
    for (const delta of DEFAULT_DELTAS) {
      const cell = { x: current.x + delta.dx, y: current.y + delta.dy };
      if (!inReach(cell.x, cell.y)) continue;
      const index = indexOf(cell.x, cell.y);
      // The mover's own cell reads as blocked (it stands there); it still counts.
      if (distances[index] !== UNSEEN || (index !== start && !isPassable(cell, tileKinds, baseTiles))
        || !stepAllowed(cell, current, tileKinds, baseTiles)) continue;
      distances[index] = distances[at] + 1;
      queue[tail] = index;
      tail += 1;
    }
  }
  return ({ x, y }) => {
    const distance = inReach(x, y) ? distances[indexOf(x, y)] : UNSEEN;
    return distance === UNSEEN ? undefined : distance;
  };
}

/**
 * The walk from `from` to `to`: `distanceOf` (`distancesTo`) and the rule its diagonal steps keep, or
 * null with no route. Like `findPath` it squeezes between two others only when no other way is open
 * (#1151): always allowed, a follower cut in front of the ally it follows.
 */
function walkTo(to, from, tileKinds, baseTiles) {
  for (const stepAllowed of tileKinds && baseTiles ? [isDiagonalStepAllowed, isSqueezeAllowed] : [isDiagonalStepAllowed]) {
    const distanceOf = distancesTo(to, from, tileKinds, baseTiles, stepAllowed);
    if (distanceOf(from) !== undefined) return { distanceOf, stepAllowed };
  }
  return null;
}

const squared = (left, right) => (left.x - right.x) ** 2 + (left.y - right.y) ** 2;

/**
 * One step from `from` toward `to`: the free neighbour nearest `to` by walking distance,
 * straightest first. A neighbour another actor stands on (or has claimed this tick) is
 * passed over, so a step goes round a crowd when it can. Never steps onto `to` itself
 * when `stopAdjacent` (`to` is an actor's cell). `route: false` when `to` cannot be
 * reached at all.
 */
function stepToward(from, to, context, { stopAdjacent = false } = {}) {
  const { tileKinds, baseTiles, view, actorId, reservedTargets } = context;
  const walk = walkTo(to, from, tileKinds, baseTiles);
  if (!walk) return { route: false };
  const { distanceOf, stepAllowed } = walk;
  const here = distanceOf(from);
  if (here === 0 || (stopAdjacent && here <= 1)) return { route: true, move: null };
  const taken = (cell) => isOccupied(cell, view, actorId)
    || (Array.isArray(reservedTargets) && reservedTargets.some((entry) => samePosition(entry, cell)));
  let best = null;
  for (const delta of DEFAULT_DELTAS) {
    const cell = { x: from.x + delta.dx, y: from.y + delta.dy };
    const distance = distanceOf(cell);
    if (distance === undefined || distance >= here || (stopAdjacent && distance === 0)) continue;
    if (!stepAllowed(from, cell, tileKinds, baseTiles) || taken(cell)) continue;
    if (!best || distance < best.distance || (distance === best.distance && squared(cell, to) < squared(best.cell, to))) {
      best = { cell, distance };
    }
  }
  return { route: true, move: best ? { kind: "move", params: { target: best.cell } } : null };
}

/**
 * Whether an actor could ever stand on `place` (#1154): not a wall, nor a cell something that cannot move
 * blocks, as far as it sees or remembers (`knownBlockers`, #1104). A route search takes its goal as open,
 * so a goal asks this first. Whoever can move is left to move on, and a raised barrier to erode (#413).
 */
function canBeEntered({ x, y }, { view, tileKinds, baseTiles, knownBlockers }) {
  if (baseTiles ? ["#", "B", "S", ""].includes(String(baseTiles[y] ?? "").charAt(x)) : !tileKinds?.[y]?.length) return false;
  const known = knownBlockers?.[`${x},${y}`];
  if (known?.id !== undefined && known.until === undefined) return false;
  return !(view?.actors ?? []).some((other) => other?.position && samePosition(other.position, { x, y }) && other.lifecycle === "alive"
    && other.capabilities?.blocksMovement && other.capabilities.canMove === false && other.raisedBy === undefined);
}

/** The neighbour that puts the most distance between the actor and `threat`, if any is better than staying. */
function stepAway(from, threat, context) {
  const { tileKinds, baseTiles, view, actorId } = context;
  let best = null;
  let bestDistance = chebyshevDistance(from, threat);
  for (const delta of DEFAULT_DELTAS) {
    const cell = { x: from.x + delta.dx, y: from.y + delta.dy };
    if (!isPassable(cell, tileKinds, baseTiles) || !isDiagonalStepAllowed(from, cell, tileKinds, baseTiles)
      || isOccupied(cell, view, actorId)) continue;
    const distance = chebyshevDistance(cell, threat);
    if (distance > bestDistance) {
      best = cell;
      bestDistance = distance;
    }
  }
  return best ? { kind: "move", params: { target: best } } : null;
}

const WAIT = Object.freeze({ kind: "wait" });
/** #1121: how many turns in a row an adopted exit walk may fight or loot before it takes a step. */
const ACT_ON_WAY_TURNS = 8;
/** #1161: how many turns in all a `take` may spend opening the cage of its chest. */
const OPENING_TURNS = 60;
const gone = (actor) => actor?.lifecycle === "defeated" || actor?.lifecycle === "exited";

function visibleActor(view, id) {
  return (Array.isArray(view?.actors) ? view.actors : []).find((actor) => actor?.id === id) || null;
}

/**
 * One goal's verdict for this turn:
 *   { done: true }                                     move on to the next goal
 *   { status, proposals | null, reason?, keepNear?, heldSince?, lastSeen?, unseenSince? }
 * `proposals: null` hands the turn to the actor's motivations; `keepNear` lets them
 * play but keeps their moves within `distance` of `center`.
 */
function evaluateGoal(goal, entry, context) {
  const { self, view, configuredIds, tick } = context;
  const target = goal.target ? visibleActor(view, goal.target) : null;
  const unknownTarget = goal.target && !configuredIds.has(goal.target);
  const searching = { status: STRATEGY_STATUS.SEARCHING, proposals: null, reason: "target_out_of_sight" };
  const stalled = (reason) => ({ status: STRATEGY_STATUS.STALLED, proposals: null, reason });
  const active = (proposals, extra = {}) => ({ status: STRATEGY_STATUS.ACTIVE, proposals, ...extra });
  // #1093: with nothing left to hurt its target with, a goal says so instead of waiting beside it.
  const attack = (enemy) => {
    const proposals = context.fight(enemy);
    return proposals ? active(proposals) : stalled("no_effect");
  };
  // #1093: only an actor that can leave by the exit can meet a goal that ends there.
  if (goal.place === "exit" && !context.canExit) return stalled("cannot_exit");
  // An exit walk with no step to take (`exitStep` gives null) is stalled (#1092). An adopted one acts on
  // what is in reach first (#1121), for so many turns in a row at most, so it always walks on.
  const actsOnWay = (extra) => {
    const turnsActing = entry.actingOnWay ?? 0;
    const acts = turnsActing < ACT_ON_WAY_TURNS ? context.actOnWay?.(context.fight) ?? [] : [];
    return acts.length > 0 ? active(acts, { ...extra, actingOnWay: turnsActing + 1 }) : null;
  };
  const exitWalk = (extra) => {
    const acts = actsOnWay(extra);
    if (acts) return acts;
    const steps = context.exitStep();
    return steps ? active(steps, extra) : stalled("no_step");
  };
  // #1161: barriers shut every way to the chest it is after, so it opens one of them.
  // The level's search has its own budget; any other goal spends so many turns on it, then stalls for good.
  const openingTurns = entry.openingTurns ?? 0;
  const spent = openingTurns > 0 ? { openingTurns } : {};
  const opening = (place) => {
    const proposals = context.opensCage || openingTurns < OPENING_TURNS ? context.openWay?.(place) : null;
    return proposals ? active(proposals, { openingTurns: openingTurns + 1, openingAt: { ...place } }) : null;
  };
  // The step to a cell it is to stand on; no route to one it could never enter (#1154).
  const stepOnto = (place) => (canBeEntered(place, context) ? stepToward(self.position, place, context) : { route: false });
  if (unknownTarget) return stalled("unknown_target");

  switch (goal.kind) {
    case "reach": {
      // Standing on the exit, the last wait leaves the level: the goal is met.
      if (goal.place === "exit") return context.onExit() ? { status: STRATEGY_STATUS.DONE, proposals: [WAIT] } : exitWalk();
      if (samePosition(self.position, goal.place)) return { done: true };
      const acts = actsOnWay();
      if (acts) return acts;
      const step = stepOnto(goal.place);
      if (!step.route) return (context.opensCage && opening(goal.place)) || stalled("no_route");
      return active(step.move ? [step.move] : [WAIT]);
    }
    case "defeat": {
      if (target && target.lifecycle === "defeated") return { done: true };
      if (!target) return searching;
      if (target.lifecycle === "exited") return stalled("target_gone");
      return attack(target);
    }
    case "take": {
      // The way to a cage may take its chest out of sight: it goes on to where it saw it.
      if (!target) return (entry.openingAt && opening(entry.openingAt)) || { ...searching, ...spent };
      if (target.lifecycle === "exited") return stalled("target_gone");
      // A source core keeps closed (a living actor that can move) is defeated first (#435).
      if (!actorHoldingsOpen(target)) return attack(target);
      // Same-side corpses stay open for enemies but this receiver may not strip them (AK-7).
      if (!actorHoldingsClaimableBy(self, target)) return stalled("ally_source");
      const loot = (Array.isArray(target.holdings) ? target.holdings : [])
        .filter((holding) => holding.claimedBy === null)
        .sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
      if (loot.length === 0) return { done: true };
      if (chebyshevDistance(self.position, target.position) <= 1) {
        return active([{ kind: "take", params: { targetId: target.id, holdingId: loot[0].id } }]);
      }
      const step = stepToward(self.position, target.position, context, { stopAdjacent: true });
      if (!step.route) return opening(target.position) ?? { ...stalled("no_route"), ...spent };
      return active(step.move ? [step.move] : [WAIT], spent);
    }
    case "guard": {
      if (!target) return searching;
      if (gone(target)) return stalled("target_gone");
      const threat = context.hostiles
        .filter((hostile) => chebyshevDistance(hostile.position, target.position) <= goal.radius)
        .sort((left, right) => chebyshevDistance(self.position, left.position) - chebyshevDistance(self.position, right.position)
          || (left.id < right.id ? -1 : 1))[0];
      const defence = threat ? attack(threat) : null;
      if (defence?.proposals) return defence;
      if (chebyshevDistance(self.position, target.position) > goal.radius) {
        const step = stepToward(self.position, target.position, context, { stopAdjacent: true });
        if (!step.route) return stalled("no_route");
        return active(step.move ? [step.move] : [WAIT]);
      }
      return active([WAIT]);
    }
    case "follow": {
      // Out of sight, a follower walks to where it last saw its target and looks again.
      if (!target) {
        const lastSeen = entry.lastSeen;
        if (!lastSeen || samePosition(self.position, lastSeen)) return searching;
        const step = stepToward(self.position, lastSeen, context);
        return { ...searching, ...(step.move ? { proposals: [step.move] } : {}), lastSeen };
      }
      if (gone(target)) return stalled("target_gone");
      const lastSeen = { ...target.position };
      if (chebyshevDistance(self.position, target.position) > goal.distance) {
        const step = stepToward(self.position, target.position, context, { stopAdjacent: true });
        if (!step.route) return stalled("no_route");
        return active(step.move ? [step.move] : [WAIT], { lastSeen });
      }
      return active(null, { keepNear: { center: { ...target.position }, distance: goal.distance }, lastSeen });
    }
    case "lead": {
      const place = goal.place === "exit" ? null : goal.place;
      if (place && samePosition(self.position, place)) return { done: true };
      if (!place && context.onExit()) return { status: STRATEGY_STATUS.DONE, proposals: [WAIT] };
      if (place && !canBeEntered(place, context)) return stalled("no_route");
      const lastSeen = target && !gone(target) ? { ...target.position } : entry.lastSeen;
      const unseenSince = target ? undefined : (Number.isInteger(entry.unseenSince) ? entry.unseenSince : tick);
      const seen = { ...(lastSeen ? { lastSeen } : {}), ...(unseenSince !== undefined ? { unseenSince } : {}) };
      // The ally sets the pace: the leader waits for one that falls behind. One out of sight
      // gets a turn to catch up, then the leader goes back toward where it last saw it.
      if (!target && lastSeen && tick > unseenSince && chebyshevDistance(self.position, lastSeen) > 1) {
        const back = stepToward(self.position, lastSeen, context, { stopAdjacent: true });
        if (back.move) return active([back.move], { reason: "returning_for_ally", ...seen });
      }
      if (!gone(target) && (!target || chebyshevDistance(self.position, target.position) > goal.distance)) {
        return active([WAIT], { reason: "waiting_for_ally", ...seen });
      }
      if (!place) return exitWalk(seen);
      const step = stepOnto(place);
      if (!step.route) return stalled("no_route");
      return active(step.move ? [step.move] : [WAIT], seen);
    }
    case "hold": {
      if (!samePosition(self.position, goal.place)) {
        const step = stepOnto(goal.place);
        if (!step.route) return stalled("no_route");
        return active(step.move ? [step.move] : [WAIT]);
      }
      const heldSince = Number.isInteger(entry.heldSince) ? entry.heldSince : tick;
      if (tick - heldSince >= goal.ticks) return { done: true };
      return active([WAIT], { heldSince });
    }
    default: {
      const threat = context.nearestHostile;
      if (!threat || chebyshevDistance(self.position, threat.position) > goal.distance) return active(null);
      const away = stepAway(self.position, threat.position, context);
      return active(away ? [away] : null);
    }
  }
}

function vitalBelow(record, vital, percent) {
  const entry = record?.vitals?.[vital];
  if (!entry || !Number.isFinite(entry.current) || !Number.isFinite(entry.max) || entry.max <= 0) return false;
  return (entry.current / entry.max) * 100 < percent;
}

/**
 * The structure on the actor's route to `goal`, if it can see one (#718): an immobile actor
 * whose defeat vital is durability (core's structure: a barrier, a hazard or a resource, #535)
 * on the walk to the goal's place or visible target. The walk is the one the actor would take;
 * when structures close every way, it is the walk as if they were floor, so the one in the way
 * is named. The goal's own target never counts. Null when the goal has nowhere to go or the way is clear.
 */
function structureOnRoute(goal, context) {
  const { self, view, tileKinds, baseTiles } = context;
  if (!goal || !self?.position) return null;
  const target = goal.target ? visibleActor(view, goal.target) : null;
  const place = goal.place === "exit" ? context.exitPlace() : goal.place ?? target?.position ?? null;
  if (!place) return null;
  const structures = (Array.isArray(view?.actors) ? view.actors : []).filter((other) => other?.id !== self.id
    && other?.id !== goal.target && other?.position && other.lifecycle === "alive"
    && other.defeatVital === "durability" && other.capabilities?.canMove === false);
  if (structures.length === 0) return null;
  const walk = (kinds) => {
    const found = walkTo(place, self.position, kinds, baseTiles);
    if (!found) return { route: false };
    const { distanceOf, stepAllowed } = found;
    let here = self.position;
    let distance = distanceOf(here);
    while (distance > 0) {
      let best = null;
      for (const delta of DEFAULT_DELTAS) {
        const cell = { x: here.x + delta.dx, y: here.y + delta.dy };
        const next = distanceOf(cell);
        if (next === undefined || next >= distance || !stepAllowed(here, cell, kinds, baseTiles)) continue;
        if (!best || next < best.next || (next === best.next && squared(cell, place) < squared(best.cell, place))) best = { cell, next };
      }
      if (!best) return { route: true, structure: null };
      const structure = structures.find((other) => samePosition(other.position, best.cell));
      if (structure) return { route: true, structure };
      here = best.cell;
      distance = best.next;
    }
    return { route: true, structure: null };
  };
  const open = walk(tileKinds);
  if (open.route || !Array.isArray(tileKinds)) return open.structure ?? null;
  // Every way is closed: walk as if each structure were floor, and name the first one crossed.
  const opened = tileKinds.map((row) => (Array.isArray(row) ? [...row] : row));
  structures.forEach(({ position }) => { if (Array.isArray(opened[position.y])) opened[position.y][position.x] = 0; });
  return walk(opened).structure ?? null;
}

/** The hit `when` matches among those the actor felt last turn: hitBy (kind, optionally how) or hitByCast. */
function receivedHitMatching(when, context) {
  const hits = Array.isArray(context.received) ? context.received : [];
  if (when.hitByCast) return hits.find((hit) => hit.event === "cast") ?? null;
  return hits.find((hit) => hit.kind === when.hitBy && (when.by === undefined || hit.event === when.by)) ?? null;
}

/**
 * The context each condition reads, and nothing else (#718's guard): every entry is something
 * the actor observes (own record, scoped view, own hits, the tick, the goal it was given).
 */
export const STRATEGY_CONDITION_INPUTS = Object.freeze({
  vital: Object.freeze(["record", "self", "nearestHostile"]),
  hostileWithin: Object.freeze(["self", "nearestHostile"]),
  defeated: Object.freeze(["view"]),
  tickAtLeast: Object.freeze(["tick"]),
  hitBy: Object.freeze(["received"]),
  hitByCast: Object.freeze(["received"]),
  structureOnRoute: Object.freeze(["self", "view", "tileKinds", "baseTiles", "exitPlace"]),
});

/** Whether `when` holds this turn; `goal` is the goal the actor is on (structureOnRoute reads it). */
export function strategyConditionHolds(when, context, goal = null) {
  const hostileWithin = (tiles) => Boolean(context.nearestHostile)
    && chebyshevDistance(context.self.position, context.nearestHostile.position) <= tiles;
  if (when.vital) {
    return vitalBelow(context.record, when.vital, when.below) && (when.hostileWithin === undefined || hostileWithin(when.hostileWithin));
  }
  if (when.hostileWithin !== undefined) return hostileWithin(when.hostileWithin);
  if (when.defeated) return visibleActor(context.view, when.defeated)?.lifecycle === "defeated";
  if (when.hitBy || when.hitByCast) return receivedHitMatching(when, context) !== null;
  if (when.structureOnRoute) return structureOnRoute(goal, context) !== null;
  return context.tick >= when.tickAtLeast;
}

/** The actor a target selector names this turn, or null when it names nobody the actor can see. */
function selectedTarget(selector, context, goal) {
  if (selector === NEAREST_HOSTILE) return context.nearestHostile ?? null;
  if (selector === ROUTE_STRUCTURE) return structureOnRoute(goal, context);
  if (selector === NEAREST_ALLY) {
    const hostile = new Set((Array.isArray(context.hostiles) ? context.hostiles : []).map((other) => other.id));
    const self = context.self;
    return (Array.isArray(context.view?.actors) ? context.view.actors : [])
      .filter((other) => other?.id !== self.id && other?.position && other.lifecycle === "alive" && !hostile.has(other.id)
        && other.defeatVital !== "durability")
      .sort((left, right) => chebyshevDistance(self.position, left.position) - chebyshevDistance(self.position, right.position)
        || (left.id < right.id ? -1 : 1))[0] ?? null;
  }
  const hits = Array.isArray(context.received) ? context.received : [];
  const struck = hits.find((hit) => hit.event === "cast" && hit.sourceId) ?? hits.find((hit) => hit.sourceId);
  return struck ? visibleActor(context.view, struck.sourceId) : null;
}

const affinityKeyOf = (entry) => `${String(entry?.kind).trim().toLowerCase()}:${String(entry?.expression).trim().toLowerCase()}`;

/**
 * #719: a tactic whose action this actor's own kit cannot do is passed over, so the next tactic
 * gets the turn; a recipe written for every kind names kits the actor may not carry. An equip
 * needs the affinity held and not yet equipped, an unequip needs it equipped.
 */
function kitAllows(action, record) {
  if (action.kind !== "equip_affinity" && action.kind !== "unequip_affinity") return true;
  if (!record) return false;
  const equipped = equippedActorAffinityKeys(record).includes(action.params.affinityKey);
  if (action.kind === "unequip_affinity") return equipped;
  const held = (Array.isArray(record.affinities) ? record.affinities : []).some((entry) => affinityKeyOf(entry) === action.params.affinityKey);
  return held && !equipped;
}

function tacticProposal(action, context, goal) {
  if (action.kind === RETREAT) {
    return context.nearestHostile ? stepAway(context.self.position, context.nearestHostile.position, context) : null;
  }
  const selects = TARGET_SELECTORS.includes(action.params?.targetId);
  if (action.kind === "cast_affinity" && (selects || (action.params.targetId && action.params.affinityKey))) {
    const target = selects ? selectedTarget(action.params.targetId, context, goal) : visibleActor(context.view, action.params.targetId);
    if (!target) return null;
    const distance = chebyshevDistance(context.self.position, target.position);
    // #719: a selector cast is proposed only when a slot reaches; unnamed, the Actor picks the
    // equipped push or pull that reaches and that it can afford (never a restoring one at it).
    if (!action.params.affinityKey) return context.castAt(target, distance);
    const slot = context.record ? equippedActorAffinities(context.record).find((entry) => affinityKeyOf(entry) === action.params.affinityKey) : null;
    if (!slot || distance > (Number.isInteger(slot.stacks) && slot.stacks > 0 ? slot.stacks : 1)) return null;
    // #1095: nor one its mana cannot pay for, which core would refuse turn after turn (#367).
    if (!context.canAffordCast(slot)) return null;
    return { kind: "cast_affinity", params: { ...action.params, targetId: target.id } };
  }
  if (!kitAllows(action, context.record)) return null;
  return context.commandProposal(action);
}

/**
 * Follow `strategy` for one turn.
 *
 * @param {object} args.strategy   canonical strategy (normalizeStrategy)
 * @param {string} args.depth      STRATEGY_DEPTH
 * @param {object} args.entry      this actor's progress entry from the Actor context
 * @param {object} args.context    self, record, view, hostiles, nearestHostile, configuredIds,
 *                                 tick, tileKinds, baseTiles, reservedTargets, actorId, received,
 *                                 castAt(target, distance) for a tactic, fight(target) for a goal
 *                                 (null: nothing left to hurt it with), canAffordCast(slot),
 *                                 canExit, actOnWay(fight) for an adopted walk, exitStep() (null: no step to take), exitPlace(), onExit(), commandProposal(command)
 * @returns {{ proposals: object[] | null, keepNear?: object, entry: object }}
 */
// What a goal remembers between turns, kept in its progress entry until the goal changes:
// when a hold began, where a target was last seen, since when an ally has been out of sight,
// and for how many turns in a row an adopted exit walk has acted instead of stepping (#1121).
const GOAL_MEMORY = Object.freeze(["openingTurns", "openingAt", "heldSince", "lastSeen", "unseenSince", "actingOnWay"]);
const goalMemory = (from) => Object.fromEntries(GOAL_MEMORY.filter((key) => from[key] !== undefined).map((key) => [key, from[key]]));

/**
 * #758: what an actor learns over a whole order, kept in its progress entry across goals.
 *   futileCasts  { targetId: ["kind:expression", ...] }: slots it saw leave that target's health
 *                and durability untouched (core's `readActorDealtCasts`); an unnamed cast at that
 *                target passes them over, and a later harmful cast of the slot clears it.
 *   waited       { vital, value, tick }: the last recovery wait, so the next turn can tell whether it worked.
 *   waitStalled  { vital: value }: a recovery wait that did not raise that vital (fields eat the regen,
 *                say); the wait is passed over while the vital stays at or below that value.
 */
/**
 * #564: the one decision point for answering what a warden has read of a target. Given a remembered
 * reading ({ kinds, tick }) it names the kinds to favour when casting at that target: today the
 * opposite of each kind read. Strategy and tactics (#395) replace this function, nothing else.
 */
export function counterKinds(reading) {
  const kinds = Array.isArray(reading?.kinds) ? reading.kinds : [];
  return [...new Set(kinds.map((kind) => readOppositeAffinityKind(kind)).filter(Boolean))];
}

/** #564: fold this turn's readings into the remembered snapshots; each keeps the tick it was taken. */
function learnReadings(entry, context) {
  const readings = Object.fromEntries(Object.entries(entry.readings ?? {}).map(([id, reading]) => [id, { ...reading }]));
  for (const [id, read] of Object.entries(context.readings ?? {})) {
    const kinds = [...new Set((Array.isArray(read) ? read : []).map((item) => String(item.kind)))].sort();
    if (kinds.length > 0) readings[id] = { kinds, tick: Number.isFinite(context.tick) ? context.tick : 0 };
  }
  return readings;
}

function learnFromTurn(entry, context) {
  const futileCasts = Object.fromEntries(Object.entries(entry.futileCasts ?? {}).map(([id, keys]) => [id, [...keys]]));
  for (const cast of Array.isArray(context.dealt) ? context.dealt : []) {
    const key = affinityKeyOf(cast);
    const keys = futileCasts[cast.targetId] ?? [];
    const next = cast.harmed ? keys.filter((known) => known !== key) : keys.includes(key) ? keys : [...keys, key];
    if (next.length > 0) futileCasts[cast.targetId] = next;
    else delete futileCasts[cast.targetId];
  }
  const waitStalled = { ...(entry.waitStalled ?? {}) };
  for (const vital of Object.keys(waitStalled)) {
    if (!(context.record?.vitals?.[vital]?.current <= waitStalled[vital])) delete waitStalled[vital];
  }
  const waited = entry.waited;
  if (waited && waited.tick === context.tick - 1 && context.record?.vitals?.[waited.vital]?.current <= waited.value) {
    waitStalled[waited.vital] = waited.value;
  }
  const readings = learnReadings(entry, context);
  return {
    ...(Object.keys(readings).length > 0 ? { readings } : {}),
    ...(Object.keys(futileCasts).length > 0 ? { futileCasts } : {}),
    ...(Object.keys(waitStalled).length > 0 ? { waitStalled } : {}),
  };
}

/** A tactic that waits to recover a vital it is low on; #758 passes one over once it stops working. */
const isRecoveryWait = (tactic) => Boolean(tactic.when.vital) && tactic.do.kind === "wait";

/**
 * #675: the weight of the tactic in place `rank` (0 first) among those that fire, for an actor of
 * this temperament: (t / (t + 1)) ** rank. Temperament 0 always takes the first; each step up
 * flattens the odds toward an even draw. Pure: the same inputs give the same weights.
 */
export function tacticWeights(count, temperament) {
  const ratio = temperament > 0 ? temperament / (temperament + 1) : 0;
  return Array.from({ length: count }, (_, rank) => (rank === 0 ? 1 : ratio ** rank));
}

/** #675: which of `count` firing tactics to take, drawn by weight from `random()` in [0, 1). */
export function pickTacticRank(count, temperament, random) {
  if (count <= 1 || !(temperament > 0) || typeof random !== "function") return 0;
  const weights = tacticWeights(count, temperament);
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  let roll = random() * total;
  for (let rank = 0; rank < count; rank += 1) {
    roll -= weights[rank];
    if (roll < 0) return rank;
  }
  return count - 1;
}

export function followStrategy({ strategy, depth, entry = {}, context: observed }) {
  const ignored = ignoredStrategyParts(strategy, depth);
  const learned = depth === STRATEGY_DEPTH.NONE ? {} : learnFromTurn(entry, observed);
  // An unnamed cast skips what this actor saw do nothing to that target.
  // #564: and favours the counter of what it has read of that target (remembered, with its age).
  const known = (target) => ({ futile: learned.futileCasts?.[target.id] ?? [], prefer: counterKinds(learned.readings?.[target.id]) });
  const context = {
    ...observed,
    castAt: (target, distance) => observed.castAt(target, distance, known(target).futile, known(target).prefer),
    fight: (target) => observed.fight(target, known(target)),
  };
  const report = (fields) => ({
    ...(entry.order ? { order: entry.order } : {}),
    ...fields,
    ...learned,
    ...(ignored.length > 0 ? { ignored } : {}),
  });
  if (depth === STRATEGY_DEPTH.NONE) {
    return { proposals: null, entry: report({ goal: 0, status: STRATEGY_STATUS.IGNORED }) };
  }

  if (depth === STRATEGY_DEPTH.FULL && Array.isArray(strategy.tactics)) {
    const goal = Number.isInteger(entry.goal) ? entry.goal : 0;
    const current = strategy.goals[goal] ?? null;
    // #675: a calm actor (temperament 0) takes the first tactic that fires. A bolder one draws
    // among every tactic that fires, earlier ones likelier, from its seeded coin.
    const temperament = Number.isSafeInteger(context.temperament) && context.temperament > 0 ? context.temperament : 0;
    const feasible = [];
    for (let index = 0; index < strategy.tactics.length; index += 1) {
      const tactic = strategy.tactics[index];
      if (!strategyConditionHolds(tactic.when, context, current)) continue;
      const recovery = isRecoveryWait(tactic);
      if (recovery && learned.waitStalled?.[tactic.when.vital] !== undefined) continue;
      const proposal = tacticProposal(tactic.do, context, current);
      if (!proposal) continue;
      feasible.push({ index, tactic, proposal, recovery });
      if (temperament === 0 || typeof context.random !== "function") break;
    }
    if (feasible.length > 0) {
      const { index, tactic, proposal, recovery } = feasible[pickTacticRank(feasible.length, temperament, context.random)];
      const value = context.record?.vitals?.[tactic.when.vital]?.current;
      return {
        proposals: [proposal],
        entry: report({ goal, status: STRATEGY_STATUS.ACTIVE, tactic: index,
          ...goalMemory(entry),
          ...(recovery && Number.isFinite(value) ? { waited: { vital: tactic.when.vital, value, tick: context.tick } } : {}) }),
      };
    }
  }

  let goal = Number.isInteger(entry.goal) ? entry.goal : 0;
  let memory = goalMemory(entry);
  while (goal < strategy.goals.length) {
    const verdict = evaluateGoal(strategy.goals[goal], memory, context);
    if (verdict.done) {
      goal += 1;
      memory = {};
      continue;
    }
    return {
      proposals: verdict.proposals,
      ...(verdict.keepNear ? { keepNear: verdict.keepNear } : {}),
      entry: report({
        goal,
        status: verdict.status,
        ...(verdict.reason ? { reason: verdict.reason } : {}),
        ...goalMemory(verdict),
      }),
    };
  }
  return { proposals: null, entry: report({ goal, status: STRATEGY_STATUS.DONE }) };
}
