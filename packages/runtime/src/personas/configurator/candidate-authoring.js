/**
 * Candidate authoring — the Configurator assembles cards; the Allocator prices them.
 *
 * CR.9 M3. Every function here was previously inside
 * `personas/allocator/budget-fulfillment.js`, where the budget maximizer built its
 * own candidate cards, filled their vitals, and encoded configuration-validity rules
 * before pricing the result. That is the Configurator's chartered role — "configuration
 * assembly, validation, locking" — and doing it inside the Allocator is why the
 * Allocator had to import `configurator/cost-model.js` and
 * `configurator/motivation-loadouts.js` to finish the job. The registry entry
 * `allocator/judges-not-authors` was blocked on exactly this: the Allocator was not
 * pricing a config it did not author, it was authoring and then pricing its own.
 *
 * WHAT THIS MODULE OWNS
 *   - Card assembly: `cloneVitals`, `fillFlexibleDelverVitals`, `buildMinimumDelverCard`.
 *   - Structural validity: affinity prerequisites, movement stamina, motivation
 *     vocabulary.
 *   - Enumeration: which candidates exist at all, and in what order.
 *   - The `preference` tuple: the Configurator's ordering intent, published as opaque
 *     numbers so the Allocator can tie-break without learning that index 0 means
 *     "mana regen".
 *
 * WHAT IT DELIBERATELY DOES NOT OWN
 *   Prices. Nothing here imports the Allocator or reads a price list. The enumeration
 *   is bounded by the BudgetEnvelope's CAP — which it must see, or the search is
 *   unbounded and termination stops being structural — and by nothing else.
 *
 * TERMINATION. The bounds below are pure functions of `perUnitCapTokens`, so the
 * candidate list is finite by construction rather than by a timeout. The Allocator
 * asserts a backstop that must never fire; if it ever does, these bounds have stopped
 * being cap-derived, which is a real defect and should be loud.
 *
 * BEHAVIOR-PRESERVING. The enumeration order, the bounds, the fill rule and the
 * tie-break are reproduced exactly as the fused loop had them. Goldens are the gate.
 */
import { ACTOR_VIABILITY_FLOOR, DEFAULT_AFFINITY_EXPRESSION, DEFAULT_VITALS, ROOM_CARD_SIZE_IDS, VITAL_KEYS } from "../../contracts/domain-constants.js";
// CR.9 M4. These three were restated as local consts here and in the Allocator, on the
// reasoning that `contracts/artifacts.ts` cannot be imported by a runtime `.js` module.
// True, and beside the point: a runtime `.js` CONTRACTS module can be, so the protocol
// vocabulary now has one home and both halves of the exchange read the same values.
import {
  BUDGET_ENVELOPE_SCHEMA,
  CONFIGURATION_CANDIDATE_SCHEMA,
  SPEND_PROTOCOL_SCHEMA_VERSION,
} from "../../contracts/spend-protocol.js";
import { actorStrategyDepth, actorStrategyIgnoredParts } from "../actor/persona.js";
import { resolveAffinityManaCost, resolveAffinityUpkeep } from "./affinity-rules.js";
import { leftoverCategory } from "./unified-actors.js";
import { strategyTargets } from "./actor-refs.js";
import { normalizeMotivations } from "./motivation-loadouts.js";
import {
  assessActorLogicalValidity,
  requiresMovementStamina,
  resolveWorstCaseMoveCost,
} from "./logical-validation.js";

export { requiresMovementStamina, resolveWorstCaseMoveCost };

/**
 * Build the envelope the Configurator enumerates against.
 *
 * The Allocator calls this so the cap arrives in one shape rather than as three loose
 * numbers, and so `perUnitCapTokens` has one definition instead of being recomputed at
 * each call site (it was, twice, with the same `Math.floor` by coincidence).
 */
export function buildBudgetEnvelope({ capTokens, count = 1 } = {}) {
  const safeCap = Number.isInteger(capTokens) && capTokens > 0 ? capTokens : 0;
  const safeCount = Number.isInteger(count) && count > 0 ? count : 1;
  return {
    schema: BUDGET_ENVELOPE_SCHEMA,
    schemaVersion: SPEND_PROTOCOL_SCHEMA_VERSION,
    capTokens: safeCap,
    perUnitCapTokens: Math.floor(safeCap / safeCount),
    count: safeCount,
  };
}

export function cloneVitals(vitals = DEFAULT_VITALS) {
  return VITAL_KEYS.reduce((acc, key) => {
    const source = vitals?.[key] && typeof vitals[key] === "object"
      ? vitals[key]
      : DEFAULT_VITALS[key];
    const max = Number.isInteger(source?.max) ? source.max : DEFAULT_VITALS[key].max;
    const current = Number.isInteger(source?.current) ? source.current : max;
    const regen = Number.isInteger(source?.regen) ? source.regen : DEFAULT_VITALS[key].regen;
    acc[key] = {
      current: Math.max(0, current),
      max: Math.max(0, max),
      regen: Math.max(0, regen),
    };
    return acc;
  }, {});
}

export function hasNonStationaryMobilityMotivation(motivations = []) {
  return requiresMovementStamina({ motivations });
}

// ── AM.2b — movement stamina: the POOL, not just the regen ──────────────────
//
// The movement-stamina requirement existed before this and was enforced as
// `stamina.regen >= 1`, in three places, none of which touched `stamina.max`.
// `DEFAULT_VITALS.stamina` is `{0, 0, 0}`, and core's
// computeNextStaminaAfterRegen clamps to max — `min(current + regen, max)` — so
// with `max === 0` the regen never accumulates and stamina is permanently 0.
// core's applyMove then rejects every move with InsufficientStamina. The result:
// no actor authored through `agon create` could move, ever, in any run (F12).
//
// The rule was written against one SPELLING of the requirement (regen) rather
// than the capability it exists to guarantee (can this actor take a step?), so
// it passed while the capability was absent. Stated as a capability instead:
//
//   an actor whose motivation implies movement must be able to make the most
//   expensive single move it can (a diagonal) from a full pool, and one rest
//   turn must refill that pool.
//
// so the pool must cover one worst-case move and regen must refill it.
// Both derive from movementCost — no second constant to drift. Stamina
// regenerates every tick and twice over on a rest (#407), so at this floor a
// plain step costs less than the regen it gets back and walking never drains.

function isNonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
}

/**
 * Raise a card's stamina to the floor its motivation requires. Single origin —
 * every site that used to write `stamina.regen = max(regen, 1)` calls this, so
 * the pool and the regen can never again be set in one place and forgotten in
 * another. Pure: returns the mutated vitals object it was handed.
 *
 * The Allocator prices the result through the existing vitals price path; this
 * module still reads no price list.
 */
export function applyMovementStaminaFloor(vitals, card = null) {
  if (!vitals?.stamina || !requiresMovementStamina(card)) return vitals;
  const floor = resolveWorstCaseMoveCost(card?.capabilities?.movementCost);
  vitals.stamina.max = Math.max(vitals.stamina.max, floor);
  // #333: raise a pool below the floor up to the floor, never up to max: an authored starting
  // current above the floor is kept, as applyActorViabilityFloor keeps one.
  vitals.stamina.current = Math.max(vitals.stamina.current, Math.min(vitals.stamina.max, floor));
  // #371: the regen floor fills only an unset regen. A regen the author set (>= 1) still
  // refills the pool, just over more rest turns, and is kept as written.
  if (!(vitals.stamina.regen > 0)) vitals.stamina.regen = floor;
  return vitals;
}

/**
 * Raise a card's vitals to the floor an actor needs to be worth simulating, in place.
 *
 * Single origin, for the reason the movement floor states one function above: the last time a
 * floor in this file was applied field-by-field it "came to be enforced on `regen` and missed on
 * `max`". Every vital in ACTOR_VIABILITY_FLOOR gets max, current and regen raised together here,
 * so a future vital added to the constant cannot be half-applied.
 *
 * Raises, never lowers -- an author who asked for health 50 keeps 50. Stamina is untouched: its
 * floor is derived from movement, not from this constant.
 *
 * `keepRegen` names vitals whose regen stands as written, 0 included (#1173).
 *
 * The Allocator prices the result through the existing vitals path; this module reads no prices.
 */
export function applyActorViabilityFloor(vitals, { keepRegen = [] } = {}) {
  if (!vitals || typeof vitals !== "object") return vitals;
  for (const [key, floor] of Object.entries(ACTOR_VIABILITY_FLOOR)) {
    const vital = vitals[key];
    if (!vital || typeof vital !== "object") continue;
    const max = Math.max(Number.isInteger(vital.max) ? vital.max : 0, floor.max);
    const current = Number.isInteger(vital.current) ? vital.current : 0;
    vital.max = max;
    // Fill to the FLOOR, not to max. `current < max` is a damaged actor, and filling to max would
    // silently heal one: an author who wrote health 40/50 means 40, and this floor has no business
    // topping it up. Only a vital sitting below the floor gets brought up to it.
    vital.current = Math.max(current, Math.min(max, floor.max));
    if (!keepRegen.includes(key)) vital.regen = Math.max(Number.isInteger(vital.regen) ? vital.regen : 0, floor.regen);
  }
  return vitals;
}

// The presets whose cards `agon create` raises to the floor: the actor cards. Hazards,
// resources and barriers are authored on their own paths and never floored.
const VIABILITY_FLOOR_CATEGORIES = Object.freeze(["delver", "warden"]);

// #1173 (Darren, 2026-12-24): an enemy's healing goes with its power, so a warden may have none. A
// health or durability regen of 0 that its author wrote stands. A delver's is still raised: it has to
// recover between fights. Mana is not healing, and a caster without mana regen soon stops acting.
const HEALING_VITALS = Object.freeze(["health", "durability"]);
const mayLackHealing = (category, vital) => category === "warden" && HEALING_VITALS.includes(vital);

/** The healing vitals whose regen of 0 a warden's author wrote: the vital differs from its default. */
function authoredHealing(actor) {
  const category = leftoverCategory(actor);
  return HEALING_VITALS.filter((vital) => mayLackHealing(category, vital)
    && Number.isInteger(actor.vitals?.[vital]?.regen)
    && ["current", "max", "regen"].some((field) => actor.vitals[vital][field] !== DEFAULT_VITALS[vital][field]));
}

/**
 * Report, never raise: every delver or warden vital below ACTOR_VIABILITY_FLOOR in a
 * loaded InitialState. `agon create` applies the floor while authoring (above); a
 * hand-written level loaded for play is checked with this instead and played as
 * written. A vital the actor lacks counts as 0. A warden without healing is allowed (#1173).
 * Returns `[{ actorId, vital, field, value, floor }]`, empty when all clear.
 */
export function reportActorViabilityFloor(initialState) {
  const findings = [];
  const presentation = initialState?.presentation || {};
  for (const actor of Array.isArray(initialState?.actors) ? initialState.actors : []) {
    if (typeof actor?.id !== "string") continue;
    const category = presentation[actor.id]?.category;
    if (!VIABILITY_FLOOR_CATEGORIES.includes(category)) continue;
    for (const [vital, floor] of Object.entries(ACTOR_VIABILITY_FLOOR)) {
      for (const field of ["max", "regen"]) {
        if (field === "regen" && mayLackHealing(category, vital)) continue;
        const raw = actor.vitals?.[vital]?.[field];
        const value = Number.isFinite(raw) ? raw : 0;
        if (value < floor[field]) findings.push({ actorId: actor.id, vital, field, value, floor: floor[field] });
      }
    }
  }
  return findings;
}

/**
 * Report, never refuse (Phase 2b), per actor with a strategy:
 *   ignored         the parts its thinking motivation does not reach (goal_oriented follows
 *                   goals; tactics need strategy_focused or user_controlled; without
 *                   either the whole strategy is ignored)
 *   unknownTargets  actor ids the strategy names that are not in the level (those goals
 *                   stall when reached)
 * Returns `[{ actorId, depth, ignored?, unknownTargets? }]` for the actors with a finding.
 */
export function reportActorStrategies(initialState) {
  const findings = [];
  const strategies = initialState?.strategies || {};
  const actors = Array.isArray(initialState?.actors) ? initialState.actors : [];
  const ids = new Set(actors.map((actor) => actor?.id));
  for (const actor of actors) {
    const strategy = strategies[actor?.id];
    if (!strategy) continue;
    const motivations = Array.isArray(actor.motivations) ? actor.motivations : [];
    const ignored = actorStrategyIgnoredParts(strategy, motivations);
    const unknownTargets = [...new Set(strategyTargets(strategy).filter((id) => !ids.has(id)))];
    if (ignored.length === 0 && unknownTargets.length === 0) continue;
    findings.push({ actorId: actor.id, depth: actorStrategyDepth(motivations),
      ...(ignored.length > 0 ? { ignored } : {}), ...(unknownTargets.length > 0 ? { unknownTargets } : {}) });
  }
  return findings;
}

/**
 * Apply the requirements an actor's MOTIVATION implies to its vitals, in place.
 *
 * The card-level helpers above only run inside budget-driven candidate
 * enumeration. A plain `agon create` with no budget never enters that path, so its
 * actors kept `DEFAULT_VITALS` — stamina {0,0,0} — and could not move (F12).
 * Motivation is not known until it is patched onto the actor record, so this is
 * the funnel every authoring path passes through once the kind is resolved.
 *
 * Glue calls this; the Configurator decides. Configuration validity is chartered
 * Configurator authority (charter §288, "a mobility motivation requires
 * stamina") — that sentence has been in the charter with nothing enforcing the
 * part that matters.
 *
 * Accepts either shape a motivated entity carries in this codebase: the singular
 * `motivation: { kind }` patched onto InitialState actors, or the
 * `motivations: [{ kind }]` / `motivations: ["random"]` list the
 * Configurator's actor generator and the parsed CLI cards use. One function for
 * both, so the requirement cannot be enforced on one shape and missed on the
 * other — which is how it came to be enforced on `regen` and missed on `max`.
 *
 * @param {{archetype?: string, type?: string, motivation?: {kind?: string}, motivations?: Array, vitals?: object, capabilities?: object}} actor
 * @returns {boolean} true when the actor's vitals were raised.
 */
function collectMotivationKinds(actor) {
  const kinds = [];
  if (isNonEmptyString(actor?.motivation?.kind)) kinds.push(actor.motivation.kind);
  if (Array.isArray(actor?.motivations)) {
    actor.motivations.forEach((entry) => {
      const kind = typeof entry === "string" ? entry : entry?.kind;
      if (isNonEmptyString(kind)) kinds.push(kind);
    });
  }
  return kinds;
}

/**
 * AM.5/F14 — an actor that HOLDS an affinity must be able to express it.
 *
 * The same defect as F12, one vital over. `DEFAULT_VITALS.mana` is
 * `{0, 0, 0}`, so a `create`-authored actor carrying `water:push` had no mana
 * and every cast it proposed was refused `insufficient_affinity_mana`. The
 * Configurator already had the rule — `assessDelverStructure` reports
 * `affinity_requires_mana` — but, exactly like the stamina rule, it only ran
 * inside budget-driven candidate enumeration, so the plain path never saw it.
 *
 * The floor is the authored cost of one cast at the tier the actor holds, taken
 * from the rules artifact (AM.4), plus regen so the actor can cast again. A
 * pool sized to a cost we did not read would be a second price.
 */
export function applyAffinityDerivedVitalRequirements(actor) {
  const affinities = Array.isArray(actor?.affinities) ? actor.affinities : [];
  if (affinities.length === 0 || !actor?.vitals?.mana) return false;

  let required = 0;
  for (const affinity of affinities) {
    const kind = typeof affinity?.kind === "string" ? affinity.kind.trim().toLowerCase() : "";
    if (!kind) continue;
    const expression = typeof affinity?.expression === "string" && affinity.expression.trim()
      ? affinity.expression.trim().toLowerCase()
      : "push";
    const stacks = Number.isInteger(affinity?.stacks) && affinity.stacks > 0 ? affinity.stacks : 1;
    const intensity = Number.isInteger(affinity?.intensity) && affinity.intensity > 0 ? affinity.intensity : 1;
    const cost = resolveAffinityManaCost({ rules: null, kind, expression, stacks, intensity });
    if (Number.isInteger(cost) && cost > required) required = cost;
  }
  if (required <= 0) return false;

  const before = { ...actor.vitals.mana };
  // #371: the pool floor fills only an unset pool. A pool the author set stands even when it is
  // smaller than one cast: that affinity stays off, which is the author's call, not ours.
  if (!(actor.vitals.mana.max > 0)) {
    actor.vitals.mana.max = required;
    actor.vitals.mana.current = Math.max(actor.vitals.mana.current, actor.vitals.mana.max);
  }
  actor.vitals.mana.regen = Math.max(actor.vitals.mana.regen, 1);
  return (
    before.max !== actor.vitals.mana.max
    || before.current !== actor.vitals.mana.current
    || before.regen !== actor.vitals.mana.regen
  );
}

/**
 * #732 — the casts an actor holds but can never make: a push or pull whose price is above its
 * mana max (core never pays more than the pool holds, so the Actor falls through to a weaker slot
 * every turn). Reported, never raised: an authored pool stands (#371), and resizing is the
 * author's call. Only an actor with a motivation proposes casts; a barrier's alignment is not one.
 * Returns `[{ actorId, affinity, range, intensity, mana, manaMax }]` in held order.
 */
export function reportUnaffordableCasts(actor) {
  const affinities = Array.isArray(actor?.affinities) ? actor.affinities : [];
  const manaMax = actor?.vitals?.mana?.max;
  const acts = Array.isArray(actor?.motivations) && actor.motivations.length > 0;
  if (!acts || affinities.length === 0 || !Number.isInteger(manaMax)) return [];
  const report = [];
  for (const affinity of affinities) {
    const kind = typeof affinity?.kind === "string" ? affinity.kind.trim().toLowerCase() : "";
    const expression = typeof affinity?.expression === "string" && affinity.expression.trim()
      ? affinity.expression.trim().toLowerCase()
      : "push";
    if (!kind || (expression !== "push" && expression !== "pull")) continue;
    const range = Number.isInteger(affinity?.stacks) && affinity.stacks > 0 ? affinity.stacks : 1;
    const intensity = Number.isInteger(affinity?.intensity) && affinity.intensity > 0 ? affinity.intensity : 1;
    const mana = resolveAffinityManaCost({ rules: null, kind, expression, stacks: range, intensity });
    if (Number.isInteger(mana) && mana > manaMax) {
      report.push({ actorId: actor.id, affinity: `${kind}:${expression}`, range, intensity, mana, manaMax });
    }
  }
  return report;
}

/**
 * #1185 — the lasting affinities a trap holds but can never pay for: an emit or draw whose upkeep a
 * turn is above its mana max (no pool is a max of 0). Core switches it off on the first turn and only
 * brings it back when full mana can pay (#441), so it never does. Reported, never raised: the
 * authored pool stands. Returns `[{ actorId, affinity, range, intensity, upkeep, manaMax }]`.
 */
export function reportUnpayableUpkeep(actor) {
  const affinities = Array.isArray(actor?.affinities) ? actor.affinities : [];
  const manaMax = actor?.vitals?.mana?.max;
  if (!Number.isInteger(manaMax)) return [];
  const report = [];
  for (const affinity of affinities) {
    const kind = typeof affinity?.kind === "string" ? affinity.kind.trim().toLowerCase() : "";
    const expression = typeof affinity?.expression === "string" ? affinity.expression.trim().toLowerCase() : "";
    if (!kind) continue;
    const range = Number.isInteger(affinity?.stacks) && affinity.stacks > 0 ? affinity.stacks : 1;
    const intensity = Number.isInteger(affinity?.intensity) && affinity.intensity > 0 ? affinity.intensity : 1;
    const upkeep = resolveAffinityUpkeep({ rules: null, kind, expression, stacks: range, intensity });
    if (Number.isInteger(upkeep) && upkeep > manaMax) {
      report.push({ actorId: actor.id, affinity: `${kind}:${expression}`, range, intensity, upkeep, manaMax });
    }
  }
  return report;
}

/**
 * Glue-facing form of the viability floor, shaped like its two siblings so orchestrate-build
 * applies all three at one point rather than knowing which are card-level and which are actor-level.
 */
export function applyViabilityDerivedVitalRequirements(actor) {
  if (!actor || typeof actor !== "object" || Array.isArray(actor)) return false;
  if (!actor.vitals || typeof actor.vitals !== "object" || Array.isArray(actor.vitals)) {
    actor.vitals = cloneVitals();
  }
  for (const key of Object.keys(ACTOR_VIABILITY_FLOOR)) {
    if (!actor.vitals[key] || typeof actor.vitals[key] !== "object" || Array.isArray(actor.vitals[key])) {
      actor.vitals[key] = { ...DEFAULT_VITALS[key] };
    }
  }
  const before = JSON.stringify(actor.vitals);
  applyActorViabilityFloor(actor.vitals, { keepRegen: authoredHealing(actor) });
  return before !== JSON.stringify(actor.vitals);
}

const AUTHORED_ACTOR_FLOORS = Object.freeze([
  ["movement", applyMotivationDerivedVitalRequirements],
  ["cast", applyAffinityDerivedVitalRequirements],
  ["viability", applyViabilityDerivedVitalRequirements],
]);

/**
 * #371 — every floor `agon create` applies to an authored actor, in order, in place, and what
 * each did to a value someone set: reported, never changed in the dark. A delver's or warden's
 * vital is written whole (`health:20:0`), so one that differs from DEFAULT_VITALS in any field was
 * set in all of them, a regen of 0 included (#1018). One at its default counts as unset and is
 * filled silently. A warden's health or durability regen of 0 is kept (#1173). The build makes barriers itself, so on other actors a default value is unset.
 * Returns `[{ actorId, vital, field, set, built, floor }]` for the max and regen fields.
 */
export function applyAuthoredActorVitalFloors(actor) {
  // #939: "set" means what the author wrote, before ANY floor ran. A value an earlier floor raised
  // from the default is not authored, so a later floor must not report it as set.
  const authored = JSON.parse(JSON.stringify(actor?.vitals || {}));
  const changed = (vital, field) => Number.isInteger(authored[vital]?.[field])
    && authored[vital][field] !== DEFAULT_VITALS[vital][field];
  const writtenWhole = VIABILITY_FLOOR_CATEGORIES.includes(leftoverCategory(actor));
  const wasSet = (vital, field) => changed(vital, field) || (writtenWhole && Number.isInteger(authored[vital]?.[field])
    && ["current", "max", "regen"].some((other) => changed(vital, other)));
  const raised = new Map();
  for (const [floor, apply] of AUTHORED_ACTOR_FLOORS) {
    const before = JSON.parse(JSON.stringify(actor?.vitals || {}));
    apply(actor);
    for (const vital of VITAL_KEYS) {
      for (const field of ["max", "regen"]) {
        const built = actor?.vitals?.[vital]?.[field];
        if (!wasSet(vital, field) || built === before[vital]?.[field]) continue;
        // One row for each field, from what was written to what was built, however many floors raised it.
        raised.set(`${vital}.${field}`, { actorId: actor.id, vital, field, set: authored[vital][field], built, floor });
      }
    }
  }
  return [...raised.values()];
}

export function applyMotivationDerivedVitalRequirements(actor) {
  const kinds = collectMotivationKinds(actor);
  if (kinds.length === 0) return false;
  if (!actor.vitals || typeof actor.vitals !== "object" || Array.isArray(actor.vitals)) {
    actor.vitals = cloneVitals();
  }
  if (!actor?.vitals?.stamina) actor.vitals.stamina = { ...DEFAULT_VITALS.stamina };
  const card = {
    type: actor.archetype || actor.type,
    motivations: kinds,
    capabilities: actor.capabilities,
  };
  if (!requiresMovementStamina(card)) return false;
  const before = { ...actor.vitals.stamina };
  applyMovementStaminaFloor(actor.vitals, card);
  return (
    before.max !== actor.vitals.stamina.max
    || before.current !== actor.vitals.stamina.current
    || before.regen !== actor.vitals.stamina.regen
  );
}

/**
 * Spend leftover room on stamina, then mana. Pure, applied exactly once per candidate.
 *
 * The odd token goes to stamina because mana costs 2 and stamina 1, so an odd
 * remainder is otherwise unspendable — that asymmetry is load-bearing for goldens.
 */
export function fillFlexibleDelverVitals(vitals, remainingTokens) {
  const next = cloneVitals(vitals);
  let remaining = Number.isInteger(remainingTokens) ? remainingTokens : 0;
  if (remaining <= 0) {
    return next;
  }
  if (remaining % 2 === 1) {
    next.stamina.max += 1;
    next.stamina.current = next.stamina.max;
    remaining -= 1;
  }
  if (remaining <= 0) {
    return next;
  }
  const manaIncrease = Math.floor(remaining / 2);
  if (manaIncrease > 0) {
    next.mana.max += manaIncrease;
    next.mana.current = next.mana.max;
  }
  return next;
}

/**
 * The affinities an actor card carries, with defaults applied (#282): its `affinities`
 * list, or else its single `affinity` at the default expression and one stack, which is
 * what the Director's summary pick gives the built actor. Reading only `affinities` priced
 * a singular-affinity card without its affinity, so a budget fill overshot its own receipt.
 */
export function readCardAffinities(card) {
  if (Array.isArray(card?.affinities) && card.affinities.length > 0) return card.affinities;
  const kind = typeof card?.affinity === "string" ? card.affinity.trim() : "";
  return kind ? [{ kind, expression: DEFAULT_AFFINITY_EXPRESSION, stacks: 1 }] : [];
}

/** The smallest card that still satisfies the author's hard requirements. */
export function buildMinimumDelverCard(card) {
  const next = {
    ...card,
    vitals: cloneVitals(card?.vitals),
  };
  const affinities = readCardAffinities(card);

  if (affinities.length > 0) {
    next.vitals.mana.max = Math.max(next.vitals.mana.max, 1);
    next.vitals.mana.current = next.vitals.mana.max;
    next.vitals.mana.regen = Math.max(next.vitals.mana.regen, 1);
  }
  applyMovementStaminaFloor(next.vitals, card);
  applyActorViabilityFloor(next.vitals);

  return next;
}

/**
 * Does this card's explicit configuration contradict what it needs to function?
 *
 * Returns `{ code, path, message }` issues. This is the check the Allocator used to
 * run by importing `configurator/cost-model.js#validateAffinityPrereqs` directly —
 * the crossing CR.9 M3 removes. The Allocator still decides what a conflict MEANS for
 * a budget (it raises the infeasibility error); it no longer decides what a conflict IS.
 */
export function assessDelverStructure({ card, path = "delver" } = {}) {
  return assessActorLogicalValidity({ card, path });
}

/**
 * Order the goal tuple. Director/Configurator intent — `optimizationGoals` names
 * which vital to favour when two candidates cost the same — turned into positions.
 * The Allocator receives only the positions.
 */
function resolveDelverGoalOrder(goals = []) {
  const ordered = [];
  const list = goals === undefined || goals === null
    ? []
    : Array.isArray(goals) ? goals : [goals];
  list.forEach((goal) => {
    if (goal?.kind === "maximize_vital_max" && goal?.vital === "mana") {
      ordered.push("mana_max");
      return;
    }
    if (goal?.kind === "maximize_vital_regen" && goal?.vital === "mana") {
      ordered.push("mana_regen");
    }
  });
  if (ordered.length > 0) return ordered;
  return ["mana_max", "mana_regen"];
}

function preferenceTuple(goals, vitals) {
  return goals.map((goal) => (
    goal === "mana_regen" ? vitals.mana.regen : vitals.mana.max
  ));
}

function buildCandidate({ candidateId, card, vitals, affinities, normalizedMotivations, preference }) {
  return {
    schema: CONFIGURATION_CANDIDATE_SCHEMA,
    schemaVersion: SPEND_PROTOCOL_SCHEMA_VERSION,
    candidateId,
    // The card keeps the AUTHORED motivations, because this object is what flows
    // downstream if the candidate wins. Only `priceable` carries the normalized form.
    card: { ...card, vitals },
    priceable: {
      normalizedMotivations,
      affinities,
      vitals,
    },
    preference,
  };
}

/**
 * DECISION (c), settled 2026-08-04: the author refuses; the pricer does not coerce.
 *
 * `normalizeMotivations` detects `conflicting_kind` and exclusive-group violations.
 * The old pricing path called it and then threw `ok`/`errors` away, returning
 * `value || []` — so a delver asking to be both `stealthy` and `friendly` was silently
 * coerced into one of them on every card priced, and the budget maximizer then grew
 * that coerced card. Nothing anywhere reported it.
 *
 * Refusing HERE is the narrow, honest fix: a card whose motivations contradict each
 * other never becomes a ConfigurationCandidate, so the Allocator never prices it and
 * the maximizer leaves the card at its authored size. The legacy raw-data pricing
 * paths (spend ledgers, selection spend, glue) still coerce; that residue is recorded
 * in `allocator/spend-proposal.js` and is NOT closed by this milestone.
 */
function normalizedMotivationsOrNull(card) {
  const raw = card?.motivations || card?.traits?.motivations;
  const result = normalizeMotivations(raw);
  return result.ok ? (result.value || []) : null;
}

/**
 * Enumerate the delver cards worth pricing under this envelope.
 *
 * BOUNDS ARE CAP-DERIVED, which is what makes the search finite:
 *   maximumManaRegen = floor(sqrt(perUnitCap / 5)) + 2
 *   maximumMana      = floor(perUnitCap / 2) + baseManaMax
 * Both were derived in the Allocator before M3; they are configuration-shape
 * decisions ("how big could this card usefully get"), not pricing.
 */
export function proposeDelverCandidates({ card, envelope, optimizationGoals = [], path = "delver" } = {}) {
  const perUnitCap = Number.isInteger(envelope?.perUnitCapTokens) ? envelope.perUnitCapTokens : 0;
  if (perUnitCap <= 0) return [];

  const normalizedMotivations = normalizedMotivationsOrNull(card);
  if (normalizedMotivations === null) return [];

  const goals = resolveDelverGoalOrder(optimizationGoals);
  const baseVitals = cloneVitals(card?.vitals);
  const affinities = readCardAffinities(card);

  if (affinities.length > 0) {
    baseVitals.mana.max = Math.max(baseVitals.mana.max, 1);
    baseVitals.mana.current = baseVitals.mana.max;
    baseVitals.mana.regen = Math.max(baseVitals.mana.regen, 1);
  }
  applyMovementStaminaFloor(baseVitals, card);
  applyActorViabilityFloor(baseVitals);

  const maximumManaRegen = Math.max(
    baseVitals.mana.regen,
    Math.floor(Math.sqrt(Math.max(0, perUnitCap) / 5)) + 2,
  );
  const maximumMana = Math.max(
    baseVitals.mana.max,
    Math.floor(Math.max(0, perUnitCap) / 2) + baseVitals.mana.max,
  );

  const candidates = [];
  for (let manaRegen = baseVitals.mana.regen; manaRegen <= maximumManaRegen; manaRegen += 1) {
    for (let manaMax = baseVitals.mana.max; manaMax <= maximumMana; manaMax += 1) {
      const vitals = cloneVitals(baseVitals);
      vitals.mana.max = manaMax;
      vitals.mana.current = manaMax;
      vitals.mana.regen = manaRegen;
      candidates.push(buildCandidate({
        candidateId: `${path}#r${manaRegen}m${manaMax}`,
        card,
        vitals,
        affinities,
        normalizedMotivations,
        preference: preferenceTuple(goals, vitals),
      }));
    }
  }
  return candidates;
}

/**
 * Revise a candidate to absorb the room the Allocator reports as still unspent.
 *
 * This is the second half of the propose/judge round trip, and it exists as a
 * round trip because the fill amount is a function of the candidate's PRICE: the
 * Configurator cannot compute it up front without pricing, which is the one thing it
 * must not do. So the Allocator judges, publishes `remainingTokens`, and asks the
 * author to revise. The Allocator still never assembles a card.
 */
export function reviseDelverCandidate({ candidate, remainingTokens, optimizationGoals = [], path = "delver" } = {}) {
  if (!candidate?.priceable?.vitals) return null;
  const goals = resolveDelverGoalOrder(optimizationGoals);
  const vitals = fillFlexibleDelverVitals(candidate.priceable.vitals, remainingTokens);
  return buildCandidate({
    candidateId: `${candidate.candidateId}+fill`,
    card: candidate.card,
    vitals,
    affinities: candidate.priceable.affinities,
    normalizedMotivations: candidate.priceable.normalizedMotivations,
    preference: preferenceTuple(goals, vitals),
  });
}

/**
 * Enumerate the room cards worth pricing.
 *
 * `sizeFlexible` decides whether the author is offering every supported size or
 * standing on the one requested. The `preference` tuple is the size index, which is
 * how both Allocator consumers tie-break — the maximizer prefers the LARGER index at
 * equal cost, the feasibility assessor the SMALLER. Same enumeration, two selection
 * policies, and the selection policy is the Allocator's.
 */
export function proposeRoomCandidates({ card, sizeFlexible = false, path = "room" } = {}) {
  const requestedSize = String(card?.roomSize || card?.size || "medium").trim().toLowerCase();
  const sizes = sizeFlexible === true ? ROOM_CARD_SIZE_IDS : [requestedSize];

  const candidates = [];
  sizes.forEach((roomSize, sizeIndex) => {
    if (!ROOM_CARD_SIZE_IDS.includes(roomSize)) return;
    candidates.push({
      schema: CONFIGURATION_CANDIDATE_SCHEMA,
      schemaVersion: SPEND_PROTOCOL_SCHEMA_VERSION,
      candidateId: `${path}#${roomSize}`,
      card: { ...card, size: roomSize, roomSize },
      priceable: {
        normalizedMotivations: [],
        affinities: Array.isArray(card?.affinities) ? card.affinities : [],
        vitals: {},
      },
      preference: [sizeIndex],
    });
  });
  return candidates;
}
