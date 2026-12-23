/**
 * #302 — the inverse affinity question: which emitters, seated where, make every cell of a region favour a
 * kind by at least k, for the fewest tokens?
 *
 * Core resolves fields (`projectActorFieldsFromSnapshot`): on a cell the strongest emit of each kind counts and
 * opposite kinds cancel by intensity. So a cell favours the kind by k once one emitter with intensity k plus the
 * strongest opposite there reaches it, and choosing emitters is a weighted cover. What each candidate reaches is
 * read off core's projection, and what it costs is the caller's quote from the Allocator; neither is restated.
 *
 * The plan is for a level at rest. An opposite emitter that sleeps or is out for now counts as lit; one of the
 * kind counts only if it stays put and its mana regen pays its upkeep. An opposite that walks counts where it
 * stands, and casts, defeats and pickups in play are not foreseen.
 *
 * The search is greedy, then branch and bound, stopped after a fixed number of steps and never by a clock. An
 * answer stopped early still meets the condition; `exact` says whether it is proven cheapest.
 */
import { createActorRegistry } from "../../../../core-ts/src/state/actor-registry.ts";
import { projectActorFieldsFromSnapshot } from "../../../../core-ts/src/rules/actor-fields.ts";
import { affinityTableRow } from "../../../../core-ts/src/state/affinity-table.ts";
import { getOppositeAffinityKind } from "../../../../core-ts/src/state/affinity.ts";
import { AFFINITY_KIND_BY_CODE } from "../../../../core-ts/src/affinity-readers.ts";
import { resolveAffinityUpkeep } from "./affinity-rules.js";
import { composeFieldHazard } from "./minefield.js";

/** Branch-and-bound steps before the best cover found so far stands. */
export const FIELD_CONDITION_MAX_STEPS = 20_000;

const EXPRESSION = "emit";
const key = ({ x, y }) => `${x},${y}`;
const KIND_CODES = Object.fromEntries(Object.entries(AFFINITY_KIND_BY_CODE).map(([code, name]) => [name, Number(code)]));
const oppositeOf = (kind) => AFFINITY_KIND_BY_CODE[getOppositeAffinityKind(KIND_CODES[kind])];

function strongestByCell(contributions, kind) {
  const strongest = new Map();
  for (const cell of contributions) {
    if (cell.kind !== kind || cell.expression !== EXPRESSION) continue;
    strongest.set(key(cell.position), Math.max(strongest.get(key(cell.position)) ?? 0, cell.intensity));
  }
  return strongest;
}

/** The emitters already there as they should be planned for: the kind's own only if it lasts, all others at their worst. */
function asPlannedFor(actor, kind) {
  const { dormant: _dormant, affinityExhausted: _exhausted, exhaustedAffinityKeys: _keys, ...lit } = actor;
  const lasts = (pair) => !actor.capabilities.canMove && (actor.vitals.mana?.regen ?? 0) >= resolveAffinityUpkeep(pair);
  const own = (pair) => pair.kind === kind && pair.expression === EXPRESSION;
  return lit.affinities.some((pair) => own(pair) && !lasts(pair)) ? { ...lit, ownFieldFails: true } : lit;
}

/** The cells an emit of `range` seated at `seat` reaches, by core's projection past walls and sight-blockers. */
function reach({ dimensions, terrain, blockers, seat, kind, range }) {
  const probe = { id: "field_condition_probe", position: seat, alignment: "dungeon", lifecycle: "alive", defeatVital: "durability",
    vitals: { durability: { current: 1, max: 1, regen: 0 } },
    capabilities: { canMove: false, canCast: true, canEquip: false, canTake: false, canExit: false, blocksMovement: false, blocksSight: false },
    motivations: [], affinities: [{ kind, expression: EXPRESSION, stacks: range, intensity: 1 }], activeAffinityKey: `${kind}:${EXPRESSION}`, holdings: [] };
  return projectActorFieldsFromSnapshot({ dimensions, terrain, actors: [...blockers, probe] }).contributions
    .map(({ position }) => key(position));
}

/**
 * The problem as data: the region's cells that still need an emitter, and every candidate worth considering, each
 * `{ x, y, kind, range, intensity, tokens, covers }` with `covers` the positions in `needed` it satisfies.
 */
export function fieldConditionOptions({ layout, actors = [], condition: { kind, by, cells } = {}, quote }) {
  if (!affinityTableRow(kind)) throw new Error(`field condition: unknown affinity kind ${JSON.stringify(kind)}.`);
  if (!Number.isSafeInteger(by) || by < 1) throw new Error("field condition: by must be a whole number of at least 1.");
  const data = layout?.data ?? layout;
  const dimensions = { width: data.width, height: data.height };
  const { terrain } = data;
  const snapshot = createActorRegistry({ dimensions, terrain, actors }).snapshot();
  const alive = snapshot.actors.filter((actor) => actor.lifecycle === "alive");
  const planned = snapshot.actors.map((actor) => asPlannedFor(actor, kind));
  const failing = new Set(planned.filter(({ ownFieldFails }) => ownFieldFails).map(({ id }) => id));
  const { contributions } = projectActorFieldsFromSnapshot({ ...snapshot, actors: planned });
  const own = strongestByCell(contributions.filter(({ sourceId }) => !failing.has(sourceId)), kind);
  const against = strongestByCell(contributions, oppositeOf(kind));
  const intensityFor = (cell) => by + (against.get(key(cell)) ?? 0);
  const needed = cells.filter((cell) => (own.get(key(cell)) ?? 0) < intensityFor(cell));
  const intensities = [...new Set(needed.map(intensityFor))].sort((left, right) => left - right);
  const taken = new Set([...alive.map(({ position }) => position), data.spawnApproach, data.exitApproach].filter(Boolean).map(key));
  const seats = terrain.flatMap((tile, index) => {
    const seat = { x: index % dimensions.width, y: Math.floor(index / dimensions.width) };
    return tile === "floor" && !taken.has(key(seat)) ? [seat] : [];
  });
  const blockers = alive.filter((actor) => actor.capabilities.blocksSight).map((actor) => ({ ...actor, affinities: [], activeAffinityKey: null }));
  const prices = new Map();
  const tokensFor = (range, intensity) => {
    const id = `${range}:${intensity}`;
    if (!prices.has(id)) {
      const tokens = quote(composeFieldHazard("field_condition", kind, range, intensity));
      if (!Number.isSafeInteger(tokens) || tokens < 1) throw new Error(`field condition: the quote for an emitter must be a whole number of tokens, got ${tokens}.`);
      prices.set(id, tokens);
    }
    return prices.get(id);
  };
  const options = [];
  for (const seat of seats) {
    let reached = -1;
    // A longer range is a candidate only while it reaches more of the region than the one before.
    for (let range = 1; range <= dimensions.width + dimensions.height; range += 1) {
      const inReach = new Set(reach({ dimensions, terrain, blockers, seat, kind, range }));
      const near = needed.map((cell, index) => ({ cell, index })).filter(({ cell }) => inReach.has(key(cell)));
      if (near.length > reached && near.length > 0) {
        for (const intensity of intensities) {
          const covers = near.filter(({ cell }) => intensityFor(cell) <= intensity).map(({ index }) => index);
          if (covers.length > 0) options.push({ ...seat, kind, range, intensity, tokens: tokensFor(range, intensity), covers });
        }
      }
      reached = near.length;
      if (near.length === needed.length) break;
    }
  }
  return { needed, options: withoutDominated(options) };
}

/** Drop a candidate when another covers everything it does for no more tokens (the earlier one, when they tie). */
function withoutDominated(options) {
  const sets = options.map(({ covers }) => new Set(covers));
  return options.filter((option, index) => !options.some((other, otherIndex) => otherIndex !== index
    && other.tokens <= option.tokens && other.covers.length >= option.covers.length
    && (other.tokens < option.tokens || other.covers.length > option.covers.length || otherIndex < index)
    && option.covers.every((cell) => sets[otherIndex].has(cell))));
}

/** The cheapest-per-new-cell cover: one emitter at a time, then any that turned out unneeded dropped. */
function greedyCover({ needed, options }) {
  const covered = new Array(needed.length).fill(0);
  const used = new Set();
  const chosen = [];
  while (covered.some((count) => count === 0)) {
    let best = null;
    for (const option of options) {
      if (used.has(key(option))) continue;
      const fresh = option.covers.filter((cell) => covered[cell] === 0).length;
      if (fresh > 0 && (!best || option.tokens * best.fresh < best.option.tokens * fresh)) best = { option, fresh };
    }
    if (!best) return null;
    chosen.push(best.option);
    used.add(key(best.option));
    best.option.covers.forEach((cell) => { covered[cell] += 1; });
  }
  for (const option of [...chosen].sort((left, right) => right.tokens - left.tokens)) {
    if (!option.covers.every((cell) => covered[cell] > 1)) continue;
    option.covers.forEach((cell) => { covered[cell] -= 1; });
    chosen.splice(chosen.indexOf(option), 1);
  }
  return chosen;
}

const sumTokens = (options) => options.reduce((sum, { tokens }) => sum + tokens, 0);

/**
 * Improve on the greedy cover. Each step settles the uncovered cell with the fewest candidates; a branch is left
 * once its tokens plus the least any cover of the rest could cost (each cell's cheapest share of a candidate) reach the best known.
 * Candidates sharing a seat are searched together and refused only as a finished cover: `withoutDominated` compares
 * across seats, so a cheaper cover seen with a shared seat leaves the best one standing but not proven cheapest.
 */
function searchCover({ needed, options }, maxSteps) {
  let best = greedyCover({ needed, options });
  let bestTokens = best ? sumTokens(best) : Infinity;
  const byCell = needed.map((_cell, index) => options.filter(({ covers }) => covers.includes(index)));
  const covered = new Array(needed.length).fill(0);
  const chosen = [];
  let steps = 0;
  let stopped = false;
  let sharedSeat = false;
  const walk = (tokens) => {
    if (steps >= maxSteps) { stopped = true; return; }
    steps += 1;
    const open = covered.flatMap((count, index) => (count === 0 ? [index] : []));
    if (open.length === 0) {
      if (tokens >= bestTokens) return;
      if (new Set(chosen.map(key)).size < chosen.length) { sharedSeat = true; return; }
      best = [...chosen];
      bestTokens = tokens;
      return;
    }
    const fresh = new Map();
    let least = 0;
    let pivot = null;
    for (const cell of open) {
      const usable = byCell[cell];
      let share = Infinity;
      for (const option of usable) {
        if (!fresh.has(option)) fresh.set(option, option.covers.filter((index) => covered[index] === 0).length);
        share = Math.min(share, option.tokens / fresh.get(option));
      }
      least += share;
      if (!pivot || usable.length < pivot.length) pivot = usable;
    }
    // Tokens are whole, so a bound short of the best by less than one cannot improve on it.
    if (tokens + Math.ceil(least - 1e-6) >= bestTokens) return;
    for (const option of [...pivot].sort((left, right) => left.tokens / fresh.get(left) - right.tokens / fresh.get(right))) {
      chosen.push(option);
      option.covers.forEach((cell) => { covered[cell] += 1; });
      walk(tokens + option.tokens);
      option.covers.forEach((cell) => { covered[cell] -= 1; });
      chosen.pop();
      if (stopped) return;
    }
  };
  walk(0);
  return { chosen: best, exact: !stopped && !sharedSeat };
}

/**
 * @param {object} args
 * @param {object} args.layout      the level's grid (`{ width, height, terrain }`, or a layout holding it as `data`)
 * @param {object[]} [args.actors]  the actors already placed, whose fields and sight-blocking count
 * @param {{ kind: string, by: number, cells: { x: number, y: number }[] }} args.condition
 * @param {(hazard: object) => number} args.quote  the Allocator's tokens for one composed emitter
 * @param {number} [args.maxSteps]
 * @returns {{ status: "met" | "planned", emitters: object[], tokens: number, exact: boolean }
 *   | { status: "impossible", unreachable: { x: number, y: number }[] } | { status: "stopped" }}
 *   `impossible` with no `unreachable` cell means the cells are each reachable but not together.
 *   `stopped`: the step bound came before any cover, so nothing is known either way.
 */
export function planFieldCondition({ maxSteps = FIELD_CONDITION_MAX_STEPS, ...args }) {
  const problem = fieldConditionOptions(args);
  if (problem.needed.length === 0) return { status: "met", emitters: [], tokens: 0, exact: true };
  const reachable = new Set(problem.options.flatMap(({ covers }) => covers));
  const unreachable = problem.needed.filter((_cell, index) => !reachable.has(index)).map(({ x, y }) => ({ x, y }));
  if (unreachable.length > 0) return { status: "impossible", unreachable };
  const { chosen, exact } = searchCover(problem, maxSteps);
  if (!chosen) return exact ? { status: "impossible", unreachable: [] } : { status: "stopped" };
  const emitters = chosen.map(({ covers: _covers, ...emitter }) => emitter)
    .sort((left, right) => left.y - right.y || left.x - right.x);
  return { status: "planned", emitters, tokens: sumTokens(emitters), exact };
}
