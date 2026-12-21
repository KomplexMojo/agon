/**
 * #933 (H3) — the Configurator's judgement of a harness injection against the LIVE level: is the
 * drafted element one actor of the asked role, can it stand where asked, and is it fair. It reads
 * the draft build (Director, Configurator, Allocator ran it) and the live game as the session read
 * it; it prices nothing (the Allocator's numbers come in) and applies nothing (the Moderator does).
 *
 * Fairness, all enforced here and named in the verdict's `fairness`:
 * - placement: a floor cell of the level, nobody alive on it, none of this session's queued arrivals;
 * - out of the party's sight now, unless the change is marked `revealOk`;
 * - never lethal on arrival: not within the element's own reach of a party member (its longest
 *   affinity range, plus a step when it can move);
 * - rate: at most one injection landing every `minTicksBetween` ticks;
 * - a cap on this session's injected elements alive at once (`maxLive`);
 * - only an element this session added can be removed; the player's own and the level's are untouchable.
 *
 * Pure: no IO, no clock.
 */
import { HARNESS_VERDICT_SCHEMA } from "../../contracts/harness.js";
import { stampPersona, PERSONA_IDS } from "../_shared/persona-stamp.js";

/** Defaults a session may override when it opens (`injection: { minTicksBetween, maxLive }`). */
export const DEFAULT_INJECTION_FAIRNESS = Object.freeze({ minTicksBetween: 5, maxLive: 3 });

const cellKey = ({ x, y }) => `${x},${y}`;
const chebyshev = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));

/**
 * The one actor the draft built for `element`, as it would arrive: its record, role and movement
 * cost (the Allocator's, from the draft's action costs). `{ ok: false, errors }` when the draft was
 * refused or built anything but exactly one such actor.
 */
export function extractInjectedElement({ outcome = {}, element } = {}) {
  if (!outcome.ok) {
    return { ok: false, errors: (outcome.errors?.length ? outcome.errors : ["the element could not be built"]).map(String) };
  }
  const initialState = outcome.level?.initialState;
  const presentation = initialState?.presentation ?? {};
  const drafted = (initialState?.actors ?? []).filter((actor) => presentation[actor.id]?.category === element);
  if (drafted.length !== 1) {
    return { ok: false, errors: [`an injection adds exactly one ${element}; the spec built ${drafted.length}`] };
  }
  const actor = structuredClone(drafted[0]);
  const movementStamina = outcome.level?.simConfig?.actionCosts?.movementStamina?.[actor.id];
  return { ok: true, draftId: actor.id, actor, category: element,
    ...(actor.capabilities?.canMove ? { movementStamina } : {}) };
}

/** The element's own reach: its longest affinity range, and a step more when it can move. */
export function arrivalReach(actor) {
  const range = Math.max(0, ...(actor?.affinities ?? []).map((pair) => (Number.isInteger(pair?.stacks) ? pair.stacks : 0)));
  return range + (actor?.capabilities?.canMove ? 1 : 0);
}

/** An id no actor of the live game or this session's queue has: the draft's, else suffixed `-2`, `-3`... */
export function freeInjectionId(draftId, takenIds) {
  const taken = new Set(takenIds);
  if (!taken.has(draftId)) return draftId;
  let n = 2;
  while (taken.has(`${draftId}-${n}`)) n += 1;
  return `${draftId}-${n}`;
}

/**
 * Judge an `inject` change against the live game.
 * @param {object} args     the change's args
 * @param {object} live     `{ tick, width, height, terrain, actors: [{ id, position, lifecycle }], partyIds, partySight: ["x,y"] }`
 * @param {object} pool     `{ granted, injected: [{ actorId, at, status }], lastAppliedAtTick, minTicksBetween, maxLive }`
 * @param {object} [element] the extracted element, for an `add`
 * @returns {{ errors: string[], fairness: string[], actor?: object }} `actor` is the record as it arrives
 */
export function judgeInjection({ args = {}, live = {}, pool = {}, element } = {}) {
  const errors = [];
  const fairness = [];
  const actors = Array.isArray(live.actors) ? live.actors : [];
  const alive = actors.filter((actor) => actor.lifecycle === "alive");
  const injected = Array.isArray(pool.injected) ? pool.injected : [];
  const injectedIds = new Set(injected.map((entry) => entry.actorId));

  if (args.op === "remove") {
    if (!injectedIds.has(args.actorId)) errors.push(`only an element this harness added can be removed; ${args.actorId} is not one`);
    else if (!alive.some((actor) => actor.id === args.actorId)) errors.push(`${args.actorId} is no longer in the game`);
    else fairness.push(`${args.actorId} was added by this harness`);
    return { errors, fairness };
  }

  const nextTick = (Number.isInteger(live.tick) ? live.tick : 0) + 1;
  const { minTicksBetween = DEFAULT_INJECTION_FAIRNESS.minTicksBetween, maxLive = DEFAULT_INJECTION_FAIRNESS.maxLive } = pool;
  if (Number.isInteger(pool.lastAppliedAtTick) && nextTick - pool.lastAppliedAtTick < minTicksBetween) {
    errors.push(`at most one injection every ${minTicksBetween} ticks: the next can land at tick ${pool.lastAppliedAtTick + minTicksBetween}`);
  } else {
    fairness.push(`rate: at most one every ${minTicksBetween} ticks`);
  }
  const liveCount = injected.filter((entry) => entry.status === "queued" || alive.some((actor) => actor.id === entry.actorId)).length;
  if (liveCount >= maxLive) errors.push(`at most ${maxLive} injected elements alive at once (${liveCount} are)`);
  else fairness.push(`alive at once: ${liveCount + 1} of ${maxLive}`);

  const at = args.at;
  const inBounds = Number.isInteger(at?.x) && Number.isInteger(at?.y) && at.x >= 0 && at.y >= 0 && at.x < live.width && at.y < live.height;
  if (!inBounds) {
    errors.push(`(${at?.x}, ${at?.y}) is not a cell of this level`);
  } else if (live.terrain?.[at.y * live.width + at.x] !== "floor") {
    errors.push(`(${at.x}, ${at.y}) is not floor: an element arrives on an open floor cell`);
  } else if (alive.some((actor) => actor.position.x === at.x && actor.position.y === at.y)
    || injected.some((entry) => entry.status === "queued" && entry.at && cellKey(entry.at) === cellKey(at))) {
    errors.push(`(${at.x}, ${at.y}) is taken`);
  } else {
    fairness.push(`placed on an open floor cell (${at.x}, ${at.y})`);
  }

  if (inBounds) {
    const seen = new Set(live.partySight ?? []).has(cellKey(at));
    if (seen && args.revealOk !== true) errors.push(`(${at.x}, ${at.y}) is in the party's sight: place it out of sight, or mark it revealOk`);
    else fairness.push(seen ? "in the party's sight, marked revealOk" : "out of the party's sight");
  }

  if (!element?.ok) return { errors: [...errors, ...(element?.errors ?? ["the element could not be built"])], fairness };
  const reach = arrivalReach(element.actor);
  const party = alive.filter((actor) => (live.partyIds ?? []).includes(actor.id));
  const closest = inBounds && party.length > 0 ? Math.min(...party.map((actor) => chebyshev(actor.position, at))) : Infinity;
  if (closest <= reach) errors.push(`(${at.x}, ${at.y}) is within its reach (${reach}) of the party on arrival: never lethal on arrival`);
  else fairness.push(`out of reach of the party on arrival (${Number.isFinite(closest) ? closest : "no party"} > ${reach})`);

  const id = freeInjectionId(element.draftId, [...actors.map((actor) => actor.id), ...injectedIds]);
  const actor = { ...structuredClone(element.actor), id, ...(inBounds ? { position: { x: at.x, y: at.y } } : {}) };
  return { errors, fairness, actor };
}

/** The verdict for an `inject` change: the judgement above, with the Allocator's numbers. */
export function buildInjectionVerdict({ change, stateId, errors = [], fairness = [], ask = [], price = null, granted = null, remainingAfter = null, meta } = {}) {
  return {
    schema: HARNESS_VERDICT_SCHEMA,
    schemaVersion: 1,
    meta: stampPersona({ ...meta }, PERSONA_IDS.configurator),
    changeId: change?.changeId,
    stateId,
    valid: errors.length === 0,
    errors: errors.map(String),
    warnings: [],
    ask: ask.map(String),
    price,
    budget: { granted, remainingAfter },
    fairness: fairness.map(String),
  };
}
