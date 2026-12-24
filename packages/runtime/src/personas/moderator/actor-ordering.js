/**
 * Moderator-owned ACTOR ordering — who resolves first within a tick.
 *
 * The charter assigns ordering to the Moderator so that "tick semantics are policy, not
 * accidents of the runner loop". `tick-ordering.js` already discharges that for the seven
 * PERSONAS. Actor order was the accident it did not cover: the runner resolved actors in
 * `initialState.actors` array order (`runtime-fsm.mjs:1660`) — the sequence they happened to
 * be written into the build spec — and no persona decided it.
 *
 * ⚠️ THAT ACCIDENT WAS LOAD-BEARING. Measured across 48 two- and three-actor scenarios, 75%
 * had an outcome that depended on resolution order: which actor claims a contested tile, and
 * whether a defender escapes a blow or takes it at 1 health. Only mutual attack was
 * order-independent, and only because nothing gates a downed actor from acting.
 *
 * ORDER BY INTENT CLASS, DESCENDING (maintainer ruling, 2026-09-04). Combat resolves before
 * pursuit, before exit progress, before movement, before waiting. THE MODERATOR MUST NOT
 * REINTERPRET THE CLASS — a Moderator that re-derived what "combat" means would be a second
 * authority on Actor policy, which is the F10 defect this codebase has already paid to remove
 * once. It receives a number and sorts on it; `actor/classifyActorIntent` is the only thing
 * that decides what the number means.
 *
 * ⚠️ AN EARLIER VERSION OF THIS HEADER MADE THAT CLAIM WHILE IT WAS FALSE. It said the class
 * came from the Actor's own ranking; in fact the Actor surfaced a SECOND, coarser class keyed
 * off action kind alone, so `hostile_progress` (400) and `exit_progress` (300) both arrived as
 * `mobile_fallback` (200) and tie-broke on actor id. The two authorities this paragraph warns
 * against were both live, 200 lines apart, the day it was written. Both derivations are now
 * one function.
 *
 * TIES IN RESOLUTION ORDER ARE A FIRST-STRIKE RULE (#1129, Darren, 2026-12-24). Id used to break
 * them, so an attacker with an earlier name always struck first. Within one class, in this order:
 *   1. an ambush: a caster whose target takes a turn and could not see it when the turn started;
 *   2. the higher current stamina, so sprinting or exhaustion costs the first strike;
 *   3. a coin from the run's seed, the tick and the actor.
 * The coin is one draw per actor, not one per pair: pairwise coins can run in a circle (a beats b,
 * b beats c, c beats a), and a draw each always sorts. `agon replay` compares runs frame by frame,
 * so every step reads only the run's own state and seed; the actor list's order decides nothing.
 * The runner supplies the facts (`facts`), the Actor names the target; the rule is here.
 *
 * DECIDE ORDER TIES GO TO A COIN ALONE (#1138, Darren, 2026-12-24). It is sorted on last tick's
 * intentions (#164) and settles who claims a contested tile, which an ambush or stamina has no
 * bearing on. Its coin is a draw of its own, so first to claim is not also first to strike.
 *
 * WHERE INTENTIONS COME FROM — two paths, because an Actor has two. On the plain route it
 * classifies the action it emitted. On the runtime-decision route it emits no action during
 * decide, only a solver request, so the intention is surfaced in `tick-orchestrator` when the
 * result resolves, read back out of the row the Actor published. Before that second path
 * existed, 17 of 17 measured advances on it surfaced NOTHING, and this sort degenerated
 * silently to its tie-break on the path with the richest intent data.
 *
 * BOUND, NOT ADVISORY. `runtime-fsm.mjs → orderActionsForResolution` applies this ruling to
 * the tick's actions before core resolves them. A ruling nobody reads is what shipped in
 * `edaa299`; `moderator-resolution-order-binding.test.js` is what keeps it read.
 *
 * This module is pure: intentions, facts and the seed in, ordered ids out. No clock, no IO, no core access.
 */
import { isActorIntention } from "../../contracts/actor-intention.js";
import { deterministicRandom } from "../_shared/seeded-random.js";

const isIntention = isActorIntention;
/** Name the first-strike and the proposing-order coins among the run's seeded draws. */
const FIRST_STRIKE_SALT = 1129;
const DECIDE_ORDER_SALT = 1138;

const byId = (left, right) => String(left).localeCompare(String(right));
const knownIds = (actorIds) => (Array.isArray(actorIds) ? actorIds.filter((id) => typeof id === "string" && id) : []);

/**
 * First intention wins for a given actor: a persona that reported twice in one tick is a defect
 * upstream, and silently taking the last one would hide it.
 */
function intentionsByActor(intentions) {
  const byActor = new Map();
  for (const intention of Array.isArray(intentions) ? intentions : []) {
    if (isIntention(intention) && !byActor.has(intention.actorId)) byActor.set(intention.actorId, intention);
  }
  return byActor;
}

/** What the first-strike rule reads for each actor, in the order it compares. */
function resolutionStandings({ actorIds, intentions, facts, seed, tick }) {
  const byActor = intentionsByActor(intentions);
  return knownIds(actorIds).map((actorId) => {
    const intention = byActor.get(actorId);
    const { stamina, seenByTarget } = facts?.[actorId] ?? {};
    return {
      actorId,
      intentClass: intention?.intentClass ?? 0,
      intentTag: intention?.intentTag ?? "unreported",
      // A target that takes no turn (a barrier, a pickup) is not ambushed: it could not strike first.
      ambush: seenByTarget === false && byActor.has(intention?.targetId),
      stamina: Number.isFinite(stamina) ? stamina : 0,
      coin: deterministicRandom(seed, actorId, tick, FIRST_STRIKE_SALT),
    };
  }).sort((left, right) => right.intentClass - left.intentClass
    || Number(right.ambush) - Number(left.ambush)
    || right.stamina - left.stamina
    || right.coin - left.coin
    || byId(left.actorId, right.actorId)); // only if two draws are equal
}

/**
 * Decide the order actors resolve in this tick: intent class, then the first-strike rule (header).
 *
 * `facts` is keyed by actor id, as the turn started: `stamina`, its current stamina (an actor
 * without the vital counts as having none), and `seenByTarget`, whether the actor its intention
 * names (`targetId`) could see it.
 *
 * `actorIds` is the full set the runner tracks. Every one of them comes back exactly once,
 * whether or not it surfaced an intention — an actor that failed to report must still act, or
 * ordering would silently drop it from the tick. Unreported actors sort as intent class 0,
 * behind everything that did report, which is the same position `profile_mismatch` already
 * occupies in the Actor's own scale.
 */
export function orderActorsForResolution({ actorIds = [], intentions = [], facts = {}, seed = 0, tick = 0 } = {}) {
  return resolutionStandings({ actorIds, intentions, facts, seed, tick }).map(({ actorId }) => actorId);
}

/**
 * Decide the order actors PROPOSE in this tick (#164, maintainer ruling 2026-10-18).
 *
 * Decide order is not cosmetic: each actor sees the tiles claimed by actors that decided
 * earlier in the same tick, so whoever decides first takes a contested tile. This tick's
 * intentions do not exist until actors have decided, so the ruling reads the PREVIOUS
 * tick's, the class resolution order uses, one tick stale. Ties go to a coin from the run's
 * seed, the tick and the actor (#1138); tick 1 has no intentions, so the coin orders everyone. An actor that reported nothing last tick (new,
 * or silent) decides behind every actor that did, as in resolution order.
 */
export function orderActorsForDecision({ actorIds = [], previousIntentions = [], seed = 0, tick = 0 } = {}) {
  const byActor = intentionsByActor(previousIntentions);
  return knownIds(actorIds).map((actorId) => ({ actorId, intentClass: byActor.get(actorId)?.intentClass ?? 0,
    coin: deterministicRandom(seed, actorId, tick, DECIDE_ORDER_SALT) }))
    .sort((left, right) => right.intentClass - left.intentClass || right.coin - left.coin
      || byId(left.actorId, right.actorId)) // only if two draws are equal
    .map(({ actorId }) => actorId);
}

/** Diagnostic view: the resolution order and why, for telemetry and replay inspection. */
export function describeActorOrdering({ actorIds = [], intentions = [], facts = {}, seed = 0, tick = 0 } = {}) {
  return resolutionStandings({ actorIds, intentions, facts, seed, tick })
    .map((standing, position) => ({ ...standing, position }));
}
