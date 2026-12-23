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
import { mapHazards } from "./input-preparation.js";
import { buildResourceEnclosureBarrierActorsForResources, planResourceEnclosureCells } from "./interior-barriers.js";
import { composeFieldHazard } from "./minefield.js";
import { resolveRoomRef, ROOM_ROLES } from "./tactic-params.js";
import { terrainPositions } from "./terrain-layout.js";

/** Branch-and-bound steps before the best cover found so far stands. */
export const FIELD_CONDITION_MAX_STEPS = 20_000;
/** The same while a level is built: on open rooms of 8x6 to 16x12 the extra steps saved 0 to 3% of the tokens for two to three times the time. */
const SEATING_MAX_STEPS = 5_000;
/** The most `by` may ask for: far past any affordable emitter, and still a price that is a whole number. */
const MAX_BY = 1_000;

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

/** The region's cells that do not favour the kind by enough yet, and the intensity an emitter needs on each. */
function shortCells({ dimensions, terrain, actors, kind, by, cells }) {
  const snapshot = createActorRegistry({ dimensions, terrain, actors }).snapshot();
  const planned = snapshot.actors.map((actor) => asPlannedFor(actor, kind));
  const failing = new Set(planned.filter(({ ownFieldFails }) => ownFieldFails).map(({ id }) => id));
  const { contributions } = projectActorFieldsFromSnapshot({ ...snapshot, actors: planned });
  const own = strongestByCell(contributions.filter(({ sourceId }) => !failing.has(sourceId)), kind);
  const against = strongestByCell(contributions, oppositeOf(kind));
  const intensityFor = (cell) => by + (against.get(key(cell)) ?? 0);
  return { needed: cells.filter((cell) => (own.get(key(cell)) ?? 0) < intensityFor(cell)), intensityFor,
    alive: snapshot.actors.filter((actor) => actor.lifecycle === "alive") };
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
 * `reserved` cells take no emitter: something not yet standing is due there.
 */
export function fieldConditionOptions({ layout, actors = [], reserved = [], condition: { kind, by, cells } = {}, quote }) {
  if (!affinityTableRow(kind)) throw new Error(`field condition: unknown affinity kind ${JSON.stringify(kind)}.`);
  if (!Number.isSafeInteger(by) || by < 1) throw new Error("field condition: by must be a whole number of at least 1.");
  const data = layout?.data ?? layout;
  const dimensions = { width: data.width, height: data.height };
  const { terrain } = data;
  const { needed, intensityFor, alive } = shortCells({ dimensions, terrain, actors, kind, by, cells });
  const intensities = [...new Set(needed.map(intensityFor))].sort((left, right) => left - right);
  const taken = new Set([...alive.map(({ position }) => position), ...reserved, data.spawnApproach, data.exitApproach].filter(Boolean).map(key));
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
  const tokensOf = options.map(({ tokens }) => tokens);
  const byCell = needed.map((_cell, cell) => options.flatMap(({ covers }, index) => (covers.includes(cell) ? [index] : [])));
  const covered = new Array(needed.length).fill(0);
  // How many uncovered cells each candidate would still cover, kept in step with `covered`.
  const fresh = options.map(({ covers }) => covers.length);
  const cover = (option) => options[option].covers.forEach((cell) => {
    if (covered[cell] === 0) for (const other of byCell[cell]) fresh[other] -= 1;
    covered[cell] += 1;
  });
  const uncover = (option) => options[option].covers.forEach((cell) => {
    covered[cell] -= 1;
    if (covered[cell] === 0) for (const other of byCell[cell]) fresh[other] += 1;
  });
  const chosen = [];
  let steps = 0;
  let stopped = false;
  let sharedSeat = false;
  const walk = (tokens) => {
    if (steps >= maxSteps) { stopped = true; return; }
    steps += 1;
    let least = 0;
    let pivot = null;
    for (let cell = 0; cell < covered.length; cell += 1) {
      if (covered[cell] > 0) continue;
      const usable = byCell[cell];
      let share = Infinity;
      for (const option of usable) share = Math.min(share, tokensOf[option] / fresh[option]);
      least += share;
      if (!pivot || usable.length < pivot.length) pivot = usable;
    }
    if (!pivot) {
      if (tokens >= bestTokens) return;
      const picked = chosen.map((option) => options[option]);
      if (new Set(picked.map(key)).size < picked.length) { sharedSeat = true; return; }
      best = picked;
      bestTokens = tokens;
      return;
    }
    // Tokens are whole, so a bound short of the best by less than one cannot improve on it.
    if (tokens + Math.ceil(least - 1e-6) >= bestTokens) return;
    const shares = new Map(pivot.map((option) => [option, tokensOf[option] / fresh[option]]));
    for (const option of [...pivot].sort((left, right) => shares.get(left) - shares.get(right))) {
      chosen.push(option);
      cover(option);
      walk(tokens + tokensOf[option]);
      uncover(option);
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

/** One `--favour` spec, "room=<id|role>;kind=<affinity>;by=<k>", as `{ room, kind, by }`. */
export function parseFieldConditionSpec(text, index = 0) {
  const field = `favour[${index + 1}]`;
  const params = Object.fromEntries(String(text ?? "").split(";").map((part) => part.trim()).filter(Boolean).map((clause) => {
    const at = clause.indexOf("=");
    if (at < 1) throw new Error(`${field} clause "${clause}" must be key=value.`);
    return [clause.slice(0, at).trim(), clause.slice(at + 1).trim()];
  }));
  const unknown = Object.keys(params).filter((name) => !["room", "kind", "by"].includes(name));
  if (unknown.length > 0) throw new Error(`${field} takes room=, kind= and by=, not ${unknown.join(", ")}.`);
  if (!params.room) throw new Error(`${field} needs room=<id>, or ${ROOM_ROLES.join(", ")}.`);
  if (!affinityTableRow(params.kind)) throw new Error(`${field} needs kind= one of ${Object.values(AFFINITY_KIND_BY_CODE).join(", ")}.`);
  const by = Number(params.by ?? 1);
  if (!Number.isSafeInteger(by) || by < 1 || by > MAX_BY) throw new Error(`${field} by must be a whole number from 1 to ${MAX_BY}.`);
  return { room: params.room, kind: params.kind, by };
}

/** The room a condition names. An id the level lacks is refused as a mistake; a role this layout happens not to have is null. */
function conditionRoom(layout, { room: ref }) {
  let room = null;
  try { room = resolveRoomRef(layout, ref); } catch (error) { if (!ROOM_ROLES.includes(ref)) throw error; }
  if (!room && !ROOM_ROLES.includes(ref)) throw new Error(`favour: no room "${ref}" in this level (a room id, or ${ROOM_ROLES.join(", ")}).`);
  return room;
}

const favourLabel = ({ room, kind, by }) => `room ${room} favouring ${kind} by ${by}`;
const unplanned = ({ room, kind, by }, note) => ({ room, kind, by, applied: false, emitters: [], tokens: 0, ...(note ? { note } : {}) });
const noSuchRoom = (condition) => unplanned(condition, `this level has no "${condition.room}" room`);

/**
 * The room's cells a delver can walk to without opening a barrier. A cell under something that blocks sight takes
 * no field, and none reaches a pickup shut in its cage.
 */
function roomCells(layout, room, actors) {
  const shut = new Set(actors.filter((actor) => actor.lifecycle === "alive" && actor.capabilities.blocksSight).map(({ position }) => key(position)));
  const open = new Map(terrainPositions(layout).filter((cell) => !shut.has(key(cell))).map((cell) => [key(cell), cell]));
  const inRoom = ({ x, y }) => x >= room.x && y >= room.y && x < room.x + room.width && y < room.y + room.height;
  const start = layout.spawnApproach && open.get(key(layout.spawnApproach));
  const walked = new Set(start ? [start] : []);
  for (const { x, y } of walked) {
    for (const dx of [-1, 0, 1]) for (const dy of [-1, 0, 1]) {
      const next = open.get(key({ x: x + dx, y: y + dy }));
      if (next) walked.add(next);
    }
  }
  const inside = [...open.values()].filter(inRoom);
  const reached = inside.filter((cell) => walked.has(cell));
  return reached.length > 0 ? reached : inside;
}

/**
 * The cells the build will stand barriers on once pricing is done, the level's dividers and the cages round its
 * pickups, and every pickup's ring: a cage across the way to the exit is not built, but an emitter on its ring
 * would open a way round and have it built with a gap.
 */
function plannedBarriers({ layout, actors, reserved, keepOpen }) {
  const occupied = new Set(actors.map(({ position }) => key(position)));
  const dividers = (layout.interiorBarriers ?? []).filter((cell) => !occupied.has(key(cell)));
  const pickups = actors.filter(({ category }) => category === "resource");
  const cages = buildResourceEnclosureBarrierActorsForResources(layout, pickups,
    { occupied, skipKeys: new Set(dividers.map(key)), keepOpen }).map(({ position }) => position);
  const kept = new Set(reserved.map(key));
  return { cells: [...dividers, ...cages].filter((cell) => !kept.has(key(cell))),
    rings: planResourceEnclosureCells(layout, pickups, { occupied }) };
}

/**
 * Seat the emitters each condition asks for, in the order asked, each planned against the ones before it.
 * @param {object} args
 * @param {object[]} args.conditions   `{ room, kind, by }`
 * @param {object} args.layout
 * @param {object[]} args.actors       what already stands: hazards and resources, placed
 * @param {{ x: number, y: number }[]} [args.reserved]  cells held for delvers and wardens not seated yet
 * @param {{ x: number, y: number }[]} [args.keepOpen]  cells no pickup's cage may stand on
 * @param {(actor: object) => number} args.quoteHazard  the Allocator's tokens for one hazard, spawn included
 * @param {(actors: object[]) => boolean} args.affordable  whether the hazard share still holds with these added
 * @returns {{ actors: object[], report: object[] }} a condition that cannot be met or paid for adds nothing and says why
 */
export function seatFieldConditions({ conditions, layout, actors, reserved = [], keepOpen = [], quoteHazard, affordable, affinityRules }) {
  const added = [];
  // Barriers stand up after pricing; plan as if they already block sight.
  const planned = plannedBarriers({ layout, actors, reserved, keepOpen });
  const held = [...reserved, ...planned.rings];
  const barriers = planned.cells.map(({ x, y }, index) => ({ id: `field_condition_barrier_${index}`, position: { x, y },
    alignment: "dungeon", lifecycle: "alive", defeatVital: "durability", vitals: { durability: { current: 1, max: 1, regen: 0 } },
    capabilities: { canMove: false, canCast: false, canEquip: false, canTake: false, canExit: false, blocksMovement: true, blocksSight: true },
    motivations: [], affinities: [], activeAffinityKey: null, holdings: [] }));
  const toActor = (hazard, position) => mapHazards([{ ...hazard, position }], { affinityRules })[0];
  const quote = (hazard) => quoteHazard(toActor(hazard, { x: 0, y: 0 }));
  const report = [];
  for (const condition of conditions) {
    const room = conditionRoom(layout, condition);
    if (!room) { report.push(noSuchRoom(condition)); continue; }
    const row = unplanned({ ...condition, room: room.id });
    const rival = report.find((earlier) => earlier.applied && earlier.room === room.id && earlier.kind === oppositeOf(condition.kind));
    if (rival) { report.push({ ...row, note: `the room was already made to favour ${rival.kind}, its opposite` }); continue; }
    const around = [...[...actors, ...added].map(({ category: _category, ...record }) => record), ...barriers];
    const plan = planFieldCondition({ layout, actors: around, reserved: held, condition: { ...condition, cells: roomCells(layout, room, around) }, quote, maxSteps: SEATING_MAX_STEPS });
    if (plan.status === "met") { report.push({ ...row, applied: true }); continue; }
    if (plan.status !== "planned") {
      report.push({ ...row, note: plan.status === "stopped" ? "no set of emitters found within the search's bound"
        : `no emitter can serve ${plan.unreachable.length > 0 ? plan.unreachable.map(key).join(" ") : "every cell at once"}` });
      continue;
    }
    const emitters = plan.emitters.map(({ x, y, kind, range, intensity }) => (
      toActor(composeFieldHazard(`favour_${room.id}_${kind}_${x}_${y}`, kind, range, intensity), { x, y })));
    if (!affordable([...added, ...emitters])) { report.push({ ...row, note: `the hazard share cannot pay ${plan.tokens} tokens for it` }); continue; }
    added.push(...emitters);
    report.push({ ...row, applied: true, emitters: emitters.map(({ id }) => id), tokens: plan.tokens });
  }
  return { actors: added, report };
}

/** The report once the level stands (`actors` as its initial state holds them): whether each condition holds on it, and the cells left short when not. */
export function finishFieldConditions({ conditions, layout, actors,
  // A spec that brings its own receipt is already priced, so no emitter was seated for it.
  report = conditions.map((condition) => {
    const room = conditionRoom(layout, condition);
    return room ? unplanned({ ...condition, room: room.id }, "the level came already priced, so nothing was added") : noSuchRoom(condition);
  }) }) {
  return report.map((row) => {
    const room = conditionRoom(layout, row);
    if (!room) return { ...row, holds: false };
    const { needed } = shortCells({ dimensions: { width: layout.width, height: layout.height }, terrain: layout.terrain, actors,
      kind: row.kind, by: row.by, cells: roomCells(layout, room, actors) });
    return { ...row, holds: needed.length === 0, ...(needed.length > 0 ? { short: needed.map(({ x, y }) => ({ x, y })) } : {}) };
  });
}

/** One sentence on a report row that does not hold. */
export function describeFieldCondition(row) {
  return `${favourLabel(row)} does not hold: ${row.note ?? `${row.short.length} cells fall short in the finished level`}`;
}
