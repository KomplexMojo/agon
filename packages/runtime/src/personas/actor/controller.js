import { createActorStateMachine, ActorStates } from "./state-machine.js";
import { TickPhases } from "../_shared/tick-state-machine.mts";
import { buildAction, buildRequestActionsFromEffects, buildSolverRequestEffect } from "../_shared/persona-helpers.mts";
import { requireClock } from "../_shared/require-clock.js";
import {
  RUNTIME_DECISION_CONTRACT,
  allowsLiveLlmRuntime,
  buildRuntimeDecisionEnvelope,
  projectRuntimeDecisionActor,
  resolveRuntimeDecisionProviderPolicy,
} from "../_shared/runtime-decision.mts";
import { SOLVER_REQUEST_SCHEMA } from "../../contracts/artifacts.ts";
import { buildActorIntention } from "../../contracts/actor-intention.js";
import {
  MOTIVATION_FAMILIES,
  MOTIVATION_KINDS,
} from "../../contracts/domain-constants.js";
import {
  MotivationFlag,
  ReasoningClass,
  getMotivationCognitionTier,
  getMotivationCombatTier,
  getMotivationDefaultFlagMask,
  getMotivationMobilityTier,
  getMotivationReasoningClass,
} from "../../../../core-ts/src/index.ts";
import { projectActorEquipmentFields, projectActorFieldsAt, previewActorFieldChanges } from "../../../../core-ts/src/rules/actor-fields.ts";
import { actorCastManaPrice, isCastableExpression, RAISED_BARRIER_TILE_KIND } from "../../../../core-ts/src/rules/actor-cast.ts";
import { affinityUpkeepMana, isLastingAffinityExpression } from "../../../../core-ts/src/rules/actor-upkeep.ts";
import { computeActorMoveStaminaCost } from "../../../../core-ts/src/rules/move.ts";
import { equipActorAffinity, equippedActorAffinityKeys } from "../../../../core-ts/src/state/actor-inventory.ts";
import { VitalKind } from "../../../../core-ts/src/state/vitals.ts";
import { actorHoldingsClaimableBy, actorHoldingsOpen } from "../../../../core-ts/src/state/actor-holdings.ts";
import { actorAffinityMagnitude } from "../../../../core-ts/src/rules/actor-affinity.ts";
import { receiverAbsorbedAmount, receiverUnabsorbedAmount } from "../../../../core-ts/src/rules/actor-receiver.ts";
import { affinityRole, affinityTableRow } from "../../../../core-ts/src/state/affinity-table.ts";
import { lineOfSightSteps } from "../../../../core-ts/src/state/visibility.ts";
import { actorConditionBand } from "../../../../core-ts/src/rules/actor-condition.ts";
import {
  DEFAULT_DELTAS,
  buildMoveProposal,
  resolveObservationView,
  resolveBaseTiles,
  resolveExit,
  findExitFromTiles,
  resolveActor,
  resolveActorRecord,
  resolveTileKinds,
  buildAdjacentMoveProposals,
  chebyshevDistance,
  findPath,
  findWayUpToHolder,
  actorCanExit,
  isDiagonalStepAllowed,
  isOccupied,
  knockedTo,
  isPassable,
  alignmentsAreAllied,
  deterministicRandom,
  resolveActorRandomSeed,
  sideOf,
  buildPatrolProposals,
  resolvePatrolHeading,
  stepAsideFor,
  trailEnd,
} from "./proposal-helpers.js";
import { getMotivationModule } from "./motivations/index.js";
import {
  LAST_ATTACKER,
  NEAREST_ALLY,
  NEAREST_HOSTILE,
  RETREAT,
  ROUTE_STRUCTURE,
  STRATEGY_DEPTH,
  STRATEGY_GOAL_KINDS,
  STRATEGY_CONDITION_INPUTS,
  STRATEGY_STATUS,
  TARGET_SELECTORS,
  counterKinds,
  followStrategy,
  ignoredStrategyParts,
  normalizeStrategy,
  strategyConditionHolds,
  strategyDepth,
} from "./strategy.js";
import { afterStall, nextObjectiveStep } from "./objective-goals.js";
import { createStrategyRecipeCatalogue } from "./strategy-recipes.js";

export { LAST_ATTACKER, NEAREST_ALLY, NEAREST_HOSTILE, RETREAT, ROUTE_STRUCTURE, STRATEGY_DEPTH, STRATEGY_GOAL_KINDS, STRATEGY_STATUS };
// #718: the tactic conditions and the observed context each reads (the seat-rule guard's surface).
export { STRATEGY_CONDITION_INPUTS, TARGET_SELECTORS, strategyConditionHolds as actorStrategyConditionHolds };

/**
 * Stage B — `profileAlignment` split into its two independent signals.
 *
 * v2 summed them: `coverRank + stealthRank`, cover a flat 1000 and stealth 1000 x a
 * distance delta. Two actors could therefore produce the SAME alignment number for
 * different reasons -- 1000 + 0 and 0 + 1000 are indistinguishable -- and a lexicographic
 * sort cannot separate what a sum has already merged. Adding two incommensurable signals
 * is not a ranking, it is information loss with a plausible shape.
 *
 * Separating them also removes the need for the 1000 scaling factors. Those existed only
 * to keep one signal from being swamped by the other inside a shared slot; each member is
 * now compared on its own, so the raw counts carry the meaning and there is no magic
 * constant left to explain.
 *
 * COVER BEFORE STEALTH is a real ordering decision, not an accident of how the old sum
 * read left to right: an actor that is being shot at benefits from cover this tick, while
 * a stealth gain pays off next tick. Revisit it when there IS a next tick to reason about.
 *
 * cognitionTier and reasoningClass stay diagnostic and are deliberately NOT given slots
 * here. They describe planning DEPTH, and a one-step choice gives them nothing to
 * modulate; a rank member invented to look richer would be exactly the artificial
 * introduction the charter forbids. They become meaningful with lookahead, not before.
 */
/**
 * v4 — the tuple decides, and a proposal no longer overrules it.
 *
 * `actorProposal` used to be an intentClass of 600, above every other class, so any
 * candidate matching the Actor's own deterministic proposal won outright. Measured over
 * 3,942 decision steps that was 100% of them: the ranking was computed, validated, carried
 * across the solver port, sorted, and discarded, because the decision had already been made
 * upstream. In 495 of the 498 steps that walked into harm, a harm-free candidate was on the
 * list and lost to the stamp.
 *
 * WHY THE MEMBER IS KEPT RATHER THAN DELETED. An Actor's own suggestion is real information,
 * and a genuine tie through all eight preceding members is better settled in the Actor's
 * favour than by raw candidate input order, which is deterministic but arbitrary.
 *
 * ⚠️ An earlier version of this comment justified keeping it on the grounds that deleting the
 * branch would drop a non-move proposal -- an out-of-range cast -- to intentClass 0, below
 * `wait`. THAT WAS FALSE, and adversarial review caught it. `intentClass` is computed purely
 * from `action.kind` and reachability a few lines below and never reads `actorProposal`, so an
 * out-of-range cast lands at 0 either way. Demotion prevents nothing there. The justification
 * above is the real one, and `actor-decision-objective.test.js` exercises the tiebreak it
 * claims -- the earlier rationale had no test because it described an effect that did not exist.
 */
const ACTOR_DECISION_OBJECTIVE_CONTRACT = "actor-decision-objective-v6";
const ACTOR_DECISION_OBJECTIVE_ORDER = Object.freeze([
  "intentClass",
  "targetFinish",
  "coverAlignment",
  "stealthAlignment",
  "fieldSafety",
  "fieldBenefit",
  "castReserve",
  "actorProposal",
  "inputOrder",
]);

const VITAL_KEYS_BY_CODE = Object.freeze({
  [VitalKind.Health]: "health",
  [VitalKind.Mana]: "mana",
  [VitalKind.Stamina]: "stamina",
  [VitalKind.Durability]: "durability",
});

/**
 * AM.9 — motivation name -> core's 1-based kind code, derived from the shared
 * vocabulary. core's `MotivationKind` is documented as matching this order, so
 * the index IS the mapping; a hand-written second table would drift.
 */
const MOTIVATION_KIND_CODES = Object.freeze(
  MOTIVATION_KINDS.reduce((acc, name, index) => {
    acc[name] = index + 1;
    return acc;
  }, {}),
);

/** #1098 — the postures that never start a fight but answer a hostile that struck them. */
const ANSWERING_KINDS = new Set(["stealthy", "friendly"]);

/** Whose casts struck this actor last turn, of those it can see (core's `receivedHits`). */
function attackersLastTurn(payload) {
  return new Set((Array.isArray(payload?.receivedHits) ? payload.receivedHits : [])
    .filter((hit) => hit.event === "cast" && hit.sourceId).map((hit) => hit.sourceId));
}

function buildMotivationProfile(view, actorId, payload, rawKind = resolveActorMotivationKind(view, actorId, payload)) {
  const kind = typeof rawKind === "string" ? rawKind.trim().toLowerCase() : "";
  const kindCode = MOTIVATION_KIND_CODES[kind];
  if (!Number.isFinite(kindCode)) return undefined;

  const reasoningClass = getMotivationReasoningClass(kindCode);
  const flagMask = getMotivationDefaultFlagMask(kindCode);
  return {
    kind,
    mobilityTier: getMotivationMobilityTier(kindCode),
    // #1098: a posture answering whoever struck it is a defender for that turn.
    combatTier: ANSWERING_KINDS.has(kind) && actorId === payload?.actorId && attackersLastTurn(payload).size > 0
      ? getMotivationCombatTier(MOTIVATION_KIND_CODES.defending) : getMotivationCombatTier(kindCode),
    cognitionTier: getMotivationCognitionTier(kindCode),
    reasoningClass,
    reasoningClassName: Object.entries(ReasoningClass).find(([, value]) => value === reasoningClass)?.[0],
    flagMask,
    flags: Object.entries(MotivationFlag)
      .filter(([, flag]) => (flagMask & flag) === flag)
      .map(([name]) => name),
  };
}

/**
 * The Actor's intent classes, named once. The ranking tuple compares them per candidate, and
 * the intention the Moderator orders on reports the class of whichever candidate won — so the
 * two must not drift, and a second table of the same numbers is exactly how they would.
 *
 * The intention is COARSER than the ranking on purpose. Ranking separates exit progress from a
 * mobile fallback because that decides which candidate wins; ordering only needs to know that
 * combat resolves before movement, which the chosen action's kind settles on its own.
 */
/**
 * ⚠️ `MOBILE_FALLBACK` WAS SPLIT INTO LATERAL AND RETREAT (contract v6, 2026-09-05), and the
 * split exists to break a LIVELOCK rather than to express a preference.
 *
 * One flat class for "moves that are not progress" meant that when no move reduced the
 * distance to the exit, every direction tied at 200 and `fieldSafety` decided — which picked
 * the harm-free step BACKWARDS. From there progress was available again, so the actor stepped
 * forward, found no progress, and retreated again: a stable two-cycle, forever, taking zero
 * harm and never arriving. Measured at sweep bounds: 190 boards (0.85%), and all 12 recorded
 * examples were two-cycles with `policyHarm 0` against an oracle that reached by accepting 5.
 *
 * Grading the class by whether the move INCREASES the distance to the exit breaks the cycle
 * with no memory at all: a sideways step outranks a backwards one, so the actor stops
 * retreating into a position it has just proved unproductive. Stateless was the requirement,
 * not a convenience — an actor that needed to remember where it had been would need the
 * runner to carry that across ticks, and the context must stay serializable.
 */
const ACTOR_INTENT_CLASS = Object.freeze({
  IN_RANGE_COMBAT: 500,
  HOSTILE_PROGRESS: 400,
  EXIT_PROGRESS: 300,
  /** A move that holds its distance to the exit. */
  MOBILE_LATERAL: 200,
  /** A move that increases it. Ranked below lateral ONLY to stop the two-cycle above. */
  MOBILE_RETREAT: 150,
  WAIT: 100,
  NONE: 0,
});

/** What a command or a goal may mean (#1128, #1132): anything. It is free to fight, to pursue and to move. */
const DIRECTED_PROFILE = Object.freeze({ combatTier: 1, mobilityTier: 1 });

/**
 * THE SINGLE AUTHORITY on what an action MEANS for this actor. One function, two callers:
 * the candidate ranking's `intentClass` member, and the intention surfaced to the Moderator.
 *
 * ⚠️ It replaced a second, coarser derivation that keyed off action KIND alone
 * (`intentClassForAction`, deleted). That one collapsed HOSTILE_PROGRESS and EXIT_PROGRESS
 * into MOBILE_FALLBACK, because kind cannot see whether a move closes on a hostile or on the
 * exit — so a delver running down a warden and an idler wandering both surfaced 200 and
 * tie-broke on actor id. Two authorities on Actor meaning is the F10 defect this codebase has
 * already paid to remove once, and `moderator/actor-ordering.js` claimed in its own header
 * that no second derivation existed while one sat 200 lines away.
 *
 * `directed`: the action came from a command (#1128) or from a goal the actor follows (#1132: a
 * strategy, a standing order, escort duty), so its motivations had no say in it. It is read with
 * `DIRECTED_PROFILE`, by what it does, and never ranks below waiting.
 *
 * Pure: positions, profile and the visible-actor list in, `{ intentClass, intentTag }` out, with
 * the `targetId` a combat cast is aimed at.
 */
export function classifyActorIntent({ action, actorPosition, actorRecord, motivationProfile, visibleActors, exit, directed = false, wounded = false } = {}) {
  const none = { intentClass: ACTOR_INTENT_CLASS.NONE, intentTag: "profile_mismatch" };
  const profile = directed ? DIRECTED_PROFILE : motivationProfile;
  if (!action || !actorPosition || !profile) return none;
  const seen = Array.isArray(visibleActors) ? visibleActors : [];
  const endPosition = candidateEndPosition(action, actorPosition);
  const beforeHostile = nearestHostile(actorPosition, seen, actorRecord);
  const afterHostile = nearestHostile(endPosition, seen, actorRecord);
  const explicitTargetId = typeof action?.params?.targetId === "string" ? action.params.targetId : null;
  const explicitTarget = explicitTargetId
    ? seen.find((entry) => entry?.id === explicitTargetId && entry.hostile === true)
    : directed ? hostileStruckAtTile(action, actorPosition, seen) : null;
  // It may be sent at someone it does not see: a commander sees more (a party shares its sight), and
  // a tactic may name its target outright. The actor cannot judge that target's reach or side, so it
  // takes the cast for the attack it most likely is.
  const targetUnseenByCaster = directed && explicitTargetId !== null && explicitTargetId !== actorRecord?.id
    && !seen.some((entry) => entry?.id === explicitTargetId);
  if (action.kind === "cast_affinity"
    && profile.combatTier > 0
    && (targetUnseenByCaster || actionCanReachTarget(action, actorPosition, explicitTarget, actorRecord))) {
    return { intentClass: ACTOR_INTENT_CLASS.IN_RANGE_COMBAT, intentTag: "in_range_combat",
      targetId: explicitTarget?.id ?? explicitTargetId };
  }
  // #1117: a heal is worth the turn an attack is; an open attack is listed first, so it wins a tie.
  if (action.kind === "cast_affinity" && castHealsAlly(action, actorPosition, actorRecord, seen)) {
    return { intentClass: ACTOR_INTENT_CLASS.IN_RANGE_COMBAT, intentTag: "heals_ally" };
  }
  // #1116: an actor with no fight in it breaks a structure only to get past it.
  if (action.kind === "cast_affinity" && explicitTarget && isInertStructure(explicitTarget)
    && actionCanReachTarget(action, actorPosition, explicitTarget, actorRecord)) {
    return { intentClass: ACTOR_INTENT_CLASS.EXIT_PROGRESS, intentTag: "breaks_structure" };
  }
  if (action.kind === "move" && profile.mobilityTier > 0) {
    const hostileProgress = profile.combatTier === 1
      && beforeHostile && afterHostile && afterHostile.distance < beforeHostile.distance;
    if (hostileProgress) {
      return { intentClass: ACTOR_INTENT_CLASS.HOSTILE_PROGRESS, intentTag: "hostile_progress" };
    }
    const beforeExit = chebyshevDistance(actorPosition, exit);
    const afterExit = chebyshevDistance(endPosition, exit);
    if (Number.isFinite(beforeExit) && Number.isFinite(afterExit) && afterExit < beforeExit) {
      return { intentClass: ACTOR_INTENT_CLASS.EXIT_PROGRESS, intentTag: "exit_progress" };
    }
    // Not progress. Retreating still beats being cornered, but it loses to holding ground —
    // which is the whole anti-livelock rule, and it costs one comparison.
    if (Number.isFinite(beforeExit) && Number.isFinite(afterExit) && afterExit > beforeExit) {
      return { intentClass: ACTOR_INTENT_CLASS.MOBILE_RETREAT, intentTag: "mobile_retreat" };
    }
    return { intentClass: ACTOR_INTENT_CLASS.MOBILE_LATERAL, intentTag: "mobile_lateral" };
  }
  if (action.kind === "equip_affinity" && profile.combatTier > 0
    && equipReachesHostile(action, actorPosition, actorRecord, seen)) {
    return { intentClass: ACTOR_INTENT_CLASS.HOSTILE_PROGRESS, intentTag: "readies_cast" };
  }
  // #1117: a heal's range set to the ally it is for. No other equip of a held heal names a range.
  if (action.kind === "equip_affinity" && Number.isInteger(action.params?.stacks) && namedHeal(action, actorRecord)) {
    return { intentClass: ACTOR_INTENT_CLASS.IN_RANGE_COMBAT, intentTag: "readies_heal" };
  }
  // #1115: loot worth a turn comes before walking on; a take of anything else waits until there is nothing to do.
  if (action.kind === "take" && !wounded && takeIsWorthATurn(action, actorPosition, actorRecord, seen)) {
    return { intentClass: ACTOR_INTENT_CLASS.HOSTILE_PROGRESS, intentTag: "useful_take" };
  }
  if (action.kind === "equip_affinity" || action.kind === "take" || action.kind === "watch") {
    return { intentClass: ACTOR_INTENT_CLASS.WAIT, intentTag: action.kind };
  }
  if (action.kind === "wait") {
    return { intentClass: ACTOR_INTENT_CLASS.WAIT, intentTag: "wait" };
  }
  if (directed) return { intentClass: ACTOR_INTENT_CLASS.WAIT, intentTag: action.kind };
  return none;
}

/**
 * What a ranked row reports to the Moderator. A goal's action reports what it does (#1132); the
 * rank keeps the motivations' class, because that is what chose between the goal's own proposals.
 */
function reportedIntent(row, intentIndex = 0) {
  return row.features?.directedIntent ?? { intentClass: row.rank[intentIndex], intentTag: row.rationaleTags?.[0] };
}

/**
 * The intent the winning candidate carried, read back out of the request envelope.
 *
 * WHY THIS IS READING AND NOT RE-DERIVING. The decision objective is SELF-DESCRIBING: it
 * publishes `order` (the member names) alongside each candidate's `rank` (the integers), so
 * `rank[order.indexOf("intentClass")]` is the value the posing persona itself computed and
 * published, and a goal's own action carries its `directedIntent` beside it. Nothing here re-decides what an action means, which is the whole point — the
 * Actor already classified it once, and a second classifier in glue would be the second
 * authority `classifyActorIntent`'s header exists to forbid.
 *
 * WHY IT IS NEEDED AT ALL. On the runtime-decision route the persona emits NO action during
 * decide — only a solver request — so it has nothing to surface an intention from. Measured:
 * 17/17 advances on that path produced zero actions and zero intentions, which silently
 * collapsed the Moderator's actor ordering to its alphabetical tie-break on exactly the path
 * that has the richest intent data. The chosen action first exists here, so the intention
 * does too.
 *
 * Returns null rather than a default whenever the envelope cannot supply the value: an
 * intention invented from a missing rank would order actors on a fiction.
 */
export function resolveIntentFromDecision({ solverRequest, selectedActionId } = {}) {
  const nonEmpty = (value) => (typeof value === "string" && value.trim() ? value.trim() : null);
  if (!isObject(solverRequest) || !nonEmpty(selectedActionId)) return null;
  const envelope = isObject(solverRequest.problem?.data) ? solverRequest.problem.data : null;
  if (!envelope || envelope.contract !== RUNTIME_DECISION_CONTRACT) return null;
  const actorId = nonEmpty(envelope.actor?.id);
  if (!actorId) return null;
  const objective = isObject(envelope.objectives) ? envelope.objectives.actorDecision : null;
  if (!isObject(objective) || !Array.isArray(objective.order) || !Array.isArray(objective.candidates)) {
    return null;
  }
  const intentIndex = objective.order.indexOf("intentClass");
  if (intentIndex < 0) return null;
  const winner = objective.candidates.find(
    (row) => isObject(row) && row.candidateActionId === selectedActionId,
  );
  if (!isObject(winner) || !Array.isArray(winner.rank)) return null;
  const { intentClass, intentTag } = reportedIntent(winner, intentIndex);
  if (!Number.isFinite(intentClass)) return null;
  return {
    actorId,
    intentClass: Number(intentClass),
    intentTag: nonEmpty(intentTag) || "unknown",
    ...castTargetOf(winner),
    tick: Number.isInteger(envelope.tick) ? envelope.tick : 0,
  };
}

/** The hostile a ranked row's cast is aimed at, for the intention (#1129). */
function castTargetOf(row) {
  const { actionKind, targetId } = row.features ?? {};
  return actionKind === "cast_affinity" && targetId ? { targetId } : {};
}

export const actorSubscribePhases = Object.freeze([TickPhases.OBSERVE, TickPhases.DECIDE]);

const SOLVER_ENGINE = "z3";


// CR.6 — AFFINITY_EXPRESSION_IDS, MOTIVATION_IDS, normalizeMotivationTier,
// resolveMotivationId, resolveAffinityExpressionId, hasBudgetAllowance and
// filterBudgetedProposals all moved to
// personas/allocator/proposal-admissibility.js. They existed only to serve the
// budget filter, and they resolved ids priced in the Allocator's base-costs.json —
// the Actor was reading the Allocator's price-list vocabulary to judge its own
// proposals. The Actor now emits candidates and the runner asks the Allocator.

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isEligibleActor(actorId, view, observation) {
  if (!actorId) return false;
  const actor = resolveActorRecord(view, actorId, observation);
  return Boolean(actor) && actor.lifecycle !== "defeated" && actor.lifecycle !== "exited";
}


// CR.6 — resolves from the payload ONLY. This used to fall back to a
// `lastObservation` cached in the persona closure, which meant a propose could be
// decided from an observation the caller had not supplied on that call.
function resolveObservation(payload) {
  if (payload?.observation) return payload.observation;
  if (Array.isArray(payload?.observations) && payload.observations.length > 0) {
    return payload.observations[0];
  }
  if (payload?.view) return payload.view;
  return null;
}


// CR.6 — the `if (lastBaseTiles) return lastBaseTiles` rung is gone; tiles come
// from this call's payload, this call's observation view, or this call's simConfig.



function resolveConfiguredActor(payload, actorId) {
  const actors = Array.isArray(payload?.initialState?.actors) ? payload.initialState.actors : [];
  if (!actorId) return actors[0] || null;
  return actors.find((actor) => actor?.id === actorId) || null;
}



function buildCandidateActionId(proposal, index, actorPosition = null) {
  if (!proposal || typeof proposal !== "object") {
    return `candidate_${index + 1}`;
  }
  if (typeof proposal.candidateId === "string" && proposal.candidateId.trim()) {
    return proposal.candidateId.trim();
  }
  const kind = typeof proposal.kind === "string" && proposal.kind.trim()
    ? proposal.kind.trim().toLowerCase()
    : "candidate";
  const params = isObject(proposal.params) ? proposal.params : proposal;
  // #522: a wait is the one way to hold, whoever proposed it, so it is always `wait_here`.
  if (kind === "wait") return "wait_here";
  if (kind === "move") {
    const target = isObject(params.target) ? params.target : null;
    if (actorPosition && Number.isInteger(target?.x) && Number.isInteger(target?.y)) {
      const direction = DEFAULT_DELTAS.find((entry) => entry.dx === target.x - actorPosition.x
        && entry.dy === target.y - actorPosition.y)?.direction;
      if (direction) return `move_${direction}`;
    }
  }
  if ((kind === "cast_affinity" || kind === "raise_barrier") && isObject(params.target) && Number.isInteger(params.target.x)
    && Number.isInteger(params.target.y)) return `${kind}_at_${params.target.x}_${params.target.y}`;
  const targetId = typeof params.targetId === "string" && params.targetId.trim()
    ? params.targetId.trim()
    : null;
  if (targetId) {
    if (kind === "take") return `take:${encodeURIComponent(targetId)}:${encodeURIComponent(params.holdingId)}`;
    return `${kind}_${targetId}`;
  }
  return `${kind}_${index + 1}`;
}

function cloneCandidateParams(proposal) {
  if (!proposal || typeof proposal !== "object") {
    return {};
  }
  if (isObject(proposal.params)) {
    return { ...proposal.params };
  }
  return { ...proposal };
}

/**
 * What a solver chooses between: the actor's proposals, then every neighbouring step and a wait.
 * On a turn a goal gave actions (`goalGiven`), only the proposals, or a wait if the budget left none:
 * what a strategy asks for comes before the extras (#1142, Darren, 2026-12-24), as it does when no
 * solver is asked. Ranked with them, a cast by an actor whose motivations do not fight lost to the
 * wait. A goal that only keeps the actor near someone (`keepNear`) limits the steps.
 * With its way out held (`wayOutIsHeld`) or while it retreats, too, it is offered no step of its own
 * accord (`ownStepsOnly`, #1125): a step aside ranks above the wait beside the holder, so it paced for ever.
 */
function buildRuntimeDecisionCandidateActions({ actor, actorId, tick, proposals = [], tileKinds, baseTiles, goalGiven = false, ownStepsOnly = false, keepNear = null }) {
  const baseCandidates = [];
  const seen = new Set();
  const addCandidate = (candidateId, action) => {
    const signature = `${action.kind}:${JSON.stringify(action.params || {})}`;
    if (seen.has(signature)) {
      return;
    }
    seen.add(signature);
    baseCandidates.push({
      id: candidateId,
      action,
    });
  };

  const proposalList = Array.isArray(proposals) ? proposals : [];
  proposalList.forEach((proposal, index) => {
    if (!proposal || typeof proposal !== "object") {
      return;
    }
    const kind = typeof proposal.kind === "string" && proposal.kind.trim() ? proposal.kind.trim() : "custom";
    addCandidate(
      buildCandidateActionId(proposal, index, actor?.position),
      buildAction({
        tick,
        kind,
        actorId,
        personaRef: "actor",
        params: cloneCandidateParams(proposal),
      }),
    );
  });

  if (goalGiven && baseCandidates.length > 0) return baseCandidates;

  const steps = goalGiven || ownStepsOnly ? [] : buildAdjacentMoveProposals({ actor, tileKinds, baseTiles });
  const movementCandidates = keepNear ? keepProposalsNear(steps, keepNear) : steps;
  movementCandidates.forEach((proposal, index) => {
    addCandidate(
      buildCandidateActionId(proposal, proposalList.length + index, actor?.position),
      buildAction({
        tick,
        kind: proposal.kind,
        actorId,
        personaRef: "actor",
        params: { ...proposal.params },
      }),
    );
  });

  addCandidate(
    "wait_here",
    buildAction({
      tick,
      kind: "wait",
      actorId,
      personaRef: "actor",
    }),
  );

  return baseCandidates;
}

/**
 * #1125: whether an actor that leaves by `exit` has no step to take there: no open way, or one that ends on
 * or crosses a held cell. Nor has one that stands on the exit, where it waits to be let out.
 */
function wayOutIsHeld({ position, exit, tileKinds, baseTiles }) {
  if (!exit || !position || !Array.isArray(tileKinds)) return false;
  if (Array.isArray(baseTiles) && chebyshevDistance(position, findExitFromTiles(baseTiles)) === 0) return true;
  const way = findPath(position, exit, tileKinds, baseTiles);
  return !way || way.slice(1).some(({ x, y }) => tileKinds[y]?.[x] !== 0);
}

/**
 * The other actors this one can see, each carrying the Actor's own hostility
 * ruling for it.
 *
 * ⚠️ **`hostile` is stamped here so the SOLVER path cannot reach a different
 * answer than the deterministic one.** `resolveNearestHostile` below applies
 * `alignmentsAreAllied` and skips allies; the Z3 adapter ranks `visibleActors` and
 * had no faction concept at all, so a run routed through the solver kept
 * closing on its own allies after DS.2 fixed the other path. Sending the ruling
 * rather than the raw alignments keeps ONE allegiance authority: an adapter that
 * compared alignments itself would be free to disagree with this function — and
 * would have to re-derive the fail-safe in `alignmentsAreAllied`, which is exactly
 * the kind of quietly divergent second rule (F10) this codebase has removed
 * once already.
 *
 * The self alignment is read from the observation, the same source
 * `resolveNearestHostile` reads, so the two paths agree by construction rather
 * than by coincidence. `hostile` is always present and always a boolean:
 * unknown alignments resolve to `true`, never to a missing field, because a consumer
 * defaulting an absent flag has to guess and half of them would guess "allied".
 *
 * `hostile` is allegiance alone, so a barrier carries it too and may be cast at when it is in the
 * way; `nearestHostile` and `resolveNearestHostile` both leave out inert structures (#830) and pickups (#1158).
 */
function decisionActorRecord(actor) {
  return projectRuntimeDecisionActor(actor);
}

function resolveVisibleActors(view, actorId) {
  const actors = Array.isArray(view?.actors) ? view.actors : [];
  const selfAlignment = actors.find(entry => entry?.id === actorId)?.alignment;
  return actors.filter(entry => entry?.id && entry.id !== actorId).map(entry => ({
    ...decisionActorRecord(entry),
    hostile: !["defeated", "exited"].includes(entry.lifecycle)
      && !alignmentsAreAllied(selfAlignment, entry.alignment),
  }));
}

function extractMotivationGoals(configuredActor) {
  const motivations = configuredActor?.motivations || configuredActor?.traits?.motivations;
  if (!Array.isArray(motivations)) return [];
  const goals = [];
  for (const entry of motivations) {
    if (!entry || typeof entry !== "object") continue;
    if (!entry.goal || typeof entry.goal !== "object") continue;
    const goal = { kind: entry.kind };
    if (typeof entry.goal.type === "string") goal.type = entry.goal.type;
    if (typeof entry.goal.objective === "string") goal.objective = entry.goal.objective;
    if (entry.goal.params && typeof entry.goal.params === "object") {
      goal.params = { ...entry.goal.params };
    }
    goals.push(goal);
  }
  return goals;
}

function buildRuntimeDecisionObjectives({ configuredActor, visibleActors, exit }) {
  const objectives = {};
  const alignment = typeof configuredActor?.alignment === "string" && configuredActor.alignment.trim()
    ? configuredActor.alignment.trim()
    : null;
  if (alignment) {
    objectives.alignment = alignment;
  }
  const seeksExit = Boolean(exit) && actorCanExit(configuredActor);
  if (visibleActors.length > 0) {
    objectives.primary = "resolve_visible_contacts";
    objectives.visibleContactCount = visibleActors.length;
  } else if (seeksExit) {
    objectives.primary = "advance_to_exit";
  }
  if (seeksExit) {
    objectives.exit = { ...exit };
  }
  const goals = extractMotivationGoals(configuredActor);
  if (goals.length > 0) {
    objectives.goals = goals;
  }
  return Object.keys(objectives).length > 0 ? objectives : undefined;
}

function candidateSignature(kind, params) {
  const normalizedKind = typeof kind === "string" && kind.trim()
    ? kind.trim().toLowerCase()
    : "custom";
  return `${normalizedKind}:${JSON.stringify(isObject(params) ? params : {})}`;
}


function nearestHostile(position, visibleActors, self) {
  if (!position) return null;
  let nearest = null;
  let distance = Infinity;
  for (const actor of visibleActors) {
    // #830: furniture is not something to close on; it may still be cast at when it is in the way. Nor is a pickup (#1158).
    if (actor?.hostile !== true || !actor.position || isInertStructure(actor) || isPickupFor(self, actor)) continue;
    const nextDistance = chebyshevDistance(position, actor.position);
    if (Number.isFinite(nextDistance) && nextDistance < distance) {
      nearest = actor;
      distance = nextDistance;
    }
  }
  return nearest ? { actor: nearest, distance } : null;
}

function candidateEndPosition(action, actorPosition) {
  return action?.kind === "move" && isObject(action?.params?.target)
    ? action.params.target
    : actorPosition;
}

function targetFinishRank(target) {
  const health = target?.vitals?.health;
  if (!isObject(health) || !Number.isFinite(health.current)
    || !Number.isFinite(health.max) || health.max <= 0) return 0;
  const rank = 10000 - Math.floor((10000 * health.current) / health.max);
  return Number.isFinite(rank) ? rank : 0;
}

function isOpaqueCell(position, tileKinds, baseTiles) {
  if (!position) return false;
  if (Array.isArray(tileKinds)) return tileKinds[position.y]?.[position.x] === 1;
  const cell = Array.isArray(baseTiles) ? String(baseTiles[position.y] || "")[position.x] : null;
  return cell === "#" || cell === "B";
}

/**
 * How many of the eight neighbours are opaque, 0-8.
 *
 * Stage B: this used to be a boolean. A tile with one wall beside it and a tile wedged in
 * a corner with five scored identically, so an actor that "prefers cover" could not tell
 * good cover from technical cover and had no reason to prefer the corner. Counting is the
 * smallest change that makes the preference mean what its name says.
 */
function coverCount(position, tileKinds, baseTiles) {
  if (!position) return 0;
  return DEFAULT_DELTAS.reduce((total, { dx, dy }) => total + (isOpaqueCell(
    { x: position.x + dx, y: position.y + dy },
    tileKinds,
    baseTiles,
  ) ? 1 : 0), 0);
}

function reserveRatio(current, max) {
  if (!Number.isFinite(current) || !Number.isFinite(max) || max <= 0) return 0;
  const rank = Math.floor((1000 * current) / max);
  return Number.isFinite(rank) ? rank : 0;
}

function castReserveRank(action, actorRecord) {
  if (action?.kind !== "cast_affinity") return { rank: 0, source: "not_cast" };
  const mana = actorRecord?.vitals?.mana;
  return { rank: reserveRatio(mana?.current, mana?.max), source: "actor_mana" };
}

/**
 * The hostile a cast aimed at a tile (#413) would strike: the first living actor this one sees on
 * the line core sends it along (#461). It stands where the cast was aimed, for the reach core checks.
 */
function hostileStruckAtTile(action, origin, visibleActors) {
  const tile = action?.kind === "cast_affinity" ? action.params?.target : null;
  if (!tile) return null;
  for (const { cell } of lineOfSightSteps(origin, tile)) {
    const here = visibleActors.filter((entry) => !["defeated", "exited"].includes(entry.lifecycle) && entry.position
      && chebyshevDistance(cell, entry.position) === 0);
    if (here.length > 0) return here[0].hostile === true ? { ...here[0], position: tile } : null;
  }
  return null;
}

function actionCanReachTarget(action, origin, target, actorRecord) {
  const distance = chebyshevDistance(origin, target?.position);
  if (!Number.isFinite(distance)) return false;
  if (action?.kind !== "cast_affinity") return false;
  const named = action.params?.affinityKey;
  const pair = named === undefined ? castableSlots(actorRecord)[0]
    : equippedSlots(actorRecord).find(entry => `${entry.kind}:${entry.expression}` === named);
  return actorRecord?.capabilities?.canCast !== false
    && Boolean(pair && ["push", "pull"].includes(pair.expression) && distance <= pair.stacks);
}

/** The equipped push of a restoring kind this action names, or undefined. */
const namedHeal = (action, actorRecord) => castableSlots(actorRecord)
  .find((entry) => `${entry.kind}:${entry.expression}` === action.params?.affinityKey && restoresTarget(entry));

/** Whether this cast is a restoring push that reaches an actor on its own side. */
function castHealsAlly(action, origin, actorRecord, visibleActors) {
  const ally = visibleActors.find((entry) => entry?.id === action.params?.targetId && entry.hostile === false);
  return Boolean(ally && namedHeal(action, actorRecord) && actionCanReachTarget(action, origin, ally, actorRecord));
}

/** The holding a take names, or undefined when its source is not in sight. */
const holdingNamed = ({ targetId, holdingId }, actors) => actors.find((other) => other?.id === targetId)?.holdings
  ?.find((holding) => holding.id === holdingId);

/** Whether taking a holding costs a vital (#1121). */
const costsAVital = (holding) => holding?.vitals?.some((grant) => grant.delta < 0) ?? false;

/** Whether a holding would do this actor any good: an affinity, a higher maximum or regeneration, or a vital it lacks. */
function holdingIsOfUse(holding, actorRecord) {
  if (costsAVital(holding)) return false;
  if (holding?.kind === "affinity") return true;
  return (holding?.vitals ?? []).some(({ key, delta, regen }) => {
    const pool = actorRecord?.vitals?.[key];
    return Boolean(pool) && (regen > 0 || (delta > 0 && (holding.permanenceMode !== "consumable" || pool.current < pool.max)));
  });
}

/**
 * #1115 (Darren, 2026-12-24): whether an actor on the move stops for this take. Only one that can leave
 * by the exit does; a warden loots when it has nothing else to do. The holding must be of use, and no
 * hostile that fights may be in reach: next to the actor, or as far as the actor's own attack goes.
 * Nor does one a field is wounding (`wounded`, asked by the caller).
 */
function takeIsWorthATurn(action, origin, actorRecord, visibleActors) {
  if (!actorCanExit(actorRecord) || !holdingIsOfUse(holdingNamed(action.params ?? {}, visibleActors), actorRecord)) return false;
  const reach = Math.max(1, ...castableSlots(actorRecord).filter((slot) => !restoresTarget(slot)).map((slot) => slot.stacks));
  return !visibleActors.some((entry) => entry?.hostile === true && !entry.remembered
    && (entry.motivations ?? []).length > 0 && chebyshevDistance(origin, entry.position) <= reach);
}

/**
 * Whether this equip readies an attack on a hostile already in its reach: drawing a weapon from the
 * pack, or setting a slot's range to the target (#830). It closes on the hostile as a step towards it
 * does, so it is ranked as one; ranked with waiting, it lost to every step to the exit.
 */
function equipReachesHostile(action, origin, actorRecord, visibleActors) {
  if (!actorRecord || actorRecord.capabilities?.canCast === false) return false;
  const nearest = nearestHostile(origin, visibleActors.filter((entry) => entry.remembered !== true), actorRecord);
  const slot = castableSlots(recordAfterEquip(actorRecord, action.params))
    .find((entry) => `${entry.kind}:${entry.expression}` === action.params?.affinityKey);
  return Boolean(nearest && slot && !restoresTarget(slot) && nearest.distance <= slot.stacks);
}

/**
 * The record's equipped affinity entries, in equip order (the first is the active key), at
 * the stacks they run at: a slot run below what is held reaches and costs that level (#230).
 */
function equippedSlots(actorRecord) {
  const affinities = Array.isArray(actorRecord?.affinities) ? actorRecord.affinities : [];
  const running = actorRecord?.equippedAffinityStacks ?? {};
  const runningIntensity = actorRecord?.equippedAffinityIntensity ?? {};
  return equippedActorAffinityKeys(actorRecord).flatMap((key) => {
    const wanted = String(key).trim().toLowerCase();
    const entry = affinities.find((pair) =>
      `${String(pair?.kind).trim().toLowerCase()}:${String(pair?.expression).trim().toLowerCase()}` === wanted);
    if (!entry) return [];
    return [{ ...entry,
      ...(Number.isInteger(running[key]) ? { stacks: running[key] } : {}),
      ...(Number.isInteger(runningIntensity[key]) ? { intensity: runningIntensity[key] } : {}) }];
  });
}

/** Equipped push/pull slots in equip order; core casts the first unless a cast names one. */
/** A push of a restoring kind gives its target the primary vital back (core's affinity table). */
function restoresTarget(entry) {
  return String(entry?.expression).trim().toLowerCase() === "push"
    && affinityTableRow(String(entry?.kind).trim().toLowerCase())?.outward === "restore";
}

/**
 * #1100 (Darren, 2026-12-24): whether this slot is a restoring kind's pull (growth, fortify, light) that would
 * take nothing now. It fills its caster, so it takes nothing while that pool is full (#537). The exception is
 * a cast whose own price makes room for the next one: paid after the effect from the very pool it fills, and
 * more than a turn gives back. Only light fills mana, so only its pull can be that.
 */
function takesNothingNow(actorRecord, entry, castManaBase) {
  return fillsFullPool(actorRecord, entry) && !paysForRoom(actorRecord, entry, castManaBase);
}

function fillsFullPool(actorRecord, entry) {
  const row = affinityTableRow(String(entry?.kind).trim().toLowerCase());
  if (String(entry?.expression).trim().toLowerCase() !== "pull" || row?.outward !== "restore") return false;
  const pool = actorRecord?.vitals?.[row.primaryVital];
  return !pool || pool.current >= pool.max;
}

function paysForRoom(actorRecord, entry, castManaBase) {
  const base = castManaBase?.[`${entry.kind}:${entry.expression}`];
  const held = (actorRecord?.affinities ?? []).find((pair) => pair.kind === entry.kind && pair.expression === entry.expression);
  // #971: a grant with its own charge pays from that, not from the caster's mana.
  if (affinityTableRow(entry.kind)?.primaryVital !== "mana" || !Number.isFinite(base) || Number.isFinite(held?.mana)) return false;
  return actorCastManaPrice(base, entry.stacks ?? 1, entry.intensity ?? 1) > (actorRecord?.vitals?.mana?.regen ?? 0);
}

/** Whether this push or pull, cast at a hostile now, is worth casting. */
const attacksNow = (actorRecord, entry, castManaBase) => !restoresTarget(entry) && !takesNothingNow(actorRecord, entry, castManaBase);

function castableSlots(actorRecord) {
  return equippedSlots(actorRecord).filter((entry) =>
    ["push", "pull"].includes(String(entry.expression).trim().toLowerCase()));
}

/** The record as core's equip would leave it: a free slot, the named one, or the oldest replaced. */
function recordAfterEquip(actorRecord, params) {
  const next = structuredClone(actorRecord);
  if (!equipActorAffinity(next, params.affinityKey, params.replaceKey, params.stacks, params.intensity)) {
    return { ...actorRecord, activeAffinityKey: params.affinityKey };
  }
  return next;
}

function fieldUtilityRanks({ endPosition, affinityFields, affinityContributions, actorRecord, action }) {
  const receiver = action?.kind === "equip_affinity" && actorRecord
    ? recordAfterEquip(actorRecord, action.params) : actorRecord;
  const fields = Array.isArray(affinityContributions) && receiver
    ? projectActorEquipmentFields({ ...receiver, position: endPosition }, endPosition, affinityContributions)
    : (Array.isArray(affinityFields) ? affinityFields : []).filter(field =>
    field.position?.x === endPosition?.x && field.position?.y === endPosition?.y);
  const changes = fields.length && receiver
    ? previewActorFieldChanges(receiver, fields) : [];
  const effectsByVital = new Map();
  for (const { vital, delta } of changes) {
    const code = Number(Object.keys(VITAL_KEYS_BY_CODE).find(key => VITAL_KEYS_BY_CODE[key] === vital));
    effectsByVital.set(code, (effectsByVital.get(code) || 0) + delta);
  }
  const effects = [...effectsByVital.entries()].sort(([left], [right]) => left - right)
    .map(([vital, effect]) => ({ vital, effect }));
  return {
    safety: -changes.reduce((sum, change) => sum + Math.max(0, -change.delta), 0),
    benefit: changes.reduce((sum, change) => sum + Math.max(0, change.delta), 0),
    effects,
  };
}

/**
 * The no-motivation-profile branch: an actor whose motivation kind core does not recognize.
 * Kept because removing it would silently drop those actors out of ranking entirely.
 *
 * ⚠️ ITS `intentClass` NOW USES `ACTOR_INTENT_CLASS`, NOT ITS OWN 100/80/50/20/10 SCALE
 * (contract v5). Two scales under one member name was harmless while nothing read the value —
 * adapters only stable-sort the tuple lexicographically, and both scales rank their own branch
 * identically. It stopped being harmless the moment the Moderator began ORDERING ACTORS by
 * rank[0]: a legacy attacker (100) and a motivated waiter (100) would have tied, and a legacy
 * attacker would have resolved after a motivated actor's mere movement (200). A value only has
 * to be internally consistent until someone compares it ACROSS producers.
 *
 * The remap is strictly monotonic (100→500, 80→400, 50→300, 20→200, 10→100, 0→0), so which
 * candidate this branch selects is unchanged — proved by `actor-decision-objective`'s legacy
 * rows, which assert the selected candidate rather than the raw score.
 */
function buildCompatibilityDecisionRows({ actor, actorRecord, visibleActors, candidateActions, exit, affinityFields, affinityContributions }) {
  const visiblePositions = visibleActors
    .filter((entry) => entry?.hostile !== false && entry?.position)
    .map((entry) => entry.position);
  const exitTarget = actorCanExit(actorRecord) && actorCanExit(actor) ? exit : null;
  return candidateActions.map((candidate, index) => {
    const action = candidate.action;
    const endPosition = candidateEndPosition(action, actor.position);
    let score = ACTOR_INTENT_CLASS.NONE;
    let ruleId = "no_match";
    if (action?.kind === "cast_affinity" && actionCanReachTarget(action, actor.position,
      visibleActors.find((entry) => entry?.id === action?.params?.targetId), actorRecord)) {
      score = ACTOR_INTENT_CLASS.IN_RANGE_COMBAT;
      ruleId = "cast_affinity";
    } else if (action?.kind === "move" && visiblePositions.some((target) => {
      const before = chebyshevDistance(actor.position, target);
      const after = chebyshevDistance(endPosition, target);
      return Number.isFinite(before) && Number.isFinite(after) && after < before;
    })) {
      score = ACTOR_INTENT_CLASS.HOSTILE_PROGRESS;
      ruleId = "move_toward_hostile";
    } else if (action?.kind === "move" && exitTarget) {
      const before = chebyshevDistance(actor.position, exitTarget);
      const after = chebyshevDistance(endPosition, exitTarget);
      if (Number.isFinite(before) && Number.isFinite(after) && after < before) {
        score = ACTOR_INTENT_CLASS.EXIT_PROGRESS;
        ruleId = "move_toward_exit";
      } else if (Number.isFinite(before) && Number.isFinite(after) && after > before) {
        score = ACTOR_INTENT_CLASS.MOBILE_RETREAT;
        ruleId = "move_retreat";
      } else {
        score = ACTOR_INTENT_CLASS.MOBILE_LATERAL;
        ruleId = "move_lateral";
      }
    } else if (action?.kind === "move") {
      // No exit to measure against, so nothing distinguishes lateral from retreat.
      score = ACTOR_INTENT_CLASS.MOBILE_LATERAL;
      ruleId = "move_lateral";
    } else if (action?.kind === "wait") {
      score = ACTOR_INTENT_CLASS.WAIT;
      ruleId = "wait";
    }
    const field = fieldUtilityRanks({ endPosition, affinityFields, affinityContributions, actorRecord, action });
    return {
      candidateActionId: candidate.id,
      rank: [score, 0, 0, 0, field.safety, field.benefit, 0, 0, -index],
      features: {
        actionKind: action?.kind,
        compatibilityRule: ruleId,
        endPosition: endPosition ? { ...endPosition } : null,
        fieldEffectsByVital: field.effects,
        fieldSafety: field.safety,
        fieldBenefit: field.benefit,
      },
      rationaleTags: [
        `legacy_${ruleId}`,
        ...(field.safety < 0 ? ["field_harm"] : []),
        ...(field.benefit > 0 ? ["field_benefit"] : []),
      ],
    };
  });
}

function compareDecisionRanks(left, right) {
  const slot = left.findIndex((value, index) => value !== right[index]);
  return slot < 0 ? 0 : left[slot] - right[slot];
}

function buildActorDecisionObjective({ motivationProfiles, ...inputs }) {
  const profiles = Array.isArray(motivationProfiles) && motivationProfiles.length > 0
    ? motivationProfiles
    : [inputs.motivationProfile];
  const objectives = profiles.map((motivationProfile) => buildProfileDecisionObjective({
    ...inputs, motivationProfile,
  }));
  const objective = objectives[0];
  if (!objective) return undefined;
  return {
    ...objective,
    candidates: objective.candidates.map((row, index) => {
      let best = row;
      for (const alternative of objectives.slice(1)) {
        const candidate = alternative?.candidates[index];
        if (!candidate) continue;
        if (compareDecisionRanks(candidate.rank, best.rank) > 0) best = candidate;
      }
      return best;
    }),
  };
}

function buildProfileDecisionObjective({
  actor,
  actorRecord,
  motivationProfile,
  visibleActors,
  affinityFields,
  affinityContributions,
  candidateActions,
  proposals,
  exit,
  tileKinds,
  baseTiles,
  goalProposals = [],
}) {
  if (!motivationProfile) {
    const rows = buildCompatibilityDecisionRows({
      actor,
      actorRecord,
      visibleActors,
      candidateActions,
      exit,
      affinityFields,
      affinityContributions,
    });
    if (new Set(rows.map((entry) => entry.candidateActionId)).size !== rows.length) return undefined;
    return {
      contract: ACTOR_DECISION_OBJECTIVE_CONTRACT,
      order: [...ACTOR_DECISION_OBJECTIVE_ORDER],
      candidates: rows,
    };
  }
  const signaturesOf = (list) => new Set((Array.isArray(list) ? list : [])
    .filter(isObject)
    .map((proposal) => candidateSignature(proposal.kind, isObject(proposal.params) ? proposal.params : proposal)));
  const proposalSignatures = signaturesOf(proposals);
  const goalSignatures = signaturesOf(goalProposals);
  const flags = Array.isArray(motivationProfile.flags) ? motivationProfile.flags : [];
  const beforeHostile = nearestHostile(actor.position, visibleActors, actorRecord);
  const wounded = Boolean(actorRecord) && candidateActions.some(({ action }) => action?.kind === "take")
    && harmOfCell(actor.position, { record: actorRecord, affinityFields, affinityContributions }).wound > 0;
  const rows = candidateActions.map((candidate, index) => {
    const action = candidate.action;
    const endPosition = candidateEndPosition(action, actor.position);
    const afterHostile = nearestHostile(endPosition, visibleActors, actorRecord);
    const explicitTargetId = typeof action?.params?.targetId === "string" ? action.params.targetId : null;
    const explicitTarget = explicitTargetId
      ? visibleActors.find((entry) => entry?.id === explicitTargetId && entry.hostile === true)
      : null;
    const actorProposal = proposalSignatures.has(candidateSignature(action?.kind, action?.params));
    const reading = { action, actorPosition: actor.position, actorRecord, motivationProfile, visibleActors, exit, wounded };
    const { intentClass, intentTag } = classifyActorIntent(reading);
    // #1114: an equip that readies a cast is aimed at the hostile it reaches, as a step towards one is.
    const target = explicitTarget || (action?.kind === "move" || intentTag === "readies_cast" ? afterHostile?.actor : null);
    // Raw counts, not scaled: each is its own lexicographic member now, so nothing can
    // swamp anything. An actor without the flag scores 0 and is simply indifferent.
    const coverRank = flags.includes("PrefersCover")
      ? coverCount(endPosition, tileKinds, baseTiles)
      : 0;
    const stealthRank = flags.includes("PrefersStealth") && beforeHostile && afterHostile
      ? afterHostile.distance - beforeHostile.distance
      : 0;
    const field = fieldUtilityRanks({ endPosition, affinityFields, affinityContributions, actorRecord, action });
    const reserve = castReserveRank(action, actorRecord);
    const rationaleTags = [intentTag];
    if (actorProposal) rationaleTags.push("actor_proposal");
    if (coverRank) rationaleTags.push("prefers_cover");
    if (stealthRank) rationaleTags.push("prefers_stealth");
    if (field.safety < 0) rationaleTags.push("field_harm");
    if (field.benefit > 0) rationaleTags.push("field_benefit");
    if (action?.kind === "cast_affinity") rationaleTags.push(`${reserve.source}_reserve`);
    return {
      candidateActionId: candidate.id,
      rank: [
        intentClass,
        targetFinishRank(target),
        coverRank,
        stealthRank,
        field.safety,
        field.benefit,
        reserve.rank,
        actorProposal ? 1 : 0,
        -index,
      ],
      features: {
        actionKind: action?.kind,
        actorProposal,
        endPosition: endPosition ? { ...endPosition } : null,
        targetId: target?.id || null,
        mobilityTier: motivationProfile.mobilityTier,
        combatTier: motivationProfile.combatTier,
        cognitionTier: motivationProfile.cognitionTier,
        reasoningClass: motivationProfile.reasoningClass,
        reasoningClassName: motivationProfile.reasoningClassName,
        flags: [...flags],
        beforeMinHostileDistance: beforeHostile?.distance ?? null,
        afterMinHostileDistance: afterHostile?.distance ?? null,
        fieldEffectsByVital: field.effects,
        fieldSafety: field.safety,
        fieldBenefit: field.benefit,
        castReserveSource: reserve.source,
        ...(goalSignatures.has(candidateSignature(action?.kind, action?.params)) ? { directedIntent: classifyActorIntent({ ...reading, directed: true }) } : {}),
      },
      rationaleTags,
    };
  });
  if (new Set(rows.map((entry) => entry.candidateActionId)).size !== rows.length) return undefined;
  return {
    contract: ACTOR_DECISION_OBJECTIVE_CONTRACT,
    order: [...ACTOR_DECISION_OBJECTIVE_ORDER],
    candidates: rows,
  };
}

function buildRuntimeDecisionConstraints({ actorRecord }) {
  const vitals = isObject(actorRecord?.vitals) ? actorRecord.vitals : null;
  if (!vitals) {
    return undefined;
  }
  const constraints = {};
  ["health", "mana", "stamina", "durability"].forEach((key) => {
    if (isObject(vitals[key])) {
      constraints[key] = {
        current: Number.isFinite(vitals[key].current) ? vitals[key].current : 0,
        max: Number.isFinite(vitals[key].max) ? vitals[key].max : 0,
      };
    }
  });
  return Object.keys(constraints).length > 0 ? constraints : undefined;
}

function resolveRuntimeDecisionConfig({ payload, actorId, view, observation }) {
  const configuredActor = resolveConfiguredActor(payload, actorId);
  const actorRecord = resolveActorRecord(view, actorId, observation);
  const actorTraits = isObject(configuredActor?.traits) ? configuredActor.traits : {};
  const runtimeDecisioning = payload?.runtimeDecisioning;
  const payloadDecisioning = runtimeDecisioning === true ? { enabled: true } : isObject(runtimeDecisioning) ? runtimeDecisioning : {};
  const configuredPolicy = isObject(configuredActor?.providerPolicy)
    ? configuredActor.providerPolicy
    : isObject(actorTraits.providerPolicy)
      ? actorTraits.providerPolicy
      : {};
  const mode = payloadDecisioning.mode
    || configuredActor?.decisionMode
    || actorTraits.decisionMode
    || configuredActor?.decisionProvider
    || actorTraits.decisionProvider
    || configuredPolicy.mode
    || configuredPolicy.preferred;
  const preferred = payloadDecisioning.preferred
    || configuredActor?.decisionProvider
    || actorTraits.decisionProvider
    || configuredPolicy.preferred;
  const enabled = payloadDecisioning.enabled === true
    || configuredActor?.runtimeDecisioning === true
    || actorTraits.runtimeDecisioning === true
    || Boolean(mode)
    || Boolean(preferred);
  if (!enabled) {
    return null;
  }
  const providerPolicy = resolveRuntimeDecisionProviderPolicy({
    ...configuredPolicy,
    ...(isObject(payloadDecisioning.providerPolicy) ? payloadDecisioning.providerPolicy : {}),
    ...(mode ? { mode } : {}),
    ...(preferred ? { preferred } : {}),
    ...(payloadDecisioning.liveLlmMode ? { liveLlmMode: payloadDecisioning.liveLlmMode } : {}),
    ...(payloadDecisioning.model ? { model: payloadDecisioning.model } : {}),
    ...(payloadDecisioning.baseUrl ? { baseUrl: payloadDecisioning.baseUrl } : {}),
    ...(payloadDecisioning.format ? { format: payloadDecisioning.format } : {}),
    ...(isObject(payloadDecisioning.options) ? { options: payloadDecisioning.options } : {}),
  });
  return {
    actorRecord,
    configuredActor,
    providerPolicy,
    liveLlmRuntime: allowsLiveLlmRuntime(providerPolicy),
    targetAdapter: payloadDecisioning.targetAdapter
      || payload?.targetAdapter
      || (providerPolicy.preferred === "llm" ? "ollama" : undefined),
  };
}

function buildArtifactRef(artifact) {
  if (!artifact || typeof artifact !== "object") {
    return undefined;
  }
  if (!artifact.schema || !artifact.schemaVersion || !artifact.meta?.id) {
    return undefined;
  }
  return {
    id: artifact.meta.id,
    schema: artifact.schema,
    schemaVersion: artifact.schemaVersion,
  };
}

function buildRuntimeDecisionSolverRequest({ envelope, payload, actorId, tick, clock }) {
  const requestId = `solver_runtime_decision_${actorId || "actor"}_${tick}`;
  const providerPolicy = resolveRuntimeDecisionProviderPolicy(envelope?.providerPolicy);
  const request = {
    schema: SOLVER_REQUEST_SCHEMA,
    schemaVersion: 1,
    meta: {
      id: requestId,
      runId: payload?.runId || "run_runtime_decision",
      createdAt: clock(),
      producedBy: "actor",
    },
    problem: {
      language: "custom",
      data: envelope,
    },
    options: {
      engine: providerPolicy.preferred === "llm" ? "custom" : SOLVER_ENGINE,
      params: {
        contract: RUNTIME_DECISION_CONTRACT,
        decisionKind: envelope.decisionKind,
        actorId,
        provider: providerPolicy.preferred,
      },
    },
  };
  const intentRef = buildArtifactRef(payload?.intentEnvelope) || payload?.intentRef;
  const planRef = buildArtifactRef(payload?.planArtifact) || payload?.planRef;
  const simConfigRef = buildArtifactRef(payload?.simConfig);
  if (intentRef) request.intentRef = intentRef;
  if (planRef) request.planRef = planRef;
  if (simConfigRef) request.simConfigRef = simConfigRef;
  return request;
}

function buildRuntimeDecisionEffect({ payload, observation, view, actorId, tick, baseTiles, exit, rememberedContact = null, goalProposals = [], retreats = false, keepNear = null }) {
  const decisionConfig = resolveRuntimeDecisionConfig({ payload, actorId, view, observation });
  if (!decisionConfig) {
    return null;
  }
  const actor = resolveActor(view, actorId, observation);
  const actorRecord = decisionConfig.actorRecord || resolveActorRecord(view, actorId, observation);
  if (!actor || !actorRecord) {
    return null;
  }
  const tileKinds = resolveTileKinds(view, payload);
  const proposals = Array.isArray(payload?.proposals) ? payload.proposals : [];
  const candidateActions = buildRuntimeDecisionCandidateActions({
    actor,
    actorId,
    tick,
    proposals,
    tileKinds,
    baseTiles,
    goalGiven: goalProposals.length > 0,
    ownStepsOnly: retreats || wayOutIsHeld({ position: actor.position, exit, tileKinds, baseTiles }),
    keepNear,
  });
  if (candidateActions.length === 0) {
    return null;
  }
  const visibleActors = resolveVisibleActors(view, actorId);
  const affinityFields = Array.isArray(observation?.affinityFields) ? observation.affinityFields : [];
  const motivationProfile = buildMotivationProfile(view, actorId, payload);
  const baseObjectives = buildRuntimeDecisionObjectives({
    configuredActor: decisionConfig.configuredActor,
    visibleActors,
    exit,
  });
  const actorDecision = buildActorDecisionObjective({
    actor,
    actorRecord,
    motivationProfile,
    motivationProfiles: resolveActorMotivationKinds(view, actorId, payload)
      .map((kind) => buildMotivationProfile(view, actorId, payload, kind))
      .filter(Boolean),
    // #516 — a sighting ranks the decision as a seen hostile would; the envelope's
    // `visibleActors` stays what the actor sees.
    visibleActors: withRememberedContact(visibleActors, rememberedContact),
    affinityFields,
    affinityContributions: observation?.affinityContributions,
    candidateActions,
    proposals,
    exit,
    tileKinds,
    baseTiles,
    goalProposals,
  });
  const objectives = actorDecision
    ? { ...(baseObjectives || {}), actorDecision }
    : baseObjectives;
  const envelope = buildRuntimeDecisionEnvelope({
    decisionKind: "next_move",
    phase: "decide",
    tick,
    actor: { ...decisionActorRecord(actorRecord), id: actorId, motivationProfile },
    visibleActors,
    candidateActions,
    objectives,
    constraints: buildRuntimeDecisionConstraints({ actorRecord }),
    providerPolicy: decisionConfig.providerPolicy,
  });
  const solverEffect = buildSolverRequestEffect({
    solverRequest: buildRuntimeDecisionSolverRequest({
      envelope,
      payload,
      actorId,
      tick,
      // PX.3: no wall-clock fallback. advance() spreads the persona's own
      // requireClock-validated clock into this payload, so the old `||` default was
      // unreachable — and it stamped the solver request's createdAt, which crosses
      // the adapter boundary.
      clock: requireClock(payload?.clock, "actor"),
    }),
    intentRef: payload?.intentRef,
    planRef: payload?.planRef,
    personaRef: "actor",
    targetAdapter: decisionConfig.targetAdapter,
  });
  if (!solverEffect) {
    return null;
  }
  return {
    envelope,
    solverEffect,
  };
}





/**
 * PATROLLING: a clockwise circuit of the actor's own room.
 *
 * Before this, `patrolling` had no branch at all. Core's profile table gives it mobility
 * 2 — the highest tier — and combat 0, so it cleared the holds-position guard, matched no
 * combat branch, and fell through to `buildMoveProposal`: shortest path to the level
 * exit. Every patrolling actor walked to the one exit tile alongside everybody else. In a
 * measured 100-tick run that produced 579 `ActorCollision` rejections and three wardens
 * that never moved (#169). The motivation named for patrolling left the fastest.
 *
 * ⚠️ STATELESS BY REQUIREMENT, NOT BY PREFERENCE. The next cell is a pure function of the
 * current cell and the room rectangle. Persona context must stay serializable and the
 * Actor carries nothing between ticks, so a patrol that remembered its next waypoint
 * would need the runner to thread that state — the problem #162 is still open on. A
 * circuit needs no memory because the ring itself encodes the order.
 */





// ── M5: Simple motivation helpers ──────────────────────────────────────────

/**
 * Read the motivation kind string from the self-actor in the observation view.
 * Returns null if not found.
 */
/**
 * Resolve the motivation.kind for the actor.
 * Checks (in order):
 *   1. observation view actors (motivation set inline, e.g. in tests)
 *   2. payload.initialState.actors (runtime path — motivation stored in config, not core)
 */
function resolveActorMotivationKind(view, actorId, payload) {
  const kinds = resolveActorMotivationKinds(view, actorId, payload);
  return kinds[0] || null;
}

/**
 * Every motivation this actor carries, primary first. Prefers the plural
 * `motivations` list when present; falls back to the singular `motivation.kind`.
 */
function resolveActorMotivationKinds(view, actorId, payload) {
  const fromView = Array.isArray(view?.actors)
    ? view.actors.find((a) => a && a.id === actorId)
    : null;
  const fromConfig = Array.isArray(payload?.initialState?.actors)
    ? payload.initialState.actors.find((a) => a && a.id === actorId)
    : null;
  const record = fromView || fromConfig;
  const list = record?.motivations;
  if (Array.isArray(list) && list.length > 0) {
    const kinds = [];
    const seen = new Set();
    for (const entry of list) {
      const kind = typeof entry === "string" ? entry : entry?.kind;
      if (typeof kind !== "string" || !kind) continue;
      if (seen.has(kind)) continue;
      seen.add(kind);
      kinds.push(kind);
    }
    if (kinds.length > 0) return kinds;
  }
  const single = fromView?.motivation?.kind || fromConfig?.motivation?.kind || null;
  return single ? [single] : [];
}

/** Whether an actor has a motivation of its own: not an object, and not only someone else's to drive. */
function isSelfDirected(view, actorId, payload) {
  return resolveActorMotivationKinds(view, actorId, payload).some((kind) => kind !== "user_controlled" && kind !== "ai_controlled");
}

function resolveActorMotivationParams(view, actorId, payload, kind) {
  const fromView = Array.isArray(view?.actors)
    ? view.actors.find((a) => a && a.id === actorId)
    : null;
  const fromConfig = Array.isArray(payload?.initialState?.actors)
    ? payload.initialState.actors.find((a) => a && a.id === actorId)
    : null;
  const record = fromView || fromConfig;
  const list = record?.motivations;
  if (Array.isArray(list)) {
    for (const entry of list) {
      if (entry && typeof entry === "object" && entry.kind === kind) {
        return {
          pattern: entry.pattern || null,
          flags: entry.flags,
          goal: entry.goal,
        };
      }
    }
  }
  if (record?.motivation?.kind === kind) {
    return {
      pattern: record.motivation.pattern || null,
      flags: record.motivation.flags,
      goal: record.motivation.goal,
    };
  }
  return null;
}

/**
/**
 * Find the nearest HOSTILE actor by Chebyshev distance, skipping allies.
 * Returns { actor, distance } or null if no hostile actor exists.
 *
 * Before DS.2 this took "any actor other than self", which was not merely
 * imprecise — it was wrong: with two delvers on the board, delver A closed on
 * and attacked delver B whenever B was nearer than a warden.
 *
 * #830: a structure that only stands there (`isInertStructure`) is not a hostile either, as #731
 * settled for strategies. Barriers and empty-handed resources carry the dungeon's alignment and
 * levels are unlit, so the furniture beside an attacker was the one "hostile" it saw.
 */
const chebyshev = (from, to) => Math.max(Math.abs(to.x - from.x), Math.abs(to.y - from.y));

/** A structure that cannot move and carries no affinity to harm with: a barrier or an empty-handed resource. */
function isInertStructure(other) {
  if (other?.capabilities?.canMove !== false) return false;
  if (other.capabilities.blocksMovement) return true;
  return !(Array.isArray(other.affinities) && other.affinities.length > 0);
}

/**
 * #1158: something `self` takes from instead of attacking: what cannot move, holds something and is open to it
 * (core's take rule, #435), emptied or not. It is a target all the same while a field it keeps lit harms.
 */
function isPickupFor(self, other) {
  return Boolean(self?.capabilities?.canTake) && other?.lifecycle === "alive" && other.capabilities?.canMove === false
    && (other.holdings ?? []).length > 0 && actorHoldingsClaimableBy(self, other)
    && !projectActorFieldsAt([other], other.position).some((field) => affinityRole(field.kind, field.expression) === "attack");
}

/** Every threat in sight as `{ actor, distance }`, nearest first; ties keep the observation's order. */
function resolveThreats(view, actorId) {
  if (!view?.actors || !Array.isArray(view.actors)) return [];
  const selfActor = view.actors.find((a) => a && a.id === actorId);
  if (!selfActor?.position) return [];
  return view.actors
    .filter((other) => other && other.id !== actorId && other.position
      && !["defeated", "exited"].includes(other.lifecycle)
      && !alignmentsAreAllied(selfActor.alignment, other.alignment)
      && !isInertStructure(other) && !isPickupFor(selfActor, other))
    .map((other) => ({ actor: other, distance: chebyshev(selfActor.position, other.position) }))
    .sort((left, right) => left.distance - right.distance);
}

/** Those it has not given up (#1168). */
function threatsLeft(view, actorId, payload) {
  return resolveThreats(view, actorId).filter(({ actor }) => !payload?.givenUp?.includes(actor.id));
}

function resolveNearestHostile(view, actorId) {
  return resolveThreats(view, actorId)[0] ?? null;
}

/**
 * Motivation-aware proposal builder. Routes to an affinity cast or hostile
 * pursuit before falling back to the existing exit pathfinding. There is no
 * conventional attack: harm is an equipped push or pull (range = stacks).
 *
 * Rules (from M1 contract):
 *   attacking  + hostile in cast range  → cast_affinity
 *   attacking  + out of range           → move toward hostile
 *   defending  + hostile in cast range  → cast_affinity
 *   defending  + out of range           → wait (no action)
 *   stationary                     → wait (no action)
 *   any        + no hostile        → existing exit pathfinding
 */
// ── M3: Random motivation helpers ──────────────────────────────────────────
//
// Deterministic, seed-derived pseudo-random selection — never Math.random(),
// never a clock read. The RNG is a pure function of (seed, actorId, tick):
// same inputs always produce the same output, independent of instance or
// call history, satisfying both the "identical seed -> identical trajectory"
// and "no shared mutable RNG state" requirements.


/** Deterministic 32-bit hash of a seed/actorId/tick tuple (no Math.random, no clock). */

/** Pure deterministic RNG value in [0, 1) derived from seed + actorId + tick + salt. */



/**
 * Random motivation: choose among legal adjacent walkable, unoccupied tiles
 * using a deterministic seed-derived RNG. If the first choice is blocked,
 * bounce to another legal candidate (deterministically re-ordered, not
 * re-rolled with fresh entropy). If no legal adjacent tile exists, wait.
 *
 * `payload.reservedTargets` (array of {x,y}) carries move targets already
 * claimed by other actors earlier in the same DECIDE phase — the runtime
 * advances the actor persona once per actor per tick (see
 * packages/runtime/src/runner/runtime-fsm.mjs), so without this, two
 * actors evaluated in the same tick could both choose an identical
 * currently-unoccupied tile before core state is updated at APPLY time.
 */
/**
 * AM.6 — choose an affinity this actor can actually land on `hostile`, if any.
 *
 * Deterministic: affinities are compared in a stable order (kind, then
 * expression) and the first that can reach wins, so two Actors given the same
 * observation propose the same cast.
 *
 * Reach mirrors core exactly (rules/affinity-damage.ts):
 *   push / pull  single target, Chebyshev distance <= stacks
 *   emit / draw  diffuse; the caller iterates an area, so a directed cast at a
 *                specific target is only proposed when already adjacent
 * Proposing something core would refuse would show up as an accepted action that
 * changed nothing, which is the class of lie AM.1 exists to prevent.
 */
/**
 * AM.9 — does this motivation hold position?
 *
 * Answered from core's profile table rather than a name list here. `random`,
 * `exploring`, `patrolling`, `attacking`, `stealthy` and `friendly` carry a
 * mobility tier above 0; the rest hold position. An unknown name is treated as
 * mobile, which preserves the previous default for anything outside the
 * vocabulary rather than silently freezing it.
 */
function motivationHoldsPosition(motivationKind) {
  if (typeof motivationKind !== "string" || !motivationKind.trim()) return false;
  const code = MOTIVATION_KIND_CODES[motivationKind.trim().toLowerCase()];
  if (!Number.isFinite(code)) return false;
  return getMotivationMobilityTier(code) === 0;
}

/**
 * #1110 — whether a mobility motivation already says where this actor goes. `exploring` goes to the
 * exit, as the postures do on their own, so it leaves them their walk.
 */
function mobilityPlacesActor(kinds) {
  return kinds.some((kind) => kind !== "exploring" && MOTIVATION_FAMILIES.mobility.includes(kind));
}

/**
 * #1098 — whether this actor roams its own room: one that can move but not leave, so the walk to the exit
 * that `exploring` and the postures share leads it nowhere, and that no mobility motivation places.
 */
function roamsItsRoom(kinds, record) {
  return record?.capabilities?.canMove !== false && !actorCanExit(record) && !mobilityPlacesActor(kinds)
    && kinds.some((kind) => ["exploring", "stealthy", "friendly"].includes(kind));
}

/** #1098 — how long a stealthy warden stays clear of where it last saw a hostile before it goes on. */
const STEALTHY_WARY_TURNS = 8;

/** AM.9 — combat tier: none=0, attacking=1, defending=2. */
function motivationHasCombatRole(motivationKind) {
  if (typeof motivationKind !== "string" || !motivationKind.trim()) return false;
  const code = MOTIVATION_KIND_CODES[motivationKind.trim().toLowerCase()];
  if (!Number.isFinite(code)) return false;
  return getMotivationCombatTier(code) > 0;
}

/** #516 — combat tier 1 (attacking): an actor that closes on what it fights. */
function motivationPursues(motivationKind) {
  if (typeof motivationKind !== "string" || !motivationKind.trim()) return false;
  const code = MOTIVATION_KIND_CODES[motivationKind.trim().toLowerCase()];
  if (!Number.isFinite(code)) return false;
  return getMotivationCombatTier(code) === 1;
}

/**
 * #1099 — where a `friendly` actor last saw its nearest ally, `{ targetId, position, tick }`, or null.
 * `lost` once that ally is out of sight. `stays` when it is found again on the very tile it was lost
 * on: it is not following, so its friend does not step out of its sight again while it stands there.
 * Coming back in sight of the tile and seeing no ally forgets it, as does seeing that ally fall.
 * #1157: with `exploring` it looks once for each ally it loses, for ALLY_LOOK_TURNS at most. `looked` names
 * those, for the rest of the level; one lost again is let go. A warden, which only roams, has no such end.
 */
const ALLY_LOOK_TURNS = 20;
function resolveAllyEntry({ entry, observationView, observation, actorId, payload, tick }) {
  const self = resolveActorRecord(observationView, actorId, observation);
  const kinds = resolveActorMotivationKinds(observationView, actorId, payload);
  if (!self?.position || self.capabilities?.canMove === false || !kinds.includes("friendly") || mobilityPlacesActor(kinds)) return null;
  const [ally] = sideOf(observationView, actorId).allies;
  const explores = kinds.includes("exploring") && actorCanExit(self);
  const looked = entry?.looked ?? [];
  const known = looked.length > 0 ? { looked } : {};
  const forgotten = looked.length > 0 ? known : null;
  if (ally) {
    const { x, y } = ally.actor.position;
    const stays = entry?.targetId === ally.actor.id && (entry.lost || entry.stays) && entry.position.x === x && entry.position.y === y;
    return { targetId: ally.actor.id, position: { x, y }, tick: Number.isFinite(tick) ? tick : null, ...(stays ? { stays: true } : {}), ...known };
  }
  if (!entry?.position || chebyshevDistance(self.position, entry.position) <= 1
    || observationView?.actors?.some((other) => other?.id === entry.targetId)) return forgotten;
  const lost = { targetId: entry.targetId, position: entry.position, tick: entry.tick, lost: true };
  if (!explores) return { ...lost, ...known };
  // `lost` already set: the look is under way.
  if (entry.lost ? tick - entry.tick > ALLY_LOOK_TURNS : looked.includes(entry.targetId)) return forgotten;
  return { ...lost, looked: entry.lost ? looked : [...looked, entry.targetId] };
}

/**
 * #516 — where an actor that pursues last saw a hostile. Levels are unlit, so without light an
 * actor sees only what is adjacent, and a push or pull of two or more tiles (#482) takes the
 * target out of sight. The nearest hostile in sight replaces the sighting; coming back in sight
 * of that tile and seeing no one forgets it, as a follower does with its ally (strategy
 * `follow`). An actor that does not pursue, or cannot move, keeps none. Returns the entry to
 * keep, or null.
 */
function resolveContactEntry({ entry, observationView, observation, actorId, payload, tick }) {
  const self = resolveActorRecord(observationView, actorId, observation);
  const kinds = resolveActorMotivationKinds(observationView, actorId, payload);
  const pursues = kinds.some(motivationPursues);
  // #1098: a stealthy warden roaming its room keeps one too, to stay out of that hostile's sight.
  const avoids = kinds.includes("stealthy") && roamsItsRoom(kinds, self);
  if (!self?.position || self.capabilities?.canMove === false || (!pursues && !avoids)) return null;
  const hostile = resolveNearestHostile(observationView, actorId);
  if (hostile) {
    const { x, y } = hostile.actor.position;
    return { targetId: hostile.actor.id, position: { x, y }, tick: Number.isFinite(tick) ? tick : null,
      from: { x: self.position.x, y: self.position.y } };
  }
  if (!pursues && entry && !(tick - entry.tick < STEALTHY_WARY_TURNS)) return null;
  // #1102: a target its own cast felled is not pursued, though the body may lie out of sight.
  if (entry && (payload?.dealtCasts ?? []).some((dealt) => dealt.targetId === entry.targetId && dealt.defeated)) return null;
  const knocked = entry && knockedOutOfSight({ entry, self, observationView, payload, simConfig: payload?.simConfig, actorId, tick });
  if (knocked) return { targetId: entry.targetId, position: knocked, tick };
  // Next to the sighting it sees that tile again; an actor it remembers that is in sight and
  // not hostile now (defeated, gone) is no longer pursued either.
  if (!entry?.position || chebyshevDistance(self.position, entry.position) <= 1) return null;
  if ((observationView?.actors ?? []).some((other) => other?.id === entry.targetId)) return null;
  return entry;
}

/**
 * #1102 — an attacker's own push or pull often moves its target past its sight, one tile in an unlit level.
 * When the actor it saw last turn is gone from sight and its own cast struck it then, it knows
 * which way and how far that cast sends what it hits, so that is where it looks. Null otherwise.
 */
function knockedOutOfSight({ entry, self, observationView, payload, simConfig, actorId, tick }) {
  if (!entry.from || !Number.isFinite(tick) || entry.tick !== tick - 1) return null;
  const cast = (payload?.dealtCasts ?? []).find((dealt) => dealt.targetId === entry.targetId && dealt.took !== false);
  const slot = cast && equippedSlots(self).find((pair) => pair.kind === cast.kind && pair.expression === cast.expression);
  if (!slot) return null;
  const landed = knockedTo({ caster: entry.from, struck: entry.position, slot, view: observationView, actorId,
    baseTiles: resolveBaseTiles(payload, observationView, simConfig) });
  return landed.x === entry.position.x && landed.y === entry.position.y ? null : landed;
}

/**
 * #516 — a sighting as the decision ranks it: a hostile at the remembered tile, with nothing
 * else known (no vitals), so a step towards it is hostile progress. Never a cast target: the
 * Actor only casts at what it sees.
 */
function withRememberedContact(visibleActors, contact) {
  if (!contact?.position || visibleActors.some((entry) => entry?.id === contact.targetId)) return visibleActors;
  return [...visibleActors, { id: contact.targetId, position: { ...contact.position }, hostile: true, remembered: true }];
}

/**
 * #516 — can the actor pay for this move? As with casts (#367): the price is the authored
 * cardinal cost (`simConfig.actionCosts.movementStamina`, set by the Configurator) on core's own
 * rule, diagonal, sprint and soak included. Without an authored cost or a stamina reading there
 * is nothing to check against, so the route alone decides, as before.
 */
function canAffordMove(proposal, actorRecord, movementStamina) {
  if (proposal?.kind !== "move" || !proposal.params?.target || !actorRecord?.position) return true;
  const cardinal = movementStamina?.[actorRecord.id];
  const stamina = actorRecord.vitals?.stamina?.current;
  if (!Number.isFinite(cardinal) || !Number.isFinite(stamina)) return true;
  return stamina >= computeActorMoveStaminaCost(actorRecord.position, proposal.params.target, proposal.params.via,
    cardinal, Boolean(actorRecord.soaked));
}

/**
 * #367 — can the actor pay for this slot's cast? The price is the authored base
 * (`simConfig.actionCosts.castManaBase`, set by the Configurator) on core's curve,
 * the same one core charges. Without an authored base there is nothing to check
 * against, so reach alone decides, as before.
 */
function canAffordCast(actorRecord, entry, castManaBase) {
  const key = `${String(entry.kind).trim().toLowerCase()}:${String(entry.expression).trim().toLowerCase()}`;
  const base = castManaBase?.[key];
  if (!Number.isFinite(base)) return true;
  const stacks = Number.isInteger(entry.stacks) && entry.stacks > 0 ? entry.stacks : 1;
  // #344: the price scales with intensity too; an entry without one reads as 1.
  const intensity = Number.isInteger(entry.intensity) && entry.intensity > 0 ? entry.intensity : 1;
  // #971: a grant with its own charge pays from it.
  const held = (actorRecord?.affinities ?? []).find((pair) => `${pair.kind}:${pair.expression}` === key);
  const available = Number.isFinite(held?.mana) ? held.mana : (actorRecord?.vitals?.mana?.current ?? 0);
  return available >= actorCastManaPrice(base, stacks, intensity);
}

function buildAffinityCastProposal({ actor, actorRecord, hostile, castManaBase, skip = [], prefer = [] }) {
  if (actorRecord?.capabilities?.canCast === false) return null;
  const slots = castableSlots(actorRecord);
  if (slots.length === 0) return null;

  const distance = Number.isFinite(hostile?.distance)
    ? hostile.distance
    : Math.max(
      Math.abs((hostile?.actor?.position?.x ?? 0) - actor.position.x),
      Math.abs((hostile?.actor?.position?.y ?? 0) - actor.position.y),
    );

  // The first equipped push/pull that reaches; named only when core would not pick it. A
  // restoring push (it heals what it hits) is never aimed at a hostile (seed-11 playtest,
  // 2026-10-29: a warden kept healing the delver with a looted growth push).
  // #758: a slot this actor saw do nothing to this target (`skip`, its learned keys) is passed over.
  const keyOf = (entry) => `${String(entry.kind).trim().toLowerCase()}:${String(entry.expression).trim().toLowerCase()}`;
  // #564: a slot of a kind in `prefer` (the counter of what the actor has read of the target) goes first.
  const ordered = prefer.length === 0 ? slots
    : [...slots.filter((entry) => prefer.includes(String(entry.kind).trim().toLowerCase())),
      ...slots.filter((entry) => !prefer.includes(String(entry.kind).trim().toLowerCase()))];
  const reaching = ordered.find((entry) => distance <= (Number.isInteger(entry.stacks) && entry.stacks > 0 ? entry.stacks : 1)
    && attacksNow(actorRecord, entry, castManaBase) && !skip.includes(keyOf(entry)) && canAffordCast(actorRecord, entry, castManaBase));
  if (!reaching) return null;
  if (reaching === slots[0]) return { kind: "cast_affinity", params: { targetId: hostile.actor.id } };
  return { kind: "cast_affinity", params: { targetId: hostile.actor.id, affinityKey: keyOf(reaching) } };
}


/**
 * #830: with a hostile in the reach it holds but no slot it can cast at it now, an actor sets its
 * first harmful push or pull to the hostile's distance. Range prices a cast by r(r+1)/2 and adds
 * nothing to the hit, so an attacker beside its target otherwise waits dozens of turns for mana to
 * pay for reach it does not use. Intensity stays. Setting it takes the turn, so when the next turn's
 * mana pays for the level it runs at, it waits for that instead; and it sets a longer range only when
 * that mana pays for it, so a target stepping in and out does not have it setting ranges for ever.
 * Null when no slot qualifies.
 */
function buildCastRangeProposal({ actorRecord, distance, castManaBase, skip = [] }) {
  if (actorRecord?.capabilities?.canCast === false || !actorRecord?.capabilities?.canEquip || !(distance >= 1)) return null;
  for (const slot of castableSlots(actorRecord)) {
    const key = `${slot.kind}:${slot.expression}`;
    const base = castManaBase?.[key];
    const held = actorRecord.affinities.find((pair) => `${pair.kind}:${pair.expression}` === key);
    if (!Number.isFinite(base) || !attacksNow(actorRecord, slot, castManaBase) || skip.includes(key)
      || distance > held.stacks || distance === slot.stacks) continue;
    const pool = castPool(actorRecord, held);
    const intensity = Number.isInteger(slot.intensity) ? slot.intensity : 1;
    const nextTurn = Math.min(pool?.max ?? 0, (pool?.current ?? 0) + (pool?.regen ?? 0));
    const price = actorCastManaPrice(base, distance, intensity);
    if (distance > slot.stacks ? nextTurn < price
      : !canEverCast(actorRecord, slot, distance, castManaBase) || nextTurn >= actorCastManaPrice(base, slot.stacks, intensity)) continue;
    return { kind: "equip_affinity", params: { affinityKey: key, stacks: distance, intensity } };
  }
  return null;
}

/** #830: the keys of the slots this actor saw take nothing from `targetId` lately. */
const spentSlots = (spentCasts, targetId) => Object.keys(spentCasts?.[targetId] ?? {});

/** The equipped pushes and pulls this actor can harm a hostile with: none of a kind that restores what it hits. */
function weapons(actorRecord) {
  if (actorRecord?.capabilities?.canCast === false) return [];
  return castableSlots(actorRecord).filter((slot) => !restoresTarget(slot));
}

/** Those it has not seen take nothing from `targetId` lately. */
function weaponsLeft(actorRecord, targetId, spentCasts, castManaBase) {
  const spent = spentSlots(spentCasts, targetId);
  return weapons(actorRecord).filter((slot) => !spent.includes(`${slot.kind}:${slot.expression}`) && !takesNothingNow(actorRecord, slot, castManaBase));
}

/** What pays for a cast of the held pair: its own charge when it has one (#971), else the actor's mana. */
function castPool(actorRecord, held) {
  return Number.isFinite(held?.mana) ? { current: held.mana, max: held.manaMax, regen: held.manaRegen } : actorRecord?.vitals?.mana;
}

/** Whether waiting can pay for a cast of `slot` at `distance`: the reach is held, and its pool can hold the price. */
function canEverCast(actorRecord, slot, distance, castManaBase) {
  const key = `${slot.kind}:${slot.expression}`;
  const held = (actorRecord?.affinities ?? []).find((pair) => `${pair.kind}:${pair.expression}` === key) ?? slot;
  if (distance > (held.stacks ?? 1)) return false;
  const base = castManaBase?.[key];
  if (!Number.isFinite(base)) return true;
  const pool = castPool(actorRecord, held);
  // Where the actor may set a slot's range it pays for the distance alone, else for the level it runs at.
  const reach = actorRecord.capabilities?.canEquip ? distance : Math.max(distance, slot.stacks ?? 1);
  const price = actorCastManaPrice(base, reach, Number.isInteger(slot.intensity) ? slot.intensity : 1);
  return canEverPay(pool, price);
}

/** What a push of `slot` would give `ally` of the vital it restores, by core's receiver rules (#831, #900). */
function healGain(slot, ally) {
  const amount = actorAffinityMagnitude("push", Number.isInteger(slot.intensity) ? slot.intensity : 1);
  return receiverUnabsorbedAmount(ally, slot, amount - receiverAbsorbedAmount(ally, slot, amount));
}

/**
 * The turn that brings a heal to an ally `distance` away, or null. Every push shoves what it hits, but
 * never past the caster's range (#482). So the push is set to the ally's distance first, as an
 * attacker's is (#830): that leaves the ally where it stands and costs less mana. Having just set it
 * (`justSet`), the healer casts if it reaches at all, so an ally stepping in and out is still healed.
 */
function healAction({ actorRecord, slot, targetId, distance, justSet, castManaBase }) {
  const affinityKey = `${slot.kind}:push`;
  const held = actorRecord.affinities.find((pair) => `${pair.kind}:${pair.expression}` === affinityKey);
  const affords = (stacks) => canAffordCast(actorRecord, { ...slot, stacks }, castManaBase);
  const canSetRange = actorRecord.capabilities?.canEquip === true && distance >= 1 && distance !== slot.stacks
    && distance <= held.stacks && affords(distance);
  const reaches = distance <= slot.stacks && affords(slot.stacks);
  if (reaches && (justSet || !canSetRange)) return { kind: "cast_affinity", params: { targetId, affinityKey } };
  return canSetRange ? { kind: "equip_affinity", params: { affinityKey, stacks: distance, intensity: slot.intensity ?? 1 } } : null;
}

/**
 * #1117 (Darren, 2026-12-24): the turn to spend on healing an ally, or null. An ally is hurt when it
 * can use all that the push would give it, so no mana goes on topping up a scratch; the one with the
 * smallest share of that vital left comes first, then the nearest. An ally's vitals are its own side's
 * to know. The line must be free: core gives a cast to the first living actor on it, a trap included.
 * Only actors with motivations are healed, never a barrier or a trap that shares the side.
 */
function buildHealProposal({ actorRecord, view, castManaBase, justSet = false }) {
  if (actorRecord?.lifecycle !== "alive" || !actorRecord.position || actorRecord.capabilities?.canCast === false) return null;
  const living = (view?.actors ?? []).filter((other) => other?.position && other.lifecycle === "alive" && other.id !== actorRecord.id);
  const lineIsFree = (ally) => !lineOfSightSteps(actorRecord.position, ally.position).slice(0, -1).some(({ cell }) =>
    living.some((other) => other.position.x === cell.x && other.position.y === cell.y));
  const allies = living.filter((other) => (other.motivations ?? []).length > 0
    && alignmentsAreAllied(actorRecord.alignment, other.alignment) && lineIsFree(other));
  const options = castableSlots(actorRecord).filter(restoresTarget).flatMap((slot) => allies.flatMap((ally) => {
    const pool = ally.vitals?.[affinityTableRow(slot.kind).primaryVital];
    const gain = healGain(slot, ally);
    if (!(pool?.max > 0) || !(gain > 0) || pool.max - pool.current < Math.min(pool.max, gain)) return [];
    const distance = chebyshev(actorRecord.position, ally.position);
    const action = healAction({ actorRecord, slot, targetId: ally.id, distance, justSet, castManaBase });
    return action ? [{ action, targetId: ally.id, share: pool.current / pool.max, distance }] : [];
  }));
  options.sort((a, b) => a.share - b.share || a.distance - b.distance || (a.targetId < b.targetId ? -1 : a.targetId > b.targetId ? 1 : 0));
  return options[0]?.action ?? null;
}

/** #830: how many turns an actor passes over a cast it saw take nothing before it tries it again. */
const SPENT_CAST_TURNS = 8;

/** #1168 — how many casts in a row that wear a target down no further than before end an attacker's fight with it. */
const STALEMATE_CASTS = 6;

/**
 * #1168 — what an attacker knows of each target it has struck: `low`, the least health and durability it has seen
 * it with, and `casts`, how many of its own have landed since without the target sinking below that. A cast that
 * only drains another vital is not counted: it spills into the defeat vital once that pool is empty.
 */
function learnStalemates(known, { view, dealt }) {
  const learned = {};
  const casts = (Array.isArray(dealt) ? dealt : []).filter((cast) => cast.harmed || cast.took === false);
  for (const id of new Set([...Object.keys(known ?? {}), ...casts.map((cast) => cast.targetId)])) {
    const target = (view?.actors ?? []).find((other) => other?.id === id);
    if ((target && target.lifecycle !== "alive") || (dealt ?? []).some((cast) => cast.targetId === id && cast.defeated)) continue;
    const left = target?.vitals ? (target.vitals.health?.current ?? 0) + (target.vitals.durability?.current ?? 0) : null;
    const { low = null, casts: before = 0 } = known?.[id] ?? {};
    const lower = left !== null && (low === null || left < low);
    learned[id] = { low: lower ? left : low, casts: lower ? 0 : before + casts.filter((cast) => cast.targetId === id).length };
  }
  return learned;
}

/**
 * #1168 (Darren, 2026-12-29) — the targets an attacker has given up: both heal each exchange away, so it walks
 * on. Only one that can leave the level does; for the others there is nowhere to go. It takes the fight up
 * again when it sees the target weaker than ever.
 */
function givenUpTargets(stalemates, { record, kinds }) {
  if (!actorCanExit(record) || !kinds.some(motivationPursues)) return [];
  return Object.keys(stalemates ?? {}).filter((id) => stalemates[id].casts >= STALEMATE_CASTS);
}

/**
 * #830: the casts this actor saw take nothing at all from a target (a same-kind slot cancelled
 * them, say), as `{ targetId: { "kind:expression": tick } }`. A cast that takes any vital clears
 * its slot, and an entry lapses after SPENT_CAST_TURNS: what cancelled it may have been unequipped.
 * `primer` is the pull cast last turn only to make room in a full pool (#1100): it was bound to take nothing.
 */
function learnSpentCasts(known, dealt, tick, primer = null) {
  const now = Number.isFinite(tick) ? tick : 0;
  const learned = {};
  for (const [targetId, slots] of Object.entries(known ?? {})) {
    const kept = Object.entries(slots).filter(([, at]) => now - at < SPENT_CAST_TURNS);
    if (kept.length > 0) learned[targetId] = Object.fromEntries(kept);
  }
  for (const cast of Array.isArray(dealt) ? dealt : []) {
    if (primer === `${cast.kind}:${cast.expression}` && cast.took === false) continue;
    const { [`${cast.kind}:${cast.expression}`]: _, ...others } = learned[cast.targetId] ?? {};
    const slots = cast.took !== false ? others : { ...others, [`${cast.kind}:${cast.expression}`]: now };
    if (Object.keys(slots).length > 0) learned[cast.targetId] = slots;
    else delete learned[cast.targetId];
  }
  return learned;
}

/**
 * #478: a take refused last turn (the holding went to another taker) works through the source's
 * holdings from the other end this turn. Two takers beside one source otherwise propose the same
 * first holding every turn, and the one that resolves second is refused turn after turn; takers
 * often cannot see each other, so the refusal is what the Actor knows. The winner keeps id order
 * from the front, the refused one keeps taking from the back, and they meet only at the last holding.
 */
/** Which end of the holdings this turn's takes start from: last turn's, flipped if refused. */
function takesFromBack(entry, receiverId, view, tick) {
  if (!entry?.take || !Number.isFinite(tick) || entry.tick !== tick - 1) return false;
  const source = (Array.isArray(view?.actors) ? view.actors : []).find(actor => actor.id === entry.take.targetId);
  const holding = (Array.isArray(source?.holdings) ? source.holdings : []).find(item => item.id === entry.take.holdingId);
  const refused = Boolean(holding && holding.claimedBy !== null && holding.claimedBy !== receiverId);
  return refused ? !entry.take.fromBack : Boolean(entry.take.fromBack);
}

function buildTakingProposals(receiver, view, { lastTurn = null, tick, bait = [] } = {}) {
  if (receiver?.lifecycle !== "alive" || !receiver.capabilities?.canTake) return [];
  const order = takesFromBack(lastTurn, receiver.id, view, tick) ? -1 : 1;
  const byId = (left, right) => order * (left.id < right.id ? -1 : left.id > right.id ? 1 : 0);
  const sources = (Array.isArray(view?.actors) ? view.actors : [])
    // Core's take rule (#406, #435, AK-7): open enemy corpses and intact resources; not allies'.
    // #1097: nor what an ambush seated it to guard.
    .filter(source => source.id !== receiver.id && !bait.includes(source.id)
      && chebyshevDistance(receiver.position, source.position) <= 1
      && actorHoldingsOpen(source) && actorHoldingsClaimableBy(receiver, source))
    .sort(byId);
  return sources.flatMap(source => (Array.isArray(source.holdings) ? source.holdings : [])
    .filter(holding => holding.claimedBy === null)
    .sort(byId)
    .map(holding => ({ kind: "take", params: { targetId: source.id, holdingId: holding.id } })));
}

function buildEquipmentProposals(actorRecord, observation, view, payload, spentCasts = {}) {
  if (actorRecord?.lifecycle !== "alive" || !actorRecord.capabilities?.canEquip
    || !Array.isArray(observation?.affinityContributions)) return [];
  const evaluation = { endPosition: actorRecord.position, actorRecord,
    affinityFields: observation.affinityFields, affinityContributions: observation.affinityContributions };
  const hostile = threatsLeft(view, actorRecord.id, payload)[0] ?? null;
  const profiles = resolveActorMotivationKinds(view, actorRecord.id, payload)
    .map(kind => buildMotivationProfile(view, actorRecord.id, payload, kind)).filter(Boolean);
  // #564: the kinds that counter what it has read of this hostile now (the same decision point the
  // cast uses); a loadout whose cast lands one of them ranks above one that does not.
  const prefer = hostile ? counterKinds({ kinds: (payload?.readings?.[hostile.actor.id] ?? []).map((item) => String(item.kind)) }) : [];
  const castFor = (receiver) => hostile && buildAffinityCastProposal({ actor: receiver, actorRecord: receiver, hostile,
    castManaBase: payload?.simConfig?.actionCosts?.castManaBase, prefer,
    // A weapon it saw take nothing from this hostile (#830) is not worth drawing on it.
    skip: Object.keys(spentCasts[hostile.actor.id] ?? {}) });
  const counters = (receiver) => {
    if (prefer.length === 0) return 0;
    const cast = castFor(receiver);
    if (!cast) return 0;
    const key = cast.params?.affinityKey ?? equippedActorAffinityKeys(receiver)[0];
    return prefer.includes(String(key).split(":")[0]) ? 1 : 0;
  };
  const readiness = (receiver) => {
    const cast = castFor(receiver);
    if (!cast) return ACTOR_INTENT_CLASS.WAIT;
    return Math.max(ACTOR_INTENT_CLASS.WAIT, ...profiles.map(motivationProfile => classifyActorIntent({
      action: cast, actorPosition: receiver.position, actorRecord: receiver, motivationProfile,
      visibleActors: [{ ...hostile.actor, hostile: true }],
    }).intentClass));
  };
  // Same target and position: readiness, field safety and benefit are the tuple
  // members that can differ across equipment. The equip itself still takes a turn.
  const currentField = fieldUtilityRanks(evaluation);
  const current = [readiness(actorRecord), counters(actorRecord), currentField.safety, currentField.benefit];
  // A free slot is filled; with full slots the oldest makes way, so the
  // comparison against the current loadout already prices what would be lost.
  const equipped = equippedActorAffinityKeys(actorRecord);
  return actorRecord.affinities.flatMap(pair => {
    const affinityKey = `${pair.kind}:${pair.expression}`;
    if (equipped.includes(affinityKey)) return [];
    const action = { kind: "equip_affinity", params: { affinityKey } };
    const alternative = fieldUtilityRanks({ ...evaluation, action });
    return compareDecisionRanks([readiness(recordAfterEquip(actorRecord, action.params)), counters(recordAfterEquip(actorRecord, action.params)),
      alternative.safety, alternative.benefit], current) > 0
      ? [action] : [];
  });
}

/**
 * #1109 — whether this actor is on its way out by its own motivations: it may leave, no mobility
 * motivation puts it elsewhere, nobody drives it, and it is not after a hostile.
 */
function headsForExit({ record, kinds, threatened }) {
  return Boolean(record?.position) && record.lifecycle === "alive" && record.capabilities?.canMove !== false && actorCanExit(record)
    && kinds.length > 0 && !kinds.some((kind) => kind === "user_controlled" || kind === "ai_controlled")
    && !mobilityPlacesActor(kinds) && !(threatened && kinds.some(motivationPursues))
    && !kinds.every((kind) => motivationHoldsPosition(kind));
}

/** #1109 — how many turns an actor keeps a harmful cell in mind that it no longer sees, and how far off. */
const HARM_MEMORY_TURNS = 20;
const HARM_MEMORY_REACH = 8;

/** The harmful cells worth keeping for next turn: those near the actor. It sees again what is lit further off. */
function harmToRemember(knownHarm, position) {
  return Object.fromEntries(Object.entries(knownHarm ?? {}).filter(([key]) => {
    const [x, y] = key.split(",").map(Number);
    return chebyshevDistance(position, { x, y }) <= HARM_MEMORY_REACH;
  }));
}

/** What the fields on `cell` would do to `record` this turn: all it loses, and what its defeat vital loses. */
function harmOfCell(cell, { record, affinityFields, affinityContributions }) {
  const code = Number(Object.keys(VITAL_KEYS_BY_CODE).find((key) => VITAL_KEYS_BY_CODE[key] === record.defeatVital));
  const { safety, effects } = fieldUtilityRanks({ endPosition: cell, actorRecord: record, affinityFields, affinityContributions });
  return { harm: -safety, wound: Math.max(0, -(effects.find((entry) => entry.vital === code)?.effect ?? 0)) };
}

/**
 * #1109: what each cell this actor sees or remembers does to it, as `{ "x,y": { harm, wound, tick } }`
 * (`harmOfCell`). An unlit actor sees only the cells beside it, so a route planned from what it sees now
 * would forget the field it is walking round. A cell beside it that no longer harms it is dropped at once.
 */
function learnHarm(known, { record, observation, tick }) {
  const next = {};
  for (const [key, entry] of Object.entries(known ?? {})) {
    const [x, y] = key.split(",").map(Number);
    if (tick - entry.tick <= HARM_MEMORY_TURNS && chebyshevDistance(record.position, { x, y }) > 1) next[key] = entry;
  }
  // Sorted by cell once: a lit level shows an actor thousands of field cells.
  const cells = new Map();
  const collect = (fields, list) => {
    for (const field of Array.isArray(fields) ? fields : []) {
      if (!field?.position) continue;
      const key = `${field.position.x},${field.position.y}`;
      if (!cells.has(key)) cells.set(key, { position: field.position, affinityFields: [], affinityContributions: [] });
      cells.get(key)[list].push(field);
    }
  };
  collect(observation?.affinityFields, "affinityFields");
  collect(observation?.affinityContributions, "affinityContributions");
  const hasContributions = Array.isArray(observation?.affinityContributions);
  // An outward restoring field, such as light, only ever adds to a vital.
  const restores = (field) => field.expression !== "draw" && affinityTableRow(field.kind)?.outward === "restore";
  for (const [key, { position, affinityFields, affinityContributions }] of cells) {
    if ((hasContributions ? affinityContributions : affinityFields).every(restores)) {
      delete next[key];
      continue;
    }
    const { harm, wound } = harmOfCell(position, { record, affinityFields,
      affinityContributions: hasContributions ? affinityContributions : undefined });
    if (harm > 0) next[key] = { harm, wound, tick };
    else delete next[key];
  }
  return next;
}

/**
 * #1109: whether an actor that got out of a lethal field is still resting, as `{ value }` (its defeat
 * vital last turn, null until it stands clear) or null. It rests until that vital is full or has not
 * risen since last turn, so one with no regen does not rest at all. Only what wounds that vital
 * counts: a field that drains mana does not disturb a rest.
 */
function restAfterField(rest, { record, here }) {
  const defeat = record.vitals?.[record.defeatVital];
  if (!defeat || !(defeat.max > 0)) return null;
  if (here.lethal) return { value: null };
  if (!rest || defeat.current >= defeat.max) return null;
  if (here.wound > 0) return { value: null };
  if (rest.value !== null && defeat.current <= rest.value) return null;
  return { value: defeat.current };
}

/** What the fields on the actor's own cell do to it this turn, and whether that is lethal (#622). */
function harmWhereItStands({ record, observation }) {
  const defeat = record.vitals?.[record.defeatVital];
  const here = harmOfCell(record.position, { record, affinityFields: observation?.affinityFields,
    affinityContributions: observation?.affinityContributions });
  return { ...here, lethal: here.wound > 0 && defeat?.max > 0
    && actorConditionBand(defeat.current - here.wound, defeat.max) === "near_defeat" };
}

/**
 * #1109: a resting actor's proposals. Where nothing wounds it, it steps into no cell that would.
 * Still in a wounding field, it steps to the neighbouring cell that wounds it least, when one is better.
 */
function restProposals(proposals, { record, here, knownHarm, view, payload, baseTiles }) {
  const woundOf = (cell) => knownHarm?.[`${cell.x},${cell.y}`]?.wound ?? 0;
  if (here.lethal) return proposals;
  if (here.wound > 0) {
    const tileKinds = resolveTileKinds(view, payload);
    const better = buildAdjacentMoveProposals({ actor: record, tileKinds, baseTiles })
      .filter(({ params }) => woundOf(params.target) < here.wound && !isOccupied(params.target, view, record.id)
        && isDiagonalStepAllowed(record.position, params.target, tileKinds, baseTiles))
      .sort((a, b) => woundOf(a.params.target) - woundOf(b.params.target));
    return better.length > 0 ? [better[0]] : proposals;
  }
  const kept = proposals.filter((proposal) => proposal?.kind !== "move" || !proposal.params?.target || !woundOf(proposal.params.target));
  return kept.length > 0 ? kept : [{ kind: "wait" }];
}

/**
 * #622 (Darren, 2026-11-01): an actor steps out of a lethal field instead of casting at its
 * emitter. A cell is lethal when the fields there, this turn, would harm the actor's defeat
 * vital and leave it near defeat (core's condition band: 25% of max or less). Standing in one,
 * the actor's proposals give way to the step to the best neighbouring cell: one that is not
 * lethal, else the least harmful, and only if it beats staying. Out of one, it proposes no move
 * into one, so it does not walk back in after the hostile it left. Reads only the fields the
 * actor observes, through the same field preview the ranking's `fieldSafety` uses.
 */
function guardLethalFields(proposals, { record, observation, view, payload, simConfig }) {
  const defeat = record?.vitals?.[record?.defeatVital];
  if (!record?.position || record.lifecycle !== "alive" || !defeat || !(defeat.max > 0)) return proposals;
  const defeatCode = Number(Object.keys(VITAL_KEYS_BY_CODE).find((code) => VITAL_KEYS_BY_CODE[code] === record.defeatVital));
  const outcome = (cell) => {
    const ranks = fieldUtilityRanks({ endPosition: cell, actorRecord: record,
      affinityFields: observation?.affinityFields, affinityContributions: observation?.affinityContributions });
    const effect = ranks.effects.find((entry) => entry.vital === defeatCode)?.effect ?? 0;
    return { safety: ranks.safety,
      lethal: effect < 0 && actorConditionBand(defeat.current + effect, defeat.max) === "near_defeat" };
  };
  const here = outcome(record.position);
  if (!here.lethal) {
    const kept = proposals.filter((proposal) => proposal?.kind !== "move" || !proposal.params?.target
      || !outcome(proposal.params.target).lethal);
    return kept.length > 0 || proposals.length === 0 ? kept : [{ kind: "wait" }];
  }
  if (record.capabilities?.canMove === false) return proposals;
  const tileKinds = resolveTileKinds(view, payload);
  const baseTiles = resolveBaseTiles(payload, view, simConfig);
  let best = null;
  for (const delta of DEFAULT_DELTAS) {
    const cell = { x: record.position.x + delta.dx, y: record.position.y + delta.dy };
    if (!isPassable(cell, tileKinds, baseTiles) || isOccupied(cell, view, record.id)
      || !isDiagonalStepAllowed(record.position, cell, tileKinds, baseTiles)) continue;
    const next = outcome(cell);
    const better = !best || (best.lethal && !next.lethal) || (best.lethal === next.lethal && next.safety > best.safety);
    if (better) best = { cell, ...next };
  }
  if (!best || (best.lethal && best.safety <= here.safety)) return proposals;
  return [{ kind: "move", params: { target: best.cell } }];
}

function buildMotivatedProposals(args) {
  let proposals = composeMotivatedProposals(args);
  const view = resolveObservationView(args.observation);
  if (!view) return proposals;
  const record = resolveActorRecord(view, args.payload?.actorId, args.observation);
  // #1168: with no way on from whoever it has given up, it fights them after all rather than stand there.
  if (args.payload?.givenUp?.length > 0 && proposals.every(({ kind }) => kind === "wait")
    && chebyshevDistance(record?.position, findExitFromTiles(resolveBaseTiles(args.payload, view, args.simConfig))) !== 0) {
    proposals = composeMotivatedProposals({ ...args, payload: { ...args.payload, givenUp: [] } });
  }
  return guardLethalFields(proposals, { record, observation: args.observation, view, payload: args.payload,
    simConfig: args.simConfig });
}

function composeMotivatedProposals({ observation, payload, simConfig, personaSeed, rememberedContact = null, lastTurn = null, spentCasts = {}, patrolHeading, rememberedAlly = null }) {
  const view = resolveObservationView(observation);
  if (!view) return buildMoveProposal({ observation, payload, simConfig });

  const actorId = payload?.actorId;
  const actor = resolveActor(view, actorId, observation);
  if (!actor?.position) return buildMoveProposal({ observation, payload, simConfig });

  const kinds = resolveActorMotivationKinds(view, actorId, payload);
  // Each motivation contributes candidates; only the actor's capability vetoes
  // movement across the union. A stationary preference cannot erase a patrol.
  const record = resolveActorRecord(view, actorId, observation);
  const holdsPosition = record?.capabilities?.canMove === false
    || (kinds.length > 0 && kinds.every((kind) => motivationHoldsPosition(kind)));
  const hasCombatRole = kinds.some((kind) => motivationHasCombatRole(kind));

  const answer = hasCombatRole ? null : answerAttacker({ kinds, record, view, payload, simConfig, spentCasts });
  if (answer) return [answer];

  const placed = mobilityPlacesActor(kinds);
  // #1098: what stands in for the walk to the exit: the next step round its room, or nothing.
  const roam = roamsItsRoom(kinds, record) && patrolHeading
    ? buildPatrolProposals({ observation, payload, simConfig, personaSeed, heading: patrolHeading }) : null;
  const composed = [];
  const seen = new Set();
  const pushUnique = (proposals) => {
    if (!Array.isArray(proposals)) return;
    for (const proposal of proposals) {
      if (!proposal || typeof proposal !== "object") continue;
      const signature = `${proposal.kind}:${JSON.stringify(proposal.params || {})}`;
      if (seen.has(signature)) continue;
      seen.add(signature);
      composed.push(proposal);
    }
  };

  for (const kind of kinds) {
    const motivationModule = getMotivationModule(kind);
    if (!motivationModule) continue;
    const params = resolveActorMotivationParams(view, actorId, payload, kind);
    pushUnique(motivationModule.propose({
      actor,
      view,
      observation,
      payload,
      simConfig,
      personaSeed,
      params,
      rememberedAlly,
      patrolHeading,
      kinds,
      placed,
      roam: roam?.length > 0 ? roam : null,
      rememberedContact,
    }));
  }

  pushUnique(buildEquipmentProposals(record, observation, view, payload, spentCasts));
  pushUnique(buildTakingProposals(record, view, { lastTurn, tick: payload?.tick, bait: payload?.initialState?.baits?.[actorId] }));

  // Combat stays owned by the controller for now (MC.3/MC.5): collect proposals
  // into the same candidate set so the existing intentClass tuple can arbitrate
  // between an affinity cast and a patrol step.
  if (hasCombatRole) {
    pushUnique(buildCombatProposals({
      observation,
      payload,
      simConfig,
      view,
      actor,
      actorId,
      kinds,
      holdsPosition,
      rememberedContact,
      spentCasts,
    }));
  }

  const filtered = holdsPosition
    ? composed.filter((proposal) => proposal.kind !== "move")
    : composed;
  // #1110: with nothing to propose, only an actor nobody placed, or one that pursues, heads for the exit.
  if (holdsPosition || (placed && !kinds.some(motivationPursues))) return withoutStepsIntoHostiles(filtered, view, record);
  // #1116: with no step left to take to the exit, what stands there may be a barrier to break. Taking
  // and equipping are not steps, so they do not say whether one is left.
  const acts = filtered.some((proposal) => !["take", "equip_affinity"].includes(proposal.kind));
  const walk = acts ? filtered : buildMoveProposal({ observation, payload, simConfig });
  const breaking = buildWayOutProposal({ steps: walk, actorRecord: record, view, payload, simConfig, spentCasts });
  if (breaking) return [...filtered.filter((proposal) => proposal.kind !== "move"), breaking];
  return withoutStepsIntoHostiles(filtered.length > 0 ? filtered : walk, view, record);
}

/** The structures an actor knows block a cell: those in sight, and those it saw and remembers (#1104, `payload.knownBlockers`). */
function blockingStructures(view, payload, tileKinds) {
  const seen = view?.actors ?? [];
  const seenIds = new Set(seen.map((other) => other?.id));
  const known = payload?.knownBlockers ?? {};
  // Neither someone who can move nor a cell it was refused into (both kept with `until`) is a structure.
  const remembered = (payload?.initialState?.actors ?? []).filter((other) => !seenIds.has(other?.id) && other?.position
    && known[`${other.position.x},${other.position.y}`]?.id === other.id && known[`${other.position.x},${other.position.y}`].until === undefined);
  return [...seen, ...remembered].filter((other) => other?.position && isInertStructure(other) && other.capabilities.blocksMovement
    && !["defeated", "exited"].includes(other.lifecycle) && tileKinds[other.position.y]?.[other.position.x] !== 0);
}

/**
 * #1116: the structure to break to open the way to `place`, or null while there is one, or would be
 * once everyone who can move has moved on. It is next to the actor and no further from there than
 * the actor is, and never one of its own side's (a barrier its player raised, say).
 */
function structureShutting({ actorRecord, place, view, payload, tileKinds, baseTiles }) {
  const structures = blockingStructures(view, payload, tileKinds);
  const walls = baseTiles.map((row, y) => [...String(row)].map((_, x) => (isPassable({ x, y }, null, baseTiles) ? 0 : 1)));
  for (const { position } of structures) walls[position.y][position.x] = 1;
  // A raised barrier counts as wall, corners and all: `findPath` squeezes past no corner of one (#1147).
  const solid = baseTiles.map((row, y) => [...String(row)].map((cell, x) => (tileKinds[y]?.[x] === RAISED_BARRIER_TILE_KIND ? "#" : cell)).join(""));
  // `findPath` takes its goal cell as open, so a structure standing on it is asked about apart.
  if (walls[place.y]?.[place.x] === 0 && findPath(actorRecord.position, place, walls, solid)) return null;
  const stepsLeft = (from) => findPath(from, place, null, baseTiles)?.length ?? Infinity;
  const own = stepsLeft(actorRecord.position);
  return structures.filter((other) => (view?.actors ?? []).includes(other)
    && !alignmentsAreAllied(actorRecord.alignment, other.alignment)
    && chebyshev(actorRecord.position, other.position) === 1
    && isDiagonalStepAllowed(actorRecord.position, other.position, tileKinds, baseTiles))
    .map((structure) => ({ structure, left: stepsLeft(structure.position) }))
    .filter(({ left }) => left <= own).sort((a, b) => a.left - b.left)[0]?.structure ?? null;
}

/**
 * #1116 (Darren, 2026-12-24): the turn that breaks the barrier shutting the way out, or null. Only for
 * an actor that can leave and has walked as far as it can (`steps` holds no step it can take). It
 * follows the attacker's rules (#830): range set to the barrier, no cast that took nothing. A pull of
 * any kind takes a barrier down; a restoring push only mends it. A weapon in the pack is drawn first.
 */
function buildWayOutProposal({ steps, actorRecord, view, payload, simConfig, spentCasts }) {
  if (!actorRecord?.position || !actorCanExit(actorRecord) || actorRecord.capabilities?.canCast === false) return null;
  const baseTiles = resolveBaseTiles(payload, view, simConfig);
  const tileKinds = resolveTileKinds(view, payload);
  const exit = resolveExit(payload, view, baseTiles, simConfig);
  if (!exit || !Array.isArray(tileKinds) || !Array.isArray(baseTiles)) return null;
  // A route through a raised barrier (#413) is planned as open, so its step is one that cannot be taken yet.
  const takeable = ({ kind, params }) => kind !== "move" || tileKinds[params.target.y]?.[params.target.x] === 0;
  if (steps.some(takeable)) return null;
  const structure = structureShutting({ actorRecord, place: exit, view, payload, tileKinds, baseTiles });
  if (!structure) return null;
  return strikeStructure({ structure, actorRecord, spentCasts, castManaBase: simConfig?.actionCosts?.castManaBase });
}

/** The turn that strikes a structure beside the actor by the attacker's rules, a weapon in the pack drawn first, or null. */
function strikeStructure({ structure, actorRecord, castManaBase, spentCasts }) {
  const skip = Object.keys(spentCasts?.[structure.id] ?? {});
  const strike = buildAffinityCastProposal({ actor: actorRecord, actorRecord, hostile: { actor: structure, distance: 1 }, castManaBase, skip })
    ?? buildCastRangeProposal({ actorRecord, distance: 1, castManaBase, skip });
  if (strike || !actorRecord.capabilities?.canEquip || castableSlots(actorRecord).some((slot) => attacksNow(actorRecord, slot, castManaBase))) return strike;
  const packed = (actorRecord.affinities ?? []).find((pair) => isCastableExpression(pair.expression) && attacksNow(actorRecord, pair, castManaBase)
    && !skip.includes(`${pair.kind}:${pair.expression}`));
  return packed ? { kind: "equip_affinity", params: { affinityKey: `${packed.kind}:${packed.expression}` } } : null;
}

/** The pushes and pulls that could break a structure beside this actor, mana it would have to wait for included. */
function breakingSlots(record, castManaBase) {
  if (record?.capabilities?.canCast === false) return [];
  const equipped = castableSlots(record).filter((slot) => attacksNow(record, slot, castManaBase));
  const held = equipped.length > 0 || !record?.capabilities?.canEquip ? equipped
    : (record.affinities ?? []).filter((pair) => isCastableExpression(pair.expression) && attacksNow(record, pair, castManaBase));
  return held.filter((slot) => canEverCast(record, slot, 1, castManaBase));
}

/**
 * #1161: whether structures shut the way to `place`, and breaking those not on this actor's side would
 * open it. Whoever can move and stands in the way is left to move on: no barrier is broken for that.
 */
function shutByBreakable({ place, actorRecord, view, payload, tileKinds, baseTiles }) {
  const structures = blockingStructures(view, payload, tileKinds);
  const leads = (standing) => {
    const walls = baseTiles.map((row, y) => [...String(row)].map((_, x) => (isPassable({ x, y }, null, baseTiles) ? 0 : 1)));
    for (const { position } of standing) walls[position.y][position.x] = 1;
    return walls[place.y]?.[place.x] === 0 && Boolean(findPath(actorRecord.position, place, walls, baseTiles));
  };
  return !leads(structures) && leads(structures.filter((other) => alignmentsAreAllied(actorRecord.alignment, other.alignment)));
}

/**
 * #1161 (Darren, 2026-12-24): the turn that opens the cage round the chest at `place`, once no way leads
 * there: a step through a gap between barriers, a step up to the barrier in the way, a strike at it, or
 * a wait for the mana. Null when this actor cannot open it.
 */
function buildOpenWayProposals({ place, actorRecord, view, payload, simConfig, baseTiles, spentCasts }) {
  const castManaBase = simConfig?.actionCosts?.castManaBase;
  const slots = breakingSlots(actorRecord, castManaBase);
  const tileKinds = resolveTileKinds(view, payload);
  if (!Array.isArray(tileKinds) || !Array.isArray(baseTiles)) return null;
  // Between two barriers it may squeeze through (#1147); a chest lost from sight comes here with no step tried.
  const [, ...squeeze] = findPath(actorRecord.position, place, tileKinds, baseTiles) ?? [];
  if (squeeze.length > 0 && squeeze.every(({ x, y }) => tileKinds[y]?.[x] === 0)) return [{ kind: "move", params: { target: squeeze[0] } }];
  if (slots.length === 0 || !shutByBreakable({ place, actorRecord, view, payload, tileKinds, baseTiles })) return null;
  const up = findWayUpToHolder(actorRecord.position, place, tileKinds, baseTiles);
  if (up?.length > 1) return [{ kind: "move", params: { target: up[1] } }];
  const structure = structureShutting({ actorRecord, place, view, payload, tileKinds, baseTiles });
  if (!structure) return null;
  const strike = strikeStructure({ structure, actorRecord, castManaBase, spentCasts });
  if (strike) return [strike];
  const spent = spentSlots(spentCasts, structure.id);
  return slots.some((slot) => !spent.includes(`${slot.kind}:${slot.expression}`)) ? [{ kind: "wait" }] : null;
}

/**
 * #1098 — `stealthy` and `friendly` have no combat role and never start a fight, but they answer: a cast at
 * the nearest hostile in reach whose own cast struck this actor last turn (core's `receivedHits`, which
 * name only a source it can see), or the range set to it when mana falls short. Null otherwise.
 */
function answerAttacker({ kinds, record, view, payload, simConfig, spentCasts }) {
  if (!record?.position || !kinds.some((kind) => ANSWERING_KINDS.has(kind))) return null;
  const struckBy = attackersLastTurn(payload);
  const castManaBase = simConfig?.actionCosts?.castManaBase;
  for (const hostile of resolveThreats(view, record.id).filter((threat) => struckBy.has(threat.actor.id))) {
    const skip = Object.keys(spentCasts?.[hostile.actor.id] ?? {});
    const cast = buildAffinityCastProposal({ actor: record, actorRecord: record, hostile, castManaBase, skip })
      ?? buildCastRangeProposal({ actorRecord: record, distance: hostile.distance, castManaBase, skip });
    if (cast) return cast;
  }
  return null;
}

/**
 * #830: core refuses a step into the cell of a living actor that blocks movement. An ally may have
 * moved on by the time the step resolves, so a queue still steps up behind it; a hostile holding
 * the way (on the exit, say) is not stepped into turn after turn. With nothing else to do it waits.
 */
function withoutStepsIntoHostiles(proposals, view, record) {
  const holds = (cell) => (view?.actors ?? []).some((other) => other?.id !== record?.id && other?.lifecycle === "alive"
    && other.capabilities?.blocksMovement && other.position?.x === cell.x && other.position?.y === cell.y
    && !alignmentsAreAllied(record?.alignment, other.alignment));
  return proposals.filter((proposal) => proposal?.kind !== "move" || !proposal.params?.target || !holds(proposal.params.target));
}

export const ACTOR_COMMAND_KINDS = Object.freeze(["move", "wait", "equip_affinity", "unequip_affinity", "cast_affinity", "raise_barrier", "take", "watch"]);

const AFFINITY_KEY_PATTERN = /^[a-z]+:[a-z]+$/;

function commandParam(command, name, valid) {
  const value = command.params?.[name];
  if (!valid(value)) {
    throw new Error(`Actor command: ${command.kind} needs params.${name} (received ${JSON.stringify(value)}).`);
  }
  return value;
}

const isId = (value) => typeof value === "string" && value.trim().length > 0;
const isPositiveInteger = (value) => Number.isInteger(value) && value > 0;
const isTile = (value) => Boolean(value) && typeof value === "object" && Number.isInteger(value.x) && Number.isInteger(value.y)
  && Object.keys(value).length === 2;
const isAffinityKey = (value) => typeof value === "string" && AFFINITY_KEY_PATTERN.test(value);

/**
 * The command vocabulary is the Actor's:
 *   - `{ kind: "move", params: { direction, sprint? } }` (an EIGHT_WAY direction name; `sprint: true`
 *     takes two steps that way in one turn for more stamina, #437)
 *   - `{ kind: "wait" }`
 *   - `{ kind: "equip_affinity", params: { affinityKey, replaceKey?, stacks?, intensity? } }` ("<kind>:<expression>";
 *     `replaceKey` names the equipped slot to swap out, else core fills a free slot or the oldest;
 *     `stacks` (range) and `intensity` run it below what is held, and re-equipping an equipped
 *     key re-levels it)
 *   - `{ kind: "unequip_affinity", params: { affinityKey } }`
 *   - `{ kind: "cast_affinity", params: { targetId, affinityKey? } }` (`affinityKey` names the
 *     equipped slot; without it core casts the first equipped push or pull), or
 *     `{ kind: "cast_affinity", params: { target: { x, y }, affinityKey? } }` at a tile (#413): it
 *     travels the line and hits the first actor on it or stops at a wall (#461)
 *   - `{ kind: "raise_barrier", params: { target: { x, y }, affinityKey? } }` (#460): a push
 *     into an empty tile raises barriers there
 *   - `{ kind: "take", params: { targetId, holdingId } }`
 *   - `{ kind: "watch", params: { targetId } }` (#519): keep watching that actor for a mana upkeep
 *     each turn, or stop if already watching it
 * Only the SHAPE is checked here; whether the actor knows that affinity, can reach that
 * target or afford the cast is core's call. Exported so the runner can refuse a malformed
 * command BEFORE a tick starts rather than half-way through DECIDE. Throws rather than
 * letting a controlled actor fall back to autonomous play.
 */
export function normalizeActorCommand(command) {
  if (!command || typeof command !== "object" || Array.isArray(command)) {
    throw new Error("Actor command must be an object { kind, params }.");
  }
  if (!ACTOR_COMMAND_KINDS.includes(command.kind)) {
    throw new Error(`Actor command: unknown command kind ${JSON.stringify(command.kind)} (expected ${ACTOR_COMMAND_KINDS.join(", ")}).`);
  }
  switch (command.kind) {
    case "wait":
      return { kind: "wait" };
    case "equip_affinity": {
      const params = { affinityKey: commandParam(command, "affinityKey", isAffinityKey) };
      if (command.params?.replaceKey !== undefined) params.replaceKey = commandParam(command, "replaceKey", isAffinityKey);
      if (command.params?.stacks !== undefined) params.stacks = commandParam(command, "stacks", isPositiveInteger);
      if (command.params?.intensity !== undefined) params.intensity = commandParam(command, "intensity", isPositiveInteger);
      return { kind: "equip_affinity", params };
    }
    case "unequip_affinity":
      return { kind: "unequip_affinity", params: { affinityKey: commandParam(command, "affinityKey", isAffinityKey) } };
    case "cast_affinity": {
      // A tile (`target`, #413) instead of an actor: travels the line to the first actor or wall (#461).
      const params = command.params?.target !== undefined && command.params?.targetId === undefined
        ? { target: { ...commandParam(command, "target", isTile) } }
        : { targetId: commandParam(command, "targetId", isId) };
      if (command.params?.affinityKey !== undefined) params.affinityKey = commandParam(command, "affinityKey", isAffinityKey);
      return { kind: "cast_affinity", params };
    }
    case "raise_barrier": {
      const params = { target: { ...commandParam(command, "target", isTile) } };
      if (command.params?.affinityKey !== undefined) params.affinityKey = commandParam(command, "affinityKey", isAffinityKey);
      return { kind: "raise_barrier", params };
    }
    case "watch":
      return { kind: "watch", params: { targetId: commandParam(command, "targetId", isId) } };
    case "take":
      return { kind: "take", params: {
        targetId: commandParam(command, "targetId", isId),
        holdingId: commandParam(command, "holdingId", isId),
      } };
    default: {
      const direction = command.params?.direction;
      if (!DEFAULT_DELTAS.some((entry) => entry.direction === direction)) {
        throw new Error(`Actor command: unknown direction ${JSON.stringify(direction)} (expected ${DEFAULT_DELTAS.map((e) => e.direction).join(", ")}).`);
      }
      const sprint = command.params?.sprint;
      if (sprint !== undefined && typeof sprint !== "boolean") {
        throw new Error(`Actor command: move needs params.sprint to be true or false (received ${JSON.stringify(sprint)}).`);
      }
      return { kind: "move", params: { direction, ...(sprint ? { sprint: true } : {}) } };
    }
  }
}

/**
 * Translate a command into the actor's proposal. A move is proposed even into a wall,
 * and an affinity command even when it cannot succeed: core rejects it.
 */
function buildCommandProposals({ command, observationView, observation, actorId }) {
  const normalized = normalizeActorCommand(command);
  if (normalized.kind === "wait") {
    return [{ kind: "wait" }];
  }
  if (normalized.kind !== "move") {
    return [{ kind: normalized.kind, params: { ...normalized.params } }];
  }
  const { direction } = normalized.params;
  const delta = DEFAULT_DELTAS.find((entry) => entry.direction === direction);
  const from = resolveActor(observationView, actorId, observation)?.position;
  if (!from) return [];
  const step = { x: from.x + delta.dx, y: from.y + delta.dy };
  // A sprint (#437) is two steps the same way; core checks both and prices it.
  if (normalized.params.sprint) {
    return [{ kind: "move", params: { target: { x: step.x + delta.dx, y: step.y + delta.dy }, via: step } }];
  }
  return [{ kind: "move", params: { target: step } }];
}

/**
 * Check a strategy's shape and return its canonical form (Phase 2b). The goal and tactic
 * vocabulary is the Actor's, like the command vocabulary; whether a target exists or a
 * place can be reached is found out turn by turn. Throws on a malformed strategy.
 */
export function normalizeActorStrategy(strategy) {
  return normalizeStrategy(strategy, normalizeActorCommand);
}

// #719: the strategy recipe catalogue, checked against this persona's own grammar on first use.
let strategyRecipes = null;
function strategyRecipeCatalogue() {
  strategyRecipes ??= createStrategyRecipeCatalogue(normalizeActorStrategy);
  return strategyRecipes;
}

/** Every strategy recipe name, in catalogue order (#719). */
export function actorStrategyRecipeNames() {
  return strategyRecipeCatalogue().names();
}

/**
 * The strategy recipe called `name` (#719): `{ name, title, description, limits?, postures,
 * mobility, cognition, requires, fits, strategy }` with `strategy` in canonical form, or undefined.
 */
export function actorStrategyRecipe(name) {
  return strategyRecipeCatalogue().get(name);
}

/** A listing row per strategy recipe (tags and counts, no strategy body). */
export function describeActorStrategyRecipes() {
  return strategyRecipeCatalogue().describe();
}

/** How much of a strategy an actor with these motivations follows: none, goals, or full. */
export function actorStrategyDepth(motivationKinds) {
  return strategyDepth(motivationKinds);
}

/** The parts of a strategy an actor with these motivations ignores (reported, never refused). */
export function actorStrategyIgnoredParts(strategy, motivationKinds) {
  return ignoredStrategyParts(normalizeActorStrategy(strategy), strategyDepth(motivationKinds));
}

/**
 * This actor's turn under its strategy, if it has one: the ordered strategy (a mid-game
 * order, kept in the Actor context) or else the level's (`initialState.strategies`).
 * Returns null for an actor with no strategy.
 */
function resolveStrategyTurn({ entry, payload, observation, observationView, simConfig, actorId, tick, baseTiles, adopted, depth: fixedDepth, personaSeed, spentCasts = {}, walker, actOnWay, opensCage = false }) {
  const strategy = adopted ?? entry?.order ?? payload?.initialState?.strategies?.[actorId];
  if (!strategy) return null;
  const actor = resolveActor(observationView, actorId, observation);
  const record = resolveActorRecord(observationView, actorId, observation);
  if (!actor?.position) return null;
  const canonical = normalizeActorStrategy(strategy);
  const depth = fixedDepth ?? strategyDepth(resolveActorMotivationKinds(observationView, actorId, payload));
  const allActors = Array.isArray(observationView?.actors) ? observationView.actors : [];
  const hostiles = allActors.filter((other) => other?.id !== actorId && other?.position
    && !["defeated", "exited"].includes(other.lifecycle) && !alignmentsAreAllied(actor.alignment, other.alignment));
  // #731: a strategy's nearest hostile can harm or chase: never a structure that only stands
  // there (a barrier, or a resource with no affinity). Those carry the dungeon's alignment, so
  // `kite` stepped away from the barrier beside its path every turn. Structures in the way have
  // their own condition and selector (structureOnRoute, route_structure).
  const nearestThreat = resolveNearestHostile(observationView, actorId);
  const configured = Array.isArray(payload?.initialState?.actors) ? payload.initialState.actors : allActors;
  const castManaBase = simConfig?.actionCosts?.castManaBase;
  const context = {
    actorId,
    self: actor,
    record,
    view: observationView,
    hostiles,
    nearestHostile: nearestThreat?.actor ?? null,
    configuredIds: new Set(configured.map((other) => other?.id).filter(Boolean)),
    tick: Number.isFinite(tick) ? tick : 0,
    // #675: how adventurous its pick among the tactics that fire is (the level's, priced by the
    // Allocator), and the seeded coin it draws with: same seed, same draws.
    temperament: payload?.initialState?.temperaments?.[actorId] ?? 0,
    // The coin is the level's seed unless the actor or the caller names one, so two seeds draw apart.
    random: () => deterministicRandom(resolveActorRandomSeed(observationView, actorId,
      { ...payload, seed: payload?.seed ?? payload?.simConfig?.seed }, personaSeed),
      actorId, Number.isFinite(tick) ? tick : 0, TEMPERAMENT_SALT),
    tileKinds: resolveTileKinds(observationView, payload),
    baseTiles,
    knownBlockers: payload?.knownBlockers,
    reservedTargets: payload?.reservedTargets,
    // #718: what struck this actor last turn, as core scoped it for the actor (its own hits only).
    received: Array.isArray(payload?.receivedHits) ? payload.receivedHits : [],
    // #758: what its own casts did last turn to what they struck (core's rule, as it saw them land).
    dealt: Array.isArray(payload?.dealtCasts) ? payload.dealtCasts : [],
    exitPlace: () => findExitFromTiles(baseTiles) ?? null,
    // #564: what revealing fields let it read of others this turn, by actor id.
    readings: isObject(payload?.readings) ? payload.readings : {},
    castAt: (target, distance, skip = [], prefer = []) => buildAffinityCastProposal({ actor, actorRecord: record, hostile: { actor: target, distance },
      castManaBase, skip, prefer }),
    // #1093: every goal that fights does so by the attacker's own rules (#830).
    fight: (target, known) => fightTarget({ target, ...known, record, actor, actorId, view: observationView, observation, payload, simConfig, spentCasts }),
    canAffordCast: (slot) => canAffordCast(record, slot, castManaBase),
    canExit: actorCanExit(record),
    ...(actOnWay ? { actOnWay } : {}),
    // #1161: a `take` opens the cage of its chest; a walk does only when the level's search is for one.
    opensCage,
    openWay: (place) => buildOpenWayProposals({ place, actorRecord: record, view: observationView, payload, simConfig, baseTiles, spentCasts }),
    exitStep: () => {
      // #1092: an adopted walk is its motivation's own, and stalls when that has no step to take.
      if (walker) return walker();
      const step = buildMoveProposal({ observation, payload, simConfig });
      return step.length > 0 ? step : [{ kind: "wait" }];
    },
    onExit: () => {
      const portal = findExitFromTiles(baseTiles);
      return Boolean(portal) && actor.position.x === portal.x && actor.position.y === portal.y;
    },
    commandProposal: (command) => buildCommandProposals({ command, observationView, observation, actorId })[0] ?? null,
  };
  return { depth, hasTactics: depth === STRATEGY_DEPTH.FULL && (canonical.tactics ?? []).length > 0, ...followStrategy({ strategy: canonical, depth, entry: entry ?? {}, context }) };
}

/**
 * #308 — the goal a thinking actor adopts from its other motivations when nobody gave it
 * an order or a strategy (Darren, 2026-10-17, option A): an attacker that sees a hostile
 * goes to defeat the nearest one; an explorer goes to reach the exit. Anything else adopts
 * nothing and plays its motivations as before. The same for every affinity.
 * #1092: only what it can meet. `prey` is the nearest hostile it can still hurt, and an
 * actor that cannot leave by the exit (a warden) does not set out for it.
 */
function defaultCognitionGoal(kinds, prey, canExit) {
  if (kinds.includes("attacking") && prey?.id) return { kind: "defeat", target: prey.id };
  if (kinds.includes("exploring") && canExit) return { kind: "reach", place: "exit" };
  return null;
}

/** The proposals this actor can really take: no step into a hostile's cell (#830), none too dear (#516). */
function takeableSteps(proposals, { record, view, simConfig }) {
  return withoutStepsIntoHostiles(proposals, view, record)
    .filter((proposal) => canAffordMove(proposal, record, simConfig?.actionCosts?.movementStamina));
}

/**
 * #1093 — a goal's turn against `target`, by the attacker rules of #830: it sets its range, clears
 * structures in the way and passes over casts that took nothing. `prefer` are the kinds that counter
 * what it has read of the target. Null when it has nothing left to hurt the target with.
 */
function fightTarget({ target, prefer = [], record, actor, actorId, view, observation, payload, simConfig, spentCasts }) {
  const hostile = { actor: target, distance: chebyshev(actor.position, target.position) };
  const armed = weapons(record).length > 0;
  const left = weaponsLeft(record, target.id, spentCasts, simConfig?.actionCosts?.castManaBase);
  if (armed && left.length === 0) return null;
  const proposals = takeableSteps(buildCombatProposals({ observation, payload, simConfig, view, actor, actorId, kinds: ["attacking"],
    holdsPosition: record?.capabilities?.canMove === false, rememberedContact: null, spentCasts, target: hostile, prefer }),
  { record, view, simConfig });
  if (proposals.length > 0) return proposals;
  // It waits only for mana that will pay for a cast, not for one it can never afford.
  return left.some((slot) => canEverCast(record, slot, hostile.distance, simConfig?.actionCosts?.castManaBase)) ? [{ kind: "wait" }] : null;
}

/** Whether an equipped push or pull that attacks reaches that far, at the range the actor holds it at (#1096). */
function attackReaches(record, distance) {
  return weapons(record).some((slot) => record.affinities.some((held) => held.kind === slot.kind
    && held.expression === slot.expression && held.stacks >= distance));
}

/**
 * #1121, #1096 — what an actor does on its way to an exit it adopted, without leaving its route: with
 * an attacking or defending posture it casts at the nearest threat in its reach that a cast still
 * hurts (or sets its range for one its mana will pay for); a stealthy or friendly one answers whoever
 * struck it (#1098). It takes what it stands beside unless that costs it a vital. Never a step, and
 * never a wait: with nothing of the kind to do it walks on.
 * `fight` is the goal's own (`fightTarget`).
 */
function actionsOnWay({ kinds, record, view, actorId, lastTurn, tick, payload, simConfig, spentCasts, fight }) {
  const takes = buildTakingProposals(record, view, { lastTurn, tick })
    .filter((proposal) => !costsAVital(holdingNamed(proposal.params, view.actors)));
  if (!kinds.some(motivationHasCombatRole)) {
    const answer = answerAttacker({ kinds, record, view, payload, simConfig, spentCasts });
    return answer ? [answer] : takes;
  }
  for (const { actor: threat, distance } of threatsLeft(view, actorId, payload)) {
    if (!attackReaches(record, distance)) break;
    const attacks = (fight(threat) ?? []).filter((proposal) => proposal.kind === "equip_affinity"
      || (proposal.kind === "cast_affinity" && proposal.params.targetId === threat.id));
    if (attacks.length > 0) return [...attacks, ...takes];
  }
  return takes;
}

/**
 * #308 — a thinking actor's turn with no order and no strategy, or one it has finished (#1094). `goal_oriented` adopts a
 * goal once and follows it to the end (a planned route, not one-step ranking);
 * `strategy_focused` re-plans every turn, so it changes goal when the situation changes.
 * On an adopted exit walk it acts on what is in reach without leaving its route (`actionsOnWay`, #1121).
 * A `user_controlled` or `ai_controlled` actor is its driver's, so it adopts nothing. Returns null when no
 * goal applies; the turn then goes to the actor's motivations. #1092: `goal_oriented` also lets go of
 * a target it has lost track of (neither in sight nor its remembered contact, #516). The exit walk is
 * that of its posture (stealthy, friendly, #311) or of `exploring`, held ways included (#645). Like every
 * motivated actor it leaves a lethal field first (#622), and a goal whose every step is lethal stalls.
 */
function resolveCognitionTurn({ entry, payload, observation, observationView, simConfig, actorId, tick, personaSeed, contact, rememberedAlly, lastTurn, spentCasts, paused = false, ...rest }) {
  const kinds = resolveActorMotivationKinds(observationView, actorId, payload);
  if (kinds.includes("user_controlled") || kinds.includes("ai_controlled")) return null;
  const depth = strategyDepth(kinds);
  if (depth === STRATEGY_DEPTH.NONE) return null;
  const record = resolveActorRecord(observationView, actorId, observation);
  const actor = resolveActor(observationView, actorId, observation);
  if (!actor?.position) return null;
  const tracked = (goal) => goal.kind !== "defeat" || (!payload?.givenUp?.includes(goal.target) && (contact?.targetId === goal.target
    || (observationView?.actors ?? []).some((other) => other?.id === goal.target)));
  const replans = depth === STRATEGY_DEPTH.FULL;
  const keeps = !replans && entry?.adopted && tracked(entry.adopted)
    && ![STRATEGY_STATUS.DONE, STRATEGY_STATUS.STALLED].includes(entry.status);
  // #1141: no hostile is prey to an actor with nothing it could ever harm one with.
  const prey = holdsAnAttack(record, simConfig?.actionCosts?.castManaBase) && threatsLeft(observationView, actorId, payload).find((threat) => weapons(record).length === 0
    || weaponsLeft(record, threat.actor.id, spentCasts, simConfig?.actionCosts?.castManaBase).length > 0);
  // #1118: one that walks out by itself first does what the level asks for. Its step is read anew each
  // turn, so a search stops at what it finds; only an attacker's fight with whoever is in sight comes first.
  const answersLevel = actorCanExit(record) && !mobilityPlacesActor(kinds) && !kinds.every((kind) => motivationHoldsPosition(kind));
  const asked = answersLevel ? nextObjectiveStep({ simConfig, presentation: payload?.initialState?.presentation, record, view: observationView,
    tileKinds: resolveTileKinds(observationView, payload), baseTiles: rest.baseTiles,
    dealtCasts: payload?.dealtCasts, visibleCells: payload?.visibleCells, memory: entry?.level,
    opensBarriers: breakingSlots(record, simConfig?.actionCosts?.castManaBase).length > 0 }) : null;
  const fightsFirst = kinds.includes("attacking") && prey && asked?.goal && !(asked.goal.target === prey.actor.id);
  // A turn spent on something else (a fight, a retreat, a rest) costs its step nothing.
  const followsStep = Boolean(asked?.goal) && !fightsFirst && !paused;
  const level = asked && !followsStep && asked.goal ? { ...asked.level, budgets: entry?.level?.budgets ?? {}, step: entry?.level?.step }
    : asked?.level ?? null;
  const wasAsked = Boolean(entry?.level?.step) && !fightsFirst;
  const goal = asked?.goal && !fightsFirst ? asked.goal
    : keeps && !wasAsked ? entry.adopted : defaultCognitionGoal(kinds, prey?.actor, actorCanExit(record));
  if (!goal) return null;
  const sameGoal = Boolean(entry?.adopted) && JSON.stringify(entry.adopted) === JSON.stringify(goal);
  const walker = () => {
    const walk = getMotivationModule(["stealthy", "friendly"].find((kind) => kinds.includes(kind)) ?? "exploring");
    // The held-way coin draws by tick, which the payload does not carry.
    const steps = takeableSteps(walk.propose({ actor, view: observationView, observation, payload: { ...payload, tick }, simConfig, personaSeed, rememberedAlly, kinds }),
      { record, view: observationView, simConfig });
    return steps.length > 0 ? steps : null;
  };
  const turn = resolveStrategyTurn({ ...rest, payload, observation, observationView, simConfig, actorId, tick, personaSeed, spentCasts,
    entry: sameGoal ? entry : {}, adopted: { goals: [goal] }, walker, opensCage: followsStep && Boolean(asked.opensCage),
    actOnWay: (fight) => actionsOnWay({ kinds, record, view: observationView, actorId, lastTurn, tick, payload, simConfig, spentCasts, fight }) });
  if (!turn) return null;
  const safe = turn.proposals && guardLethalFields(turn.proposals, { record, observation, view: observationView, payload, simConfig });
  const blocked = safe && safe.every((proposal) => proposal.kind === "wait") && turn.proposals.some((proposal) => proposal.kind !== "wait");
  // A step that stalls waits rather than leaving the turn to a motivation that walks out of the level.
  const proposals = blocked ? null : safe;
  return { ...turn, proposals: proposals ?? (followsStep ? [{ kind: "wait" }] : null),
    entry: { ...turn.entry, adopted: goal, ...(level ? { level: followsStep && turn.entry.status === STRATEGY_STATUS.STALLED
      ? afterStall(level, turn.entry.reason) : level } : {}), ...(blocked ? { status: STRATEGY_STATUS.STALLED, reason: "no_step" } : {}) } };
}

/** #675: the salt of the temperament coin, apart from the actor's other seeded draws. */
const TEMPERAMENT_SALT = 675;

/** #251 — how close an escort keeps to its ally when no distance is authored. */
export const ESCORT_DEFAULT_DISTANCE = 2;

/** #1107 — how long an escort that made way holds out of its ally's sight before it goes back to look. */
const ESCORT_ASIDE_TURNS = 8;

const samePlace = (a, b) => a.x === b.x && a.y === b.y;

/** #1108 — how many turns an escort goes on the way its ally was heading once it has lost sight of it. */
const ESCORT_TRAIL_TURNS = 8;

/**
 * #1108: an escort's memory of the way its ally goes, and its turn once it has lost it. While the
 * ally is in sight the entry keeps its last step (`heading`). From where it was last seen, the escort
 * goes on that way, cell by cell of `trail`, until it sees the ally or its turns are spent; then it
 * holds as it does with no heading.
 */
function followTrail({ turn, entry, position, observationView, actorId, tick, tileKinds, baseTiles }) {
  if (!position) return turn;
  const from = entry?.lastSeen;
  const came = entry?.at && !samePlace(entry.at, position) ? entry.at : entry?.came;
  const keep = (heading, more = {}) => ({ ...turn, ...more,
    entry: { ...turn.entry, heading, at: { ...position }, ...(came ? { came } : {}), ...more.entry } });
  if (turn.entry?.status !== STRATEGY_STATUS.SEARCHING) {
    const to = turn.entry?.lastSeen;
    const heading = from && to && !samePlace(from, to) ? { dx: to.x - from.x, dy: to.y - from.y } : entry?.heading;
    return heading ? keep(heading) : turn;
  }
  if (!entry?.heading) return turn;
  const { heading, trail } = entry;
  // Another escort may stand where the ally was last seen: next to it is near enough.
  const arrived = trail || !turn.proposals
    || (from && chebyshevDistance(position, from) <= 1 && isOccupied(from, observationView, actorId));
  if (!arrived) return keep(heading);
  const until = trail?.until ?? tick + ESCORT_TRAIL_TURNS;
  if (tick >= until) return turn;
  const to = trail && !samePlace(position, trail.to) ? trail.to
    : trailEnd({ from: position, came, heading, steps: until - tick, tileKinds, baseTiles });
  const path = to ? findPath(position, to, tileKinds, baseTiles) : null;
  // The way on may be taken for a moment, by the ally itself say: it waits and looks again.
  if (!path || path.length < 2) return keep(heading, { proposals: [{ kind: "wait" }], entry: { trail: { to: { ...position }, until } } });
  return keep(heading, { proposals: [{ kind: "move", params: { target: path[1] } }], entry: { trail: { to, until } } });
}

/**
 * #1107: within reach an escort holds, unless its side has shut its ally's way: then it steps aside
 * and stays there until the ally moves. It still fights, and takes what steps its other motivations
 * offer within reach. In the dark that step can take the ally out of sight, and walking back would shut
 * it in again; the ally passes beside the escort on its way out, so it waits before it goes to look,
 * and the second time for the same place it does not go back. Null when there is no way to make.
 */
function makeWay({ turn, entry, actor, observationView, reach, tick, tileKinds, baseTiles }) {
  if (!actor?.position) return null;
  const { aside } = entry ?? {};
  const searching = turn.entry?.status === STRATEGY_STATUS.SEARCHING;
  const allyAt = turn.entry?.lastSeen;
  if (aside && !aside.looking) {
    const waits = searching ? aside.again || tick - aside.tick <= ESCORT_ASIDE_TURNS
      : allyAt && samePlace(allyAt, aside.ally) && chebyshevDistance(actor.position, allyAt) <= reach + 1;
    if (waits) {
      const distance = Math.max(reach, chebyshevDistance(actor.position, aside.ally));
      return { ...turn, proposals: null, keepNear: { center: aside.ally, distance }, entry: { ...turn.entry, lastSeen: aside.ally,
        aside, ...(entry.heading ? { heading: entry.heading } : {}) } };
    }
  }
  if (searching) return aside ? { ...turn, proposals: turn.proposals ?? [{ kind: "wait" }],
    entry: { ...turn.entry, aside: { ...aside, looking: true } } } : null;
  if (turn.proposals || !turn.keepNear || (entry?.lastSeen && !samePlace(entry.lastSeen, allyAt))) return null;
  const step = stepAsideFor(allyAt, { actor, view: observationView, reach, tileKinds, baseTiles });
  if (!step) return null;
  const again = Boolean(aside && samePlace(aside.ally, allyAt));
  return { ...turn, keepNear: undefined, proposals: [step], entry: { ...turn.entry, aside: { tick, ally: allyAt, again } } };
}

/**
 * #251 — an `escorting` actor's turn: it runs the `follow` goal on its ally whatever its
 * thinking motivation, so it keeps within reach as the ally moves and, out of sight, walks
 * to where it last saw it. The ally is authored (`initialState.escorts`); with none it is
 * the playable delver (the first `user_controlled` actor in the level). With no ally, or the
 * ally gone, it returns null and the turn goes to the actor's other motivations. The same
 * for every affinity, and for none.
 */
function resolveEscortTurn({ entry, payload, observationView, actorId, ...rest }) {
  const kinds = resolveActorMotivationKinds(observationView, actorId, payload);
  if (!kinds.includes("escorting")) return null;
  const authored = payload?.initialState?.escorts?.[actorId] ?? {};
  const configured = Array.isArray(payload?.initialState?.actors) ? payload.initialState.actors : [];
  const target = authored.target ?? configured.find((other) => other?.id !== actorId
    && Array.isArray(other?.motivations) && other.motivations.includes("user_controlled"))?.id;
  if (!target) return null;
  const goal = { kind: "follow", target, distance: authored.distance ?? ESCORT_DEFAULT_DISTANCE };
  const followed = resolveStrategyTurn({ ...rest, payload, observationView, actorId, entry: entry ?? {},
    adopted: { goals: [goal] }, depth: STRATEGY_DEPTH.GOALS });
  if (!followed || followed.entry?.status === STRATEGY_STATUS.STALLED) return null;
  const actor = resolveActor(observationView, actorId, rest.observation);
  const tileKinds = resolveTileKinds(observationView, payload);
  const turn = followTrail({ turn: followed, entry, position: actor?.position, observationView, actorId, tick: rest.tick,
    tileKinds, baseTiles: rest.baseTiles });
  const madeWay = makeWay({ turn, entry, actor, observationView, reach: goal.distance, tick: rest.tick, tileKinds, baseTiles: rest.baseTiles });
  if (madeWay) return madeWay;
  // Lost where it last saw its ally, it holds there and looks again rather than wandering
  // off on its other motivations (seed-11 playtest, 2026-10-29: minions walked out the exit).
  if (!turn.proposals && turn.entry?.status === STRATEGY_STATUS.SEARCHING) return { ...turn, proposals: [{ kind: "wait" }] };
  return turn;
}

/** #1120: how many turns a reflexive actor plays on before the same field source makes it flinch again. */
const FLINCH_CALM_TURNS = 8;

/** The sources a reflexive actor flinched from lately, as `{ sourceId: tick }`; an entry lapses after FLINCH_CALM_TURNS. */
function recentFlinches(known, tick) {
  const now = Number.isFinite(tick) ? tick : 0;
  return Object.fromEntries(Object.entries(known ?? {}).filter(([, at]) => now - at <= FLINCH_CALM_TURNS));
}

/**
 * #308, #1120 (Darren, 2026-12-24) — `reflexive` reacts to what touches it this tick: standing in a
 * field that harms it, it steps to the adjacent free cell that harms it least (the first in direction
 * order on a tie), or holds when no step is better. It flinches once per source: for the eight turns
 * after, that source leaves it to its other motivations, so it gets past a field on its way instead of
 * pacing at the edge. Unharmed, or harmed only by sources in `flinched`, it has no reflex to add.
 * Returns `{ proposals, flinched }`, the second with the sources of this flinch added.
 */
function resolveReflex({ record, observation, view, payload, baseTiles, tick, flinched }) {
  const none = { proposals: [], flinched };
  if (!record?.position || record.lifecycle === "defeated") return none;
  const evaluate = (endPosition, felt = () => true) => {
    const from = (cells) => (Array.isArray(cells) ? cells.filter((cell) => cell.sourceId === record.id || felt(cell.sourceId)) : cells);
    return fieldUtilityRanks({ endPosition, actorRecord: record,
      affinityFields: from(observation?.affinityFields), affinityContributions: from(observation?.affinityContributions) }).safety;
  };
  const isNew = (sourceId) => !Object.hasOwn(flinched, sourceId);
  if (evaluate(record.position, isNew) >= 0) return none;
  const cells = observation?.affinityContributions ?? observation?.affinityFields ?? [];
  const here = cells.filter((cell) => cell.position?.x === record.position.x && cell.position?.y === record.position.y
    && cell.sourceId !== record.id && isNew(cell.sourceId)).map((cell) => cell.sourceId);
  const remembered = { ...flinched, ...Object.fromEntries(here.filter((id) => evaluate(record.position, (source) => source === id) < 0)
    .map((id) => [id, Number.isFinite(tick) ? tick : 0])) };
  if (record.capabilities?.canMove === false) return { proposals: [{ kind: "wait" }], flinched: remembered };
  const tileKinds = resolveTileKinds(view, payload);
  const harm = evaluate(record.position);
  let best = null;
  for (const delta of DEFAULT_DELTAS) {
    const cell = { x: record.position.x + delta.dx, y: record.position.y + delta.dy };
    if (!isPassable(cell, tileKinds, baseTiles) || isOccupied(cell, view, record.id)
      || !isDiagonalStepAllowed(record.position, cell, tileKinds, baseTiles)) continue;
    const safety = evaluate(cell);
    if (safety > harm && (!best || safety > best.safety)) best = { cell, safety };
  }
  return { proposals: [best ? { kind: "move", params: { target: best.cell } } : { kind: "wait" }], flinched: remembered };
}

/** #1119: a badly hurt actor that broke off a fight goes back to it once it has this share of its defeat vital again. */
const RETREAT_RECOVERED_SHARE = 0.5;

/** Where the fighters against this actor are, by id: those in sight, and those it fled from and has not seen fall. */
function knownDangers({ entry, threats, observationView, payload }) {
  const dangers = { ...entry?.dangers };
  for (const other of observationView?.actors ?? []) if (["defeated", "exited"].includes(other?.lifecycle)) delete dangers[other.id];
  for (const dealt of payload?.dealtCasts ?? []) if (dealt.defeated) delete dangers[dealt.targetId];
  for (const { actor } of threats) dangers[actor.id] = { x: actor.position.x, y: actor.position.y };
  return dangers;
}

/**
 * #1119 (Darren, 2026-12-24): the turn of an actor that fights, is near defeat (core's condition band:
 * a quarter or less of its defeat vital) and has a fighter against it. One that can leave takes its
 * walk to the exit; one that cannot steps away and, out of sight, rests until it has half of the vital
 * back. An actor that holds its position (a guard) stays; commands, orders and escorts come first.
 * `entry` is what it remembers of this retreat, and lasts until it has recovered.
 * Returns `{ proposals, entry }`, `proposals` null when it fights on, or null when this does not apply.
 */
function resolveRetreatTurn({ entry, payload, observation, observationView, simConfig, actorId, baseTiles }) {
  const record = resolveActorRecord(observationView, actorId, observation);
  const kinds = resolveActorMotivationKinds(observationView, actorId, payload);
  const pool = record?.vitals?.[record?.defeatVital];
  if (!record?.position || record.lifecycle !== "alive" || record.capabilities?.canMove === false || !(pool?.max > 0)
    || !kinds.some(motivationHasCombatRole) || kinds.every(motivationHoldsPosition)) return null;
  const recovering = Boolean(entry) && pool.current < pool.max * RETREAT_RECOVERED_SHARE;
  if (actorConditionBand(pool.current, pool.max) !== "near_defeat" && !recovering) return null;
  // A trap or a pickup does not give chase; the lethal-field rule (#622) covers those.
  const threats = resolveThreats(observationView, actorId).filter(({ actor }) => (actor.motivations ?? []).length > 0);
  const dangers = knownDangers({ entry, threats, observationView, payload });
  if (Object.keys(dangers).length === 0) return null;
  const takes = (step) => {
    const [kept] = withoutStepsIntoHostiles(guardLethalFields([step], { record, observation, view: observationView, payload, simConfig }),
      observationView, record);
    return kept && canAffordMove(kept, record, simConfig?.actionCosts?.movementStamina) ? [kept] : null;
  };
  if (actorCanExit(record)) {
    // Once its way out has failed it fights whoever is in sight; it tries the exit again when no one is.
    // On the exit, or one step from it, it leaves whatever is about.
    const [step] = buildMoveProposal({ observation, payload, simConfig });
    const leaving = step && chebyshevDistance(step.params?.target ?? record.position, findExitFromTiles(baseTiles)) === 0;
    const stands = entry?.stands && threats.length > 0;
    const proposals = step && (leaving || (!stands && !closesOnThreat(step, record, threats[0]))) ? takes(step) : null;
    return { proposals, entry: { dangers, ...(entry?.stands || !proposals ? { stands: true } : {}) } };
  }
  return pool.regen > 0 ? resolveFallBackTurn({ entry, dangers, inSight: threats.length > 0, takes, record, observation, observationView,
    payload, baseTiles }) : null;
}

/** Whether this step goes nearer to `threat`. */
function closesOnThreat(step, record, threat) {
  const target = step.params?.target;
  return Boolean(threat && target) && chebyshevDistance(target, threat.actor.position) < threat.distance;
}

/**
 * #1119: the retreat of an actor that cannot leave. Each step must put more distance between it and the
 * nearest of all it knows to be against it, on a cell it has not stood on in this retreat, so it can
 * never pace. With no such step it turns to fight, and does not fall back again before it has
 * recovered (`stands`); it still rests when no one is in sight. Struck by casts from out of sight with
 * nowhere to go, it takes the first for the one it left on; at the second it is still in range, and
 * goes after whoever it is instead of resting (`cornered`).
 */
function resolveFallBackTurn({ entry, dangers, inSight, takes, record, observation, observationView, payload, baseTiles }) {
  const here = `${record.position.x},${record.position.y}`;
  const visited = [...new Set([...(entry?.visited ?? []), here])];
  const memory = { dangers, visited, ...(entry?.struck ? { struck: true } : {}), ...(entry?.stands ? { stands: true } : {}) };
  const fights = (why) => ({ proposals: null, entry: { ...memory, ...why } });
  if (entry?.cornered) return fights({ cornered: true });
  const struck = (payload?.receivedHits ?? []).some((hit) => hit.event === "cast");
  if (inSight || struck) {
    const nearest = (cell) => Math.min(...Object.values(dangers).map((position) => chebyshevDistance(cell, position)));
    const step = entry?.stands ? null : adjacentOpenCells(record.position, { view: observationView, payload, baseTiles, actorId: record.id })
      .filter((cell) => !visited.includes(`${cell.x},${cell.y}`) && nearest(cell) > nearest(record.position))
      .map((cell) => takes({ kind: "move", params: { target: cell } })).find((taken) => taken?.[0].kind === "move");
    if (step) return { proposals: step, entry: memory };
    if (inSight) return fights({ stands: true });
    if (entry?.struck) return fights({ cornered: true });
    memory.struck = true;
  }
  const harmed = fieldUtilityRanks({ endPosition: record.position, actorRecord: record, affinityFields: observation?.affinityFields,
    affinityContributions: observation?.affinityContributions }).safety < 0;
  return { proposals: harmed ? null : [{ kind: "wait" }], entry: memory };
}

/** #1180: how far ahead a fighter looks for a cell out of its attacker's reach: out of a corner takes three steps. */
const WAY_OUT_STEPS = 3;

/**
 * #1180 (Darren, 2026-12-29): what a fighter does about someone every one of its casts takes nothing from
 * (`spentCasts`). Struck by them lately and still in their reach (struck last turn, or beside them), it
 * goes to the nearest cell further from every fighter against it, along a wall if need be, or, with none
 * within WAY_OUT_STEPS, nearer to an ally; no step on the way goes nearer to them. No step leads into worse harm. One that cannot move, or that is `stationary`, holds.
 *
 * Returns null when this does not apply, else `{ entry, steps }`: `entry` is what the Actor keeps, the
 * turn it was last struck, where it last saw the one it cannot hurt, and whom it holds back from while it
 * sees them; `steps` holds its step, if it has one.
 */
function resolveHoldingBack({ known, record, kinds, view, observation, payload, baseTiles, simConfig, spentCasts, tick }) {
  if (!record?.position || record.lifecycle !== "alive" || !kinds.some(motivationHasCombatRole)
    || Object.keys(spentCasts ?? {}).length === 0) return null;
  const castManaBase = simConfig?.actionCosts?.castManaBase;
  // Its own lit field may still harm someone its casts do not.
  const fieldHarms = ({ id, position }) => record.capabilities?.canCast !== false && projectActorFieldsAt([record], position)
    .some((field) => affinityRole(field.kind, field.expression) === "attack"
      && !spentSlots(spentCasts, id).some((key) => key.startsWith(`${field.kind}:`)));
  const unhurt = ({ actor }) => spentSlots(spentCasts, actor.id).length > 0 && weapons(record).length > 0
    && weaponsLeft(record, actor.id, spentCasts, castManaBase).length === 0 && !fieldHarms(actor);
  // A trap or a pickup is left to the field rules, as for a retreat (#1119).
  const threats = resolveThreats(view, record.id).filter(({ actor }) => (actor.motivations ?? []).length > 0);
  const [nearest] = threats.filter(unhurt);
  const lastSeen = nearest ? { id: nearest.actor.id, x: nearest.actor.position.x, y: nearest.actor.position.y } : known?.lastSeen;
  const hits = Array.isArray(payload?.receivedHits) ? payload.receivedHits : [];
  const struckBy = (id) => hits.some((hit) => hit.sourceId === id);
  // A hit shoves it out of sight of whoever cast it, so a cast from someone unseen counts as theirs.
  const struckNow = threats.some((threat) => unhurt(threat) && struckBy(threat.actor.id));
  const now = Number.isFinite(tick) ? tick : 0;
  const struckUnseen = hits.some((hit) => hit.event === "cast" && !hit.sourceId);
  const struck = struckNow || struckUnseen ? now
    : now - known?.struck < SPENT_CAST_TURNS ? known.struck : undefined;
  const entry = { ...(struck === undefined ? {} : { struck }), ...(lastSeen && (nearest || struck !== undefined) ? { lastSeen } : {}), ...(nearest ? { targetId: nearest.actor.id, reason: "casts_take_nothing" } : {}) };
  // Hit with no fighter in sight, round a corner say, it goes from where it last saw the one it cannot hurt.
  const hidden = struckUnseen && threats.length === 0 && lastSeen && spentSlots(spentCasts, lastSeen.id).length > 0;
  const reached = hidden || (nearest && struck !== undefined && (struckNow || nearest.distance <= 1));
  // An attacker with someone else in sight it can still hurt goes for them instead.
  const hunts = kinds.some(motivationPursues) && threats.some((threat) => !unhurt(threat));
  if (!reached || hunts || record.capabilities?.canMove === false || kinds.includes("stationary")) return { entry, steps: [] };
  const against = hidden ? [lastSeen] : threats.map(({ actor }) => actor.position);
  const gap = (cell) => Math.min(...against.map((position) => chebyshev(cell, position)));
  const allies = sideOf(view, record.id).allies.filter(({ actor }) => (actor.motivations ?? []).length > 0);
  const toAlly = (cell) => Math.min(...allies.map(({ actor }) => chebyshev(cell, actor.position)));
  const safety = (cell) => fieldUtilityRanks({ endPosition: cell, actorRecord: record, affinityFields: observation?.affinityFields,
    affinityContributions: observation?.affinityContributions }).safety;
  const here = { gap: gap(record.position), toAlly: toAlly(record.position), safety: safety(record.position) };
  const byAlly = (a, b) => (allies.length > 0 ? toAlly(a.cell) - toAlly(b.cell) : 0);
  // The cells it could step on to without going nearer to them or into worse harm, each with the first step there.
  const visited = new Set([`${record.position.x},${record.position.y}`]);
  const onFrom = (from, first) => adjacentOpenCells(from, { view, payload, baseTiles, actorId: record.id })
    .filter((cell) => !visited.has(`${cell.x},${cell.y}`) && gap(cell) >= here.gap && safety(cell) >= here.safety && visited.add(`${cell.x},${cell.y}`))
    .map((cell) => ({ cell, first: first ?? cell }));
  const near = onFrom(record.position).filter(({ cell }) => canAffordMove({ kind: "move", params: { target: cell } }, record,
    simConfig?.actionCosts?.movementStamina));
  const wayOut = (cells, steps) => {
    const out = cells.filter(({ cell }) => gap(cell) > here.gap).sort(byAlly);
    return out.length > 0 || steps >= WAY_OUT_STEPS ? out[0] : wayOut(cells.flatMap(({ cell, first }) => onFrom(cell, first)), steps + 1);
  };
  const best = (wayOut(near, 1) ?? near.filter(({ cell }) => toAlly(cell) < here.toAlly).sort(byAlly)[0])?.first;
  const steps = best ? guardLethalFields([{ kind: "move", params: { target: best } }], { record, observation, view, payload, simConfig }) : [];
  return { entry, steps };
}

/** The neighbouring cells an actor at `from` could step onto now, in direction order. */
function adjacentOpenCells(from, { view, payload, baseTiles, actorId }) {
  const tileKinds = resolveTileKinds(view, payload);
  return DEFAULT_DELTAS.map(({ dx, dy }) => ({ x: from.x + dx, y: from.y + dy })).filter((cell) => isPassable(cell, tileKinds, baseTiles)
    && isDiagonalStepAllowed(from, cell, tileKinds, baseTiles) && !isOccupied(cell, view, actorId));
}

/** Keep a follower's own moves within `distance` of `center`; everything else stays. */
const YIELD_SALT = 457;

/** #457 — last turn's move was proposed from where the actor still stands, so core refused it. */
function moveWasRefused(entry, position, tick) {
  return Boolean(entry?.from && position && Number.isFinite(tick) && entry.tick === tick - 1
    && entry.from.x === position.x && entry.from.y === position.y);
}

/** #1104 — how many turns an actor takes a cell to be held by someone who can move and whom it does not see there now. */
const HELD_CELL_TURNS = 4;
/** #1168 — how many turns one that has given up a fight keeps off a cell it was knocked off on its way out. */
const KNOCKED_OFF_TURNS = 20;

/**
 * #1104 — the blocked cells an actor knows of besides those it sees now, by `"x,y"`: `{ id }` for something
 * that cannot move (a barrier, a chest) it has seen; `{ id, until }` for someone who can, for a few turns
 * after it saw them; `{ until }` for a cell its step was refused into twice running by someone it cannot see.
 * What it saw is known afresh once it looks at the cell again, or sees that actor elsewhere or fallen.
 */
function learnBlockers({ known, view, self, lastMove, knockedOff, tick, tileKinds, baseTiles }) {
  const seen = (view?.actors ?? []).filter((other) => other?.position && other.id !== self.id);
  const seenIds = new Set(seen.map((other) => other.id));
  // A corner can hide the cell diagonally beside it, so only one it could step into is looked at afresh.
  const looksAt = (cell) => chebyshev(self.position, cell) <= 1 && isDiagonalStepAllowed(self.position, cell, tileKinds, baseTiles);
  const learned = {};
  for (const [key, entry] of Object.entries(known ?? {})) {
    const [x, y] = key.split(",").map(Number);
    if (entry.until !== undefined && tick > entry.until) continue;
    if (entry.id === undefined || (!seenIds.has(entry.id) && !looksAt({ x, y }))) learned[key] = entry;
  }
  for (const other of seen) {
    if (!other.capabilities?.blocksMovement || other.lifecycle !== "alive" || other.raisedBy !== undefined) continue;
    learned[`${other.position.x},${other.position.y}`] = other.capabilities.canMove === false
      ? { id: other.id } : { id: other.id, until: tick + HELD_CELL_TURNS };
  }
  if (lastMove?.fresh && lastMove.refused >= 2 && !seen.some((other) => other.position.x === lastMove.to.x && other.position.y === lastMove.to.y)) {
    learned[`${lastMove.to.x},${lastMove.to.y}`] = { until: tick + HELD_CELL_TURNS };
  }
  if (knockedOff) learned[`${knockedOff.x},${knockedOff.y}`] = { until: tick + KNOCKED_OFF_TURNS };
  return learned;
}

/** #1168 — the cell a hit knocked an actor off last turn as it was stepping from it, or null. */
function knockedOffCell(entry, position, tick) {
  const stood = ({ x, y }) => x === position.x && y === position.y;
  return entry?.from && entry.to && entry.tick === tick - 1 && !stood(entry.from) && !stood(entry.to) ? entry.from : null;
}

/** The observation with the cells an actor knows are blocked marked on its movement grid. */
function withKnownBlockers(observation, known) {
  const keys = Object.keys(known ?? {});
  if (keys.length === 0 || !Array.isArray(observation?.tiles?.kinds)) return observation;
  const kinds = [...observation.tiles.kinds];
  const copied = new Set();
  for (const key of keys) {
    const [x, y] = key.split(",").map(Number);
    if (!kinds[y] || kinds[y][x] !== 0) continue;
    if (!copied.has(y)) { kinds[y] = [...kinds[y]]; copied.add(y); }
    kinds[y][x] = 1;
  }
  return { ...observation, tiles: { ...observation.tiles, kinds } };
}

/** #1104 — the step refused last turn and how many times running, a turn it yielded (#457) not counted;
 * `fresh` when last turn's own step was refused. Null when none was. */
function refusedStep(entry, position, tick) {
  if (moveWasRefused(entry, position, tick)) return entry.to ? { to: entry.to, refused: (entry.refused ?? 0) + 1, fresh: true } : null;
  return entry?.refused && !entry.from && entry.tick === tick - 1 ? { to: entry.to, refused: entry.refused } : null;
}

/** What next turn needs: whether this turn's move (#457) or take (#478) was refused, that it set a heal's range (#1117), or cast a pull into its own full pool to make room there (#1100); else null. */
function lastTurnEntry(action, record, tick, fromBack, previous) {
  const position = record?.position;
  if (action?.kind === "equip_affinity" && Number.isInteger(action.params?.stacks)) {
    const [kind, expression] = String(action.params.affinityKey).split(":");
    return restoresTarget({ kind, expression }) ? { tick, setsHeal: true } : null;
  }
  if (action?.kind === "move" && position) {
    const { x, y } = action.params?.target ?? {};
    const again = refusedStep(previous, position, tick);
    return { tick, from: { x: position.x, y: position.y }, to: { x, y }, ...(again?.to.x === x && again.to.y === y ? { refused: again.refused } : {}) };
  }
  if (action?.kind === "take") return { tick, take: { targetId: action.params.targetId, holdingId: action.params.holdingId,
    ...(fromBack ? { fromBack } : {}) } };
  if (action?.kind === "cast_affinity") {
    const slot = castableSlots(record).find((entry) => !action.params?.affinityKey || `${entry.kind}:${entry.expression}` === action.params.affinityKey);
    return slot && fillsFullPool(record, slot) ? { tick, primes: `${slot.kind}:${slot.expression}` } : null;
  }
  const refused = action?.kind === "wait" ? refusedStep(previous, position, tick) : null;
  return refused ? { tick, to: refused.to, refused: refused.refused } : null;
}

/** #1100: the pull this actor cast last turn into its own full pool, or null. */
const primerCast = (entry, tick) => (entry?.primes && entry.tick === tick - 1 ? entry.primes : null);

function keepProposalsNear(proposals, { center, distance }) {
  return proposals.filter((proposal) => proposal?.kind !== "move" || !proposal.params?.target
    || chebyshevDistance(proposal.params.target, center) <= distance);
}

/** Whether a pool can pay this price, now or once it has refilled. */
const canEverPay = (pool, price) => (pool?.current ?? 0) >= price || ((pool?.regen ?? 0) > 0 && (pool?.max ?? 0) >= price);

/**
 * #1141: whether this actor holds an attack it could ever use, now or after waiting for mana:
 * - an equipped push or pull that does not restore its target, at the intensity it runs at and the
 *   shortest range it can be set to (the one it runs at, for an actor that cannot equip);
 * - a packed one, at all it holds, as that is how it would be drawn;
 * - an equipped emit or draw that attacks and whose upkeep it can pay (#441 keeps a dearer one off for good).
 */
function holdsAnAttack(actorRecord, castManaBase) {
  if (actorRecord?.capabilities?.canCast === false) return false;
  const running = new Map(equippedSlots(actorRecord).map((slot) => [`${slot.kind}:${slot.expression}`, slot]));
  const canEquip = Boolean(actorRecord?.capabilities?.canEquip);
  return (actorRecord?.affinities ?? []).some((held) => {
    const key = `${held.kind}:${held.expression}`;
    const slot = running.get(key);
    const pool = castPool(actorRecord, held);
    if (isLastingAffinityExpression(held.expression)) {
      return Boolean(slot) && affinityRole(held.kind, held.expression) === "attack" && canEverPay(pool, affinityUpkeepMana({ castManaBase }, slot));
    }
    if (restoresTarget(held) || (!slot && !canEquip)) return false;
    const base = castManaBase?.[key];
    const { stacks = 1, intensity = 1 } = slot ?? held;
    return !Number.isFinite(base) || canEverPay(pool, actorCastManaPrice(base, slot && canEquip ? 1 : stacks, intensity));
  });
}

function buildCombatProposals({
  observation,
  payload,
  simConfig,
  view,
  actor,
  actorId,
  kinds,
  holdsPosition,
  rememberedContact,
  spentCasts,
  target = null,
  prefer = null,
}) {
  const combatKinds = kinds.filter((kind) => motivationHasCombatRole(kind));
  if (combatKinds.length === 0) return [];

  const record = resolveActorRecord(view, actorId, observation);
  const castManaBase = simConfig?.actionCosts?.castManaBase;
  const baseTiles = resolveBaseTiles(payload, view, simConfig);
  const tileKinds = resolveTileKinds(view, payload);
  if (!holdsAnAttack(record, castManaBase)) return [];
  const pursues = !holdsPosition && combatKinds.some(motivationPursues);
  // The slots it saw take nothing from `target` (learnSpentCasts).
  const spentOn = (other) => spentSlots(spentCasts, other.id);
  // The step toward `place`, or what clears the way there when only a structure is in it (#830).
  const approach = (place) => {
    const path = findPath(actor.position, place, tileKinds, baseTiles);
    if (path && path.length < 2) return [];
    const structure = structureInTheWay({ view, actor, place, path, tileKinds, baseTiles });
    if (!structure) return path ? [{ kind: "move", params: { target: path[1] } }] : [];
    const distance = chebyshev(actor.position, structure.position);
    const skip = spentOn(structure);
    const clearing = pursues
      ? buildAffinityCastProposal({ actor, actorRecord: record, hostile: { actor: structure, distance }, castManaBase, skip })
        ?? buildCastRangeProposal({ actorRecord: record, distance, castManaBase, skip })
      : null;
    if (clearing) return [clearing];
    const toStructure = distance > 1 ? findPath(actor.position, structure.position, tileKinds, baseTiles) : null;
    return toStructure ? [{ kind: "move", params: { target: toStructure[1] } }] : [];
  };

  // An adopted `defeat` goal names whom it fights (#1092); otherwise every threat in sight.
  const threats = target ? [target] : threatsLeft(view, actorId, payload);
  const armed = weapons(record).length > 0;
  // #1100: holding only pulls that would take nothing now, it does not chase; a lit emit or draw it keeps on.
  if (armed && weapons(record).every((slot) => takesNothingNow(record, slot, castManaBase))) {
    return threats.length > 0 && pursues ? holdFieldOn({ record, view, hostile: threats[0], tileKinds, baseTiles }) : [];
  }
  if (threats.length === 0) {
    // #516 — out of sight is not out of mind: an attacker walks to where it last saw one.
    return rememberedContact && pursues ? approach(rememberedContact.position) : [];
  }

  // #830: it goes for the nearest threat it has a weapon left for. A target it saw every one of
  // its casts take nothing from is passed over until it tries again.
  const hostile = threats.find((threat) => !armed || weaponsLeft(record, threat.actor.id, spentCasts, castManaBase).length > 0);
  if (!hostile) return [];

  const proposals = [];
  if (combatKinds.some((kind) => kind === "attacking" || kind === "defending")) {
    const skip = spentOn(hostile.actor);
    const cast = buildAffinityCastProposal({
      actor,
      actorRecord: record,
      hostile,
      castManaBase,
      skip,
      // #564: readings are not remembered on this path, so only what it reads of this hostile now.
      prefer: prefer ?? counterKinds({ kinds: (payload?.readings?.[hostile.actor.id] ?? []).map((item) => String(item.kind)) }),
    }) ?? buildCastRangeProposal({ actorRecord: record, distance: hostile.distance, castManaBase, skip });
    if (cast) proposals.push(cast);
  }
  if (hostile.distance > 1 && !holdsPosition) proposals.push(...approach(hostile.actor.position));
  // #1103: beside its target with nothing to cast, one that attacks by emit or draw keeps its field on it.
  if (proposals.length === 0 && pursues) return holdFieldOn({ record, view, hostile, tileKinds, baseTiles });
  return proposals;
}

/**
 * #1103 — an emit or draw attacks for as long as its target stands in it, so an attacker fighting with one
 * stays where it reaches: `wait` there, else the step to a neighbouring cell from which it does.
 * Nothing when no lit slot attacks, or no cell beside it would do.
 */
function holdFieldOn({ record, view, hostile, tileKinds, baseTiles }) {
  if (!record?.capabilities?.canCast || !record.position) return [];
  const reaches = (position) => projectActorFieldsAt([{ ...record, position }], hostile.actor.position)
    .some((field) => affinityRole(field.kind, field.expression) === "attack");
  if (reaches(record.position)) return [{ kind: "wait" }];
  const step = DEFAULT_DELTAS.map(({ dx, dy }) => ({ x: record.position.x + dx, y: record.position.y + dy }))
    .find((cell) => isPassable(cell, tileKinds, baseTiles) && !isOccupied(cell, view, record.id)
      && isDiagonalStepAllowed(record.position, cell, tileKinds, baseTiles) && reaches(cell));
  return step ? [{ kind: "move", params: { target: step } }] : [];
}

/**
 * #830: the structure that closes every way to `place` for this actor, or null while a way is open.
 * `path` is the route it planned: none when structures shut it out, or one through a raised barrier
 * (`findPath` routes through those when nothing else is open). Only a structure standing on a cell
 * closed to this actor counts: it walks over a chest, and through a barrier it raised itself.
 */
function structureInTheWay({ view, actor, place, path, tileKinds, baseTiles }) {
  if (!Array.isArray(tileKinds)) return null;
  const closed = (view?.actors ?? []).filter((other) => isInertStructure(other) && other.lifecycle === "alive"
    && other.capabilities.blocksMovement && other.position && (tileKinds[other.position.y]?.[other.position.x] ?? 0) !== 0);
  if (closed.length === 0) return null;
  const at = (cell) => closed.find(({ position }) => position.x === cell.x && position.y === cell.y);
  const opened = tileKinds.map((row, y) => (Array.isArray(row) ? row.map((kind, x) => (at({ x, y }) ? 0 : kind)) : row));
  const route = path ?? findPath(actor.position, place, opened, baseTiles) ?? [];
  return route.map(at).find(Boolean) ?? null;
}

export function createActorPersona({ initialState = ActorStates.IDLE, clock, seed: personaSeed, admitProposals, from } = {}) {
  const fsm = createActorStateMachine({ initialState, clock, from });
  // CR.6 — this persona holds NO state outside `fsm`. It used to cache
  // lastObservation / lastBaseTiles / lastSimConfig / lastAffinityEffects /
  // lastHazards here; none appeared in view(), so two Actors with identical
  // serialized views could decide differently, which is an A4 violation and
  // breaks deterministic replay. The decision is now a pure function of
  // (fsm state, event, payload) — everything decision-relevant arrives in the
  // payload, and everything carried is in view().
  //
  // Measured before removing: across the whole suite the caches were read 430
  // times and EVERY read came from a direct persona-test caller — none through
  // the runner, which supplies observation/baseTiles/simConfig/affinityEffects on
  // every DECIDE payload and never supplies `hazards` at all.

  function view() {
    return fsm.view();
  }

  function advance({ phase, event, payload = {}, tick } = {}) {
    if (!actorSubscribePhases.includes(phase) || !event) {
      const snapshot = view();
      return { ...snapshot, tick, actions: [], effects: [], telemetry: null };
    }
    const shouldEmitActions = event === "propose";
    const seen = resolveObservation(payload);
    // #1104 — what it learned when it decided, on the grid it plans on when it proposes.
    const knownBlockers = shouldEmitActions ? view().context.blockers?.[payload.actorId || seen?.actorId] : undefined;
    const observation = withKnownBlockers(seen, knownBlockers);
    if (observation !== seen && payload.observation === seen) payload = { ...payload, observation };
    if (knownBlockers) payload = { ...payload, knownBlockers };
    const observationView = resolveObservationView(observation);
    const simConfig = payload.simConfig || null;
    const baseTiles = resolveBaseTiles(payload, observationView, simConfig);

    const decidingActor = resolveActorRecord(observationView, payload.actorId || observation?.actorId, observation);
    if (shouldEmitActions && ["defeated", "exited"].includes(decidingActor?.lifecycle)) {
      return { ...view(), tick, actions: [], effects: [], telemetry: null };
    }
    // A COMMANDED actor (a player's turn) proposes exactly the command: motivations are
    // not consulted and the actor is not posed to the solver, because the decision has
    // already been made by whoever issued it. Legality stays with core.
    const commandProposals = shouldEmitActions && payload.command !== undefined
      ? buildCommandProposals({ command: payload.command, observationView, observation, actorId: payload.actorId })
      : null;
    // Phase 2b — a strategy the actor follows on its own turns. A mid-game order replaces
    // it and starts over at the first goal; the turn the order is given is spent taking it.
    const strategyActorId = payload.actorId || observation?.actorId;
    // #830 — what its casts did last turn, folded in on the turn it proposes.
    const spentCasts = shouldEmitActions && strategyActorId && !commandProposals
      ? learnSpentCasts(view().context.spentCasts?.[strategyActorId], payload.dealtCasts, tick, primerCast(view().context.moves?.[strategyActorId], tick))
      : null;
    // #1168 — how its fights are going, and whom it has given up on its own account (an order fights on).
    const stalemates = shouldEmitActions && strategyActorId && !commandProposals
      ? learnStalemates(view().context.stalemates?.[strategyActorId], { view: observationView, dealt: payload.dealtCasts }) : null;
    const givenUp = stalemates ? givenUpTargets(stalemates, { record: decidingActor,
      kinds: resolveActorMotivationKinds(observationView, strategyActorId, payload) }) : [];
    if (givenUp.length > 0) payload = { ...payload, givenUp };
    let strategyEntry = null;
    let strategyTurn = null;
    if (shouldEmitActions && strategyActorId) {
      const progress = view().context.strategies?.[strategyActorId];
      if (payload.strategyOrder !== undefined) {
        strategyEntry = { order: normalizeActorStrategy(payload.strategyOrder), goal: 0, status: STRATEGY_STATUS.ACTIVE };
      } else if (!commandProposals && decidingActor?.bondLapsed !== true) {
        // #408: a minion whose leader could not pay its upkeep follows no strategy or order (kept,
        // where it stood) and runs its own motivations until the bond holds again.
        strategyTurn = resolveStrategyTurn({ entry: progress, payload, observation, observationView, simConfig,
          actorId: strategyActorId, tick, baseTiles, personaSeed, spentCasts: spentCasts ?? {} });
        if (strategyTurn) strategyEntry = strategyTurn.entry;
      }
    }
    const followsStrategy = strategyTurn && strategyTurn.depth !== STRATEGY_DEPTH.NONE;
    // #516 — the sighting is kept when the actor decides and pursued when it proposes; both
    // events carry the same observation. A commanded actor keeps none.
    const contactEntry = event === "decide" && strategyActorId && payload.command === undefined
      ? { actorId: strategyActorId, entry: resolveContactEntry({ entry: view().context.contacts?.[strategyActorId],
        observationView, observation, actorId: strategyActorId, payload, tick }) }
      : null;
    const rememberedContact = shouldEmitActions && strategyActorId && !commandProposals
      && !resolveNearestHostile(observationView, strategyActorId)
      && !givenUp.includes(view().context.contacts?.[strategyActorId]?.targetId)
      ? view().context.contacts?.[strategyActorId] ?? null
      : null;
    const blockerEntry = event === "decide" && strategyActorId && decidingActor?.position
      ? { actorId: strategyActorId, entry: learnBlockers({ known: view().context.blockers?.[strategyActorId], view: observationView,
        self: decidingActor, lastMove: refusedStep(view().context.moves?.[strategyActorId], decidingActor.position, tick),
        knockedOff: givenUpTargets(view().context.stalemates?.[strategyActorId], { record: decidingActor,
          kinds: resolveActorMotivationKinds(observationView, strategyActorId, payload) }).length > 0
          ? knockedOffCell(view().context.moves?.[strategyActorId], decidingActor.position, tick) : null, tick, tileKinds: resolveTileKinds(observationView, payload), baseTiles }) }
      : null;
    // #1099 — a friendly actor's sighting of its ally, kept and used the same way.
    const allyEntry = event === "decide" && strategyActorId && payload.command === undefined
      ? { actorId: strategyActorId, entry: resolveAllyEntry({ entry: view().context.allies?.[strategyActorId],
        observationView, observation, actorId: strategyActorId, payload, tick }) }
      : null;
    const rememberedAlly = shouldEmitActions && strategyActorId && !commandProposals
      ? view().context.allies?.[strategyActorId] ?? null
      : null;
    // #251 — with no order and no strategy, an escort keeps to its ally before anything else.
    // #719, #1094: so does one whose strategy hands the turn over: no tactic fired, or its goals are
    // done, stalled, searching or not followed. A `follow` that keeps it near keeps it itself.
    const handsOver = strategyTurn && !strategyTurn.proposals && !strategyTurn.keepNear;
    const escortTurn = shouldEmitActions && strategyActorId && !commandProposals
      && (!strategyTurn || handsOver)
      && payload.strategyOrder === undefined
      ? resolveEscortTurn({ entry: view().context.escorts?.[strategyActorId], payload, observation,
        observationView, simConfig, actorId: strategyActorId, tick, baseTiles })
      : null;
    // #1119 — badly hurt, an actor that is not under orders or escorting breaks off its fight.
    const retreatTurn = shouldEmitActions && strategyActorId && !commandProposals && !escortTurn
      && !(followsStrategy && (strategyTurn.proposals || strategyTurn.keepNear)) && payload.strategyOrder === undefined
      ? resolveRetreatTurn({ entry: view().context.retreats?.[strategyActorId], payload, observation, observationView,
        simConfig, actorId: strategyActorId, baseTiles })
      : null;
    // #308 — with no order and no strategy, or one it has finished (#1094), a thinking actor adopts a goal of its own.
    const finished = handsOver && !strategyTurn.hasTactics && strategyTurn.entry.status === STRATEGY_STATUS.DONE;
    // #1109 — what an actor walking out by itself knows of the fields on its way, and whether it rests.
    const walksOut = shouldEmitActions && strategyActorId && !commandProposals && (!strategyTurn || finished) && !escortTurn
      && !retreatTurn?.proposals
      && payload.strategyOrder === undefined && !rememberedContact
      && headsForExit({ record: decidingActor, kinds: resolveActorMotivationKinds(observationView, strategyActorId, payload),
        threatened: Boolean(resolveNearestHostile(observationView, strategyActorId)) });
    const fieldEntry = walksOut ? view().context.fields?.[strategyActorId] ?? {} : null;
    const knownHarm = walksOut ? learnHarm(fieldEntry.harm, { record: decidingActor, observation, tick }) : null;
    const here = walksOut ? harmWhereItStands({ record: decidingActor, observation }) : null;
    const rest = walksOut ? restAfterField(fieldEntry.rest, { record: decidingActor, here }) : null;
    const rememberedHarm = walksOut ? harmToRemember(knownHarm, decidingActor.position) : {};
    const walkPayload = walksOut ? { ...payload, knownHarm } : payload;
    const resting = (proposals) => (rest ? restProposals(proposals, { record: decidingActor, here, knownHarm,
      view: observationView, payload, baseTiles }) : proposals);
    const cognitionTurn = shouldEmitActions && strategyActorId && !commandProposals && (!strategyTurn || finished)
      && !escortTurn && payload.strategyOrder === undefined
      ? resolveCognitionTurn({ entry: view().context.cognition?.[strategyActorId], payload: walkPayload, observation,
        observationView, simConfig, actorId: strategyActorId, tick, baseTiles, personaSeed,
        contact: view().context.contacts?.[strategyActorId], lastTurn: view().context.moves?.[strategyActorId] ?? null, rememberedAlly, spentCasts: spentCasts ?? {},
        paused: Boolean(retreatTurn?.proposals || rest) })
      : null;
    // #1105 — a patroller keeps the ring cell it is heading for until it gets there. So does a warden roaming its room (#1098).
    const mobilityKinds = shouldEmitActions && strategyActorId && !commandProposals
      ? resolveActorMotivationKinds(observationView, strategyActorId, payload) : [];
    const patrolHeading = mobilityKinds.includes("patrolling")
      || (mobilityKinds.length > 0 && roamsItsRoom(mobilityKinds, resolveActorRecord(observationView, strategyActorId, observation)))
      ? resolvePatrolHeading({ observation, payload, simConfig, 
        // #1098: one that stepped out of a hostile's way takes its round up again from where it is.
        previous: mobilityKinds.includes("stealthy") && !mobilityKinds.includes("patrolling")
          && resolveNearestHostile(observationView, strategyActorId) ? null : view().context.patrols?.[strategyActorId] ?? null })
      : undefined;
    let derivedProposals = [];
    let goalProposals = [];
    // Set when a goal gives no action but holds the actor within a distance of its ally.
    const keepNear = (followsStrategy && strategyTurn.keepNear) || escortTurn?.keepNear || null;
    // #1180 — whom its casts take nothing from, and its way out of their reach.
    const holdingBack = shouldEmitActions && strategyActorId && !commandProposals
      ? resolveHoldingBack({ known: view().context.heldBack?.[strategyActorId], record: decidingActor, kinds: mobilityKinds,
        view: observationView, observation, payload, baseTiles, simConfig, spentCasts, tick }) : null;
    let holdsBack = false;
    // #1120 — the field sources a reflexive actor flinched from lately.
    let flinches = shouldEmitActions && strategyActorId ? recentFlinches(view().context.flinches?.[strategyActorId], tick) : null;
    // #457 — a move refused last turn (the actor still stands where it proposed it from)
    // may yield this turn: in a crowd the cells it wants are taken first, turn after turn.
    // A seeded coin, not always, so two actors yielding to each other don't fall in step.
    const yieldsMove = shouldEmitActions && !commandProposals
      && moveWasRefused(view().context.moves?.[strategyActorId], decidingActor?.position, tick)
      && deterministicRandom(resolveActorRandomSeed(observationView, strategyActorId, payload, personaSeed),
        strategyActorId, tick, YIELD_SALT) < 0.5;
    if (shouldEmitActions) {
      // #1117 — whatever else it would do, an actor that is not commanded or under orders weighs a heal,
      // unless it is getting itself out of harm.
      // `goalProposals` are those a goal gave (#1132), kept apart from a retreat or a heal of the actor's own.
      let healsAllies = !commandProposals && !(followsStrategy && strategyTurn.proposals) && !retreatTurn?.proposals;
      if (commandProposals) derivedProposals = commandProposals;
      else if (followsStrategy && strategyTurn.proposals) derivedProposals = goalProposals = strategyTurn.proposals;
      else if (escortTurn?.proposals) derivedProposals = goalProposals = escortTurn.proposals;
      else if (retreatTurn?.proposals) derivedProposals = retreatTurn.proposals;
      else if (cognitionTurn?.proposals) derivedProposals = goalProposals = resting(cognitionTurn.proposals);
      else {
        const reflex = strategyActorId
          && resolveActorMotivationKinds(observationView, strategyActorId, payload).includes("reflexive")
          ? resolveReflex({ record: resolveActorRecord(observationView, strategyActorId, observation),
            observation, view: observationView, payload, baseTiles, tick, flinched: flinches })
          : { proposals: [], flinched: flinches };
        flinches = reflex.flinched;
        if (reflex.proposals.length > 0) healsAllies = false;
        derivedProposals = reflex.proposals.length > 0
          ? reflex.proposals
          : resting(buildMotivatedProposals({ observation, payload: { ...walkPayload, tick }, simConfig, personaSeed, rememberedContact, rememberedAlly, spentCasts: spentCasts ?? {}, patrolHeading,
            lastTurn: strategyActorId ? view().context.moves?.[strategyActorId] ?? null : null }));
        if (keepNear) derivedProposals = keepProposalsNear(derivedProposals, keepNear);
        // #1180 — a round of its room or a wait gives way to a step out of reach. A walk to the exit, the wait on it
        // that lets the actor leave, and a chase do not.
        holdsBack = Boolean(holdingBack?.entry.targetId) && reflex.proposals.length === 0;
        const strays = !actorCanExit(decidingActor) || mobilityPlacesActor(mobilityKinds);
        const steps = keepNear ? keepProposalsNear(holdingBack?.steps ?? [], keepNear) : holdingBack?.steps ?? [];
        const leaves = steps.length > 0 && actorCanExit(decidingActor)
          && chebyshevDistance(decidingActor.position, findExitFromTiles(baseTiles)) === 0;
        if (reflex.proposals.length === 0 && steps.length > 0 && !leaves
          && derivedProposals.every(({ kind }) => kind === "wait" || (kind === "move" && strays))) derivedProposals = goalProposals = steps;
      }
      if (healsAllies && isSelfDirected(observationView, strategyActorId, payload)) {
        const last = view().context.moves?.[strategyActorId];
        const heal = buildHealProposal({ actorRecord: decidingActor, view: observationView,
          castManaBase: simConfig?.actionCosts?.castManaBase, justSet: Boolean(last?.setsHeal) && last.tick === tick - 1 });
        // In a lethal field (#622) the guard gives back the step out instead of the cast.
        const [kept] = heal ? guardLethalFields([heal], { record: decidingActor, observation, view: observationView, payload, simConfig }) : [];
        const attacks = derivedProposals.some((proposal) => proposal.kind === "cast_affinity");
        if (kept === heal && heal) derivedProposals = attacks ? [...derivedProposals, heal] : [heal, ...derivedProposals];
      }
      // #516 — a move core would refuse for stamina is not proposed; with none left, the actor
      // waits, which is how stamina recovers.
      if (!commandProposals && derivedProposals.length > 0) {
        const movementStamina = simConfig?.actionCosts?.movementStamina;
        const affordable = derivedProposals.filter((proposal) => canAffordMove(proposal, decidingActor, movementStamina));
        derivedProposals = affordable.length > 0 ? affordable : [{ kind: "wait" }];
      }
      // An actor with a strategy always takes its turn, so its progress is always kept. #522 —
      // so does any actor with a motivation of its own that finds nothing it can do (boxed in,
      // say): it says it waits rather than nothing. Objects and the player's actor stay silent.
      if (derivedProposals.length === 0 && (strategyTurn || isSelfDirected(observationView, strategyActorId, payload))) derivedProposals = [{ kind: "wait" }];
      if (yieldsMove && derivedProposals[0]?.kind === "move") derivedProposals = [{ kind: "wait" }];
    }
    const { targetId: heldTarget, reason: heldReason, ...heldMemory } = holdingBack?.entry ?? {};
    const heldBack = holdingBack && { ...heldMemory, ...(holdsBack && derivedProposals.every(({ kind }) => kind === "wait" || kind === "move")
      ? { targetId: heldTarget, reason: heldReason } : {}) };
    // CR.6 — the Actor derives CANDIDATE proposals. Budget admissibility used to
    // be decided here by a local filterBudgetedProposals; the policy now lives in
    // personas/allocator/proposal-admissibility.js and reaches the Actor only as
    // the Allocator's own injected judge, wired by the runner.
    const candidates = !shouldEmitActions
      ? []
      : commandProposals
        || (Array.isArray(payload.proposals) && payload.proposals.length > 0 ? payload.proposals : derivedProposals);
    if (candidates !== derivedProposals) goalProposals = [];
    const budgetReceipt = payload.budgetReceipt || payload.budget?.receipt || payload.budget?.receiptArtifact || null;
    const budgetAllocation = payload.budgetAllocation || payload.budget?.allocation || null;
    const hasBudget = Boolean(budgetReceipt || budgetAllocation);
    if (hasBudget && typeof admitProposals !== "function") {
      // A budget arrived with nothing authorised to judge it. Silently admitting
      // everything is exactly the quiet degradation this program keeps removing
      // (PX.3's D-o: required and throwing, never a permissive default).
      const error = new Error(
        "Actor received a budget but no Allocator admissibility judge: budget admissibility is "
        + "Allocator policy (CR.6). Construct the Actor with `admitProposals` from the Allocator.",
      );
      error.code = "actor_admissibility_required";
      throw error;
    }
    const candidateProposals = hasBudget
      ? admitProposals(candidates, { budgetReceipt, budgetAllocation })
      : candidates;
    const actorIdForExit = payload.actorId || observation?.actorId || "actor";
    const actorRecordForExit = resolveActorRecord(observationView, actorIdForExit, observation)
      || resolveConfiguredActor(payload, actorIdForExit);
    const exit = actorCanExit(actorRecordForExit)
      ? resolveExit(payload, observationView, baseTiles, simConfig)
      : null;
    const runtimeDecisionEffect = shouldEmitActions && !commandProposals
      ? buildRuntimeDecisionEffect({
          payload: {
            ...payload,
            proposals: candidateProposals,
            clock,
          },
          observation,
          view: observationView,
          actorId: actorIdForExit,
          tick,
          baseTiles,
          exit,
          rememberedContact,
          goalProposals,
          retreats: Boolean(retreatTurn?.proposals),
          keepNear,
        })
      : null;
    if (shouldEmitActions && (!Array.isArray(candidateProposals) || candidateProposals.length === 0) && !runtimeDecisionEffect) {
      const snapshot = view();
      return { ...snapshot, tick, actions: [], effects: [], telemetry: null };
    }

    const runtimeCandidates = runtimeDecisionEffect?.envelope?.candidateActions;
    const transitionProposals = Array.isArray(candidateProposals) && candidateProposals.length > 0
      ? candidateProposals
      : Array.isArray(runtimeCandidates)
        ? runtimeCandidates.map((entry) => entry.action)
        : candidateProposals;
    // #524 — the deterministic path chooses before the turn is recorded, so the yield below
    // reads last turn's chosen action, not its first candidate.
    const baseActorId = payload.actorId || observation?.actorId || "actor";
    const baseIsMotivated = isEligibleActor(baseActorId, observationView, observation);
    const actions = [];
    const effects = [];
    const selectedRanks = new Map();
    const proposalList = Array.isArray(candidateProposals) ? candidateProposals : [];
    if (!runtimeDecisionEffect) {
      const candidatesByActor = new Map();
      for (let i = 0; i < proposalList.length; i += 1) {
        const proposal = proposalList[i];
        const proposalActorId = proposal.actorId || baseActorId;
        if (!isEligibleActor(proposalActorId, observationView, observation)) {
          continue;
        }
        const actorCandidates = candidatesByActor.get(proposalActorId) || [];
        const action = buildAction({
            tick,
            kind: proposal.kind || "custom",
            actorId: proposalActorId,
            personaRef: "actor",
            params: proposal.params || proposal,
        });
        if (!actorCandidates.some((candidate) => candidateSignature(candidate.action.kind, candidate.action.params)
          === candidateSignature(action.kind, action.params))) {
          actorCandidates.push({ id: String(i), action });
        }
        candidatesByActor.set(proposalActorId, actorCandidates);
      }
      for (const [actorId, candidateActions] of candidatesByActor) {
        const actor = resolveActor(observationView, actorId, observation);
        const actorRecord = resolveActorRecord(observationView, actorId, observation);
        const objective = buildActorDecisionObjective({
          actor, actorRecord, candidateActions,
          proposals: proposalList.filter((proposal) => (proposal.actorId || baseActorId) === actorId),
          motivationProfiles: resolveActorMotivationKinds(observationView, actorId, payload)
            .map((kind) => buildMotivationProfile(observationView, actorId, payload, kind)).filter(Boolean),
          visibleActors: withRememberedContact(resolveVisibleActors(observationView, actorId),
            actorId === strategyActorId ? rememberedContact : null),
          affinityFields: Array.isArray(observation?.affinityFields) ? observation.affinityFields : [],
          affinityContributions: observation?.affinityContributions,
          exit: actorCanExit(actorRecord) ? resolveExit(payload, observationView, baseTiles, simConfig) : null,
          tileKinds: resolveTileKinds(observationView, payload), baseTiles, goalProposals,
        });
        const winner = objective.candidates.reduce((best, row) =>
          compareDecisionRanks(row.rank, best.rank) > 0 ? row : best);
        const selected = candidateActions.find((candidate) => candidate.id === winner.candidateActionId);
        // #1000 — the ranking may choose a move that was not the first candidate; it yields too.
        if (yieldsMove && actorId === strategyActorId && selected.action.kind === "move") {
          actions.push(buildAction({ tick, kind: "wait", actorId, personaRef: "actor", params: {} }));
          continue;
        }
        actions.push(selected.action);
        // A command was not ranked against anything; it is classified as directed below.
        if (!commandProposals) selectedRanks.set(actorId, winner);
      }
    }
    const fsmPayload = {
      ...(shouldEmitActions && Array.isArray(transitionProposals) ? { ...payload, proposals: transitionProposals } : payload),
      ...(strategyEntry ? { strategyEntry: { actorId: strategyActorId, entry: strategyEntry } } : {}),
      ...(cognitionTurn ? { cognitionEntry: { actorId: strategyActorId, entry: cognitionTurn.entry } } : {}),
      ...(escortTurn ? { escortEntry: { actorId: strategyActorId, entry: escortTurn.entry } } : {}),
      ...(contactEntry ? { contactEntry } : {}),
      ...(shouldEmitActions && strategyActorId ? { retreatEntry: { actorId: strategyActorId, entry: retreatTurn?.entry ?? null } } : {}),
      ...(allyEntry ? { allyEntry } : {}),
      ...(blockerEntry ? { blockerEntry } : {}),
      ...(patrolHeading !== undefined ? { patrolEntry: { actorId: strategyActorId, entry: patrolHeading } } : {}),
      ...(flinches ? { flinchEntry: { actorId: strategyActorId, entry: flinches } } : {}),
      ...(shouldEmitActions && strategyActorId ? { fieldEntry: { actorId: strategyActorId,
        entry: { ...(Object.keys(rememberedHarm).length > 0 ? { harm: rememberedHarm } : {}), ...(rest ? { rest } : {}) } } } : {}),
      ...(shouldEmitActions && strategyActorId ? { heldBackEntry: { actorId: strategyActorId, entry: heldBack } } : {}),
      ...(stalemates ? { stalemateEntry: { actorId: strategyActorId, entry: stalemates } } : {}),
      ...(spentCasts ? { spentEntry: { actorId: strategyActorId, entry: spentCasts } } : {}),
      // #457 — where a move was proposed from, and #478 which holding a take claimed, so next
      // turn can tell it was refused.
      ...(shouldEmitActions && strategyActorId && !commandProposals ? { moveEntry: { actorId: strategyActorId,
        entry: lastTurnEntry(runtimeDecisionEffect ? transitionProposals?.[0]
          : actions.find((action) => action.actorId === strategyActorId), decidingActor, tick,
        takesFromBack(view().context.moves?.[strategyActorId], strategyActorId, observationView, tick), view().context.moves?.[strategyActorId]) } } : {}),
    };
    const result = fsm.advance(event, fsmPayload);
    if (!shouldEmitActions) {
      return { ...result, tick, actions: [], effects: [], telemetry: null };
    }

    if (runtimeDecisionEffect) {
      effects.push(runtimeDecisionEffect.solverEffect);
      result.context = {
        ...result.context,
        lastSolverRequest: runtimeDecisionEffect.solverEffect.request,
        lastRuntimeDecisionEnvelope: runtimeDecisionEffect.envelope,
      };
    }

    const log = payload.trace;
    if (log && baseIsMotivated) {
      actions.push(
        buildAction({
          tick,
          kind: "emit_log",
          actorId: baseActorId,
          personaRef: "actor",
          params: { severity: log.severity || "info", message: log.message || "actor_log" },
        }),
      );
    }

    if (payload.telemetry && baseIsMotivated) {
      actions.push(
        buildAction({
          tick,
          kind: "emit_telemetry",
          actorId: baseActorId,
          personaRef: "actor",
          params: { data: payload.telemetry },
        }),
      );
    }

    if (baseIsMotivated) {
      const fromEffects = buildRequestActionsFromEffects(payload.effects, {
        tick,
        personaRef: "actor",
        actorId: baseActorId,
        budgetRemaining: typeof payload?.budget?.effects === "number" ? payload.budget.effects : Number.MAX_SAFE_INTEGER,
      });
      actions.push(...fromEffects.actions);
    }

    // Report one intention per actor from the selected objective row. Solver
    // selections report later, when their selected candidate ID is available.
    const chosenByActor = new Map();
    for (const action of actions) {
      const actorId = action?.actorId;
      if (typeof actorId !== "string" || !actorId) continue;
      if (action.kind === "emit_log" || action.kind === "emit_telemetry") continue;
      if (!chosenByActor.has(actorId)) chosenByActor.set(actorId, action);
    }
    // A command and effect-only output have no selected row; the same classifier reads them.
    const intentions = [...chosenByActor.entries()].map(([actorId, action]) => buildActorIntention({
      actorId,
      ...(selectedRanks.has(actorId) ? {
        ...reportedIntent(selectedRanks.get(actorId)),
        ...castTargetOf(selectedRanks.get(actorId)),
      } : classifyActorIntent({
        action,
        actorPosition: resolveActor(observationView, actorId, observation)?.position,
        actorRecord: resolveActorRecord(observationView, actorId, observation),
        motivationProfile: buildMotivationProfile(observationView, actorId, payload),
        visibleActors: resolveVisibleActors(observationView, actorId),
        exit,
        directed: commandProposals !== null,
      })),
      tick,
    }));

    return {
      ...result,
      tick,
      actions,
      effects,
      intentions,
      telemetry: null,
    };
  }

  return {
    subscribePhases: actorSubscribePhases,
    advance,
    view,
  };
}
