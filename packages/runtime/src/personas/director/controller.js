import { createDirectorStateMachine, DirectorStates } from "./state-machine.js";
import { TickPhases } from "../_shared/tick-state-machine.mts";
import { buildSolverRequestEffect } from "../_shared/persona-helpers.mts";
import { createAllocatorPersona } from "../allocator/persona.js";
import { createConfiguratorPersona } from "../configurator/persona.js";
import { requireClock, UNUSED_CLOCK } from "../_shared/require-clock.js";
import { attachDirectorServices } from "./director-services.js";
import { parseTactic, normalizeTactics, tacticBudgetPools, pickSeededTactics } from "./tactics.js";
import {
  INTENT_ENVELOPE_SCHEMA as INTENT_SCHEMA,
  PLAN_ARTIFACT_SCHEMA,
} from "../../contracts/artifacts.ts";


function isNonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function resolveIntentEnvelope(payload) {
  if (payload?.intentEnvelope && typeof payload.intentEnvelope === "object") {
    return payload.intentEnvelope;
  }
  if (payload?.intent && typeof payload.intent === "object" && payload.intent.meta) {
    return payload.intent;
  }
  return null;
}

function resolveIntentRef(payload, intentEnvelope) {
  const ref = payload?.intentRef;
  if (ref && typeof ref === "object") {
    return ref;
  }
  if (isNonEmptyString(ref)) {
    return { id: ref, schema: INTENT_SCHEMA, schemaVersion: 1 };
  }
  if (intentEnvelope?.meta?.id) {
    return {
      id: intentEnvelope.meta.id,
      schema: intentEnvelope.schema || INTENT_SCHEMA,
      schemaVersion: intentEnvelope.schemaVersion || 1,
    };
  }
  return null;
}

function buildPlanArtifactFromIntent({ intentEnvelope, intentRef, runId, clock, tick }) {
  if (!intentRef) return null;
  const goal = intentEnvelope?.intent?.goal;
  const objectiveDescription = isNonEmptyString(goal) ? goal : `Objective for ${intentRef.id}`;
  const tags = Array.isArray(intentEnvelope?.intent?.tags) ? intentEnvelope.intent.tags.slice() : [];
  const hints = intentEnvelope?.intent?.hints && typeof intentEnvelope.intent.hints === "object"
    ? { ...intentEnvelope.intent.hints }
    : null;
  const resolvedRunId = runId || intentEnvelope?.meta?.runId || "run_director";
  // PX.3: no wall-clock fallback. createDirectorStateMachine already ran
  // requireClock, so a constructed Director always has one — the old ternary could
  // only ever fire on a path that construction rejects, while quietly licensing a
  // defaulted clock into the PERSISTED PlanArtifact's createdAt if one ever opened.
  const createdAt = requireClock(clock, "director")();
  return {
    schema: PLAN_ARTIFACT_SCHEMA,
    schemaVersion: 1,
    meta: {
      id: `plan_${resolvedRunId}_${Number.isFinite(tick) ? tick : 0}`,
      runId: resolvedRunId,
      createdAt,
      producedBy: "director",
      correlationId: intentRef.id,
    },
    intentRef,
    plan: {
      objectives: [
        {
          id: "objective_1",
          description: objectiveDescription,
          priority: 1,
        },
      ],
      ...(tags.length > 0 ? { theme: { tags } } : {}),
    },
    ...(hints ? { directives: hints } : {}),
  };
}

function resolvePlanArtifact({ event, payload, tick, clock }) {
  const intentEnvelope = resolveIntentEnvelope(payload);
  const intentRef = resolveIntentRef(payload, intentEnvelope);
  if (payload?.planArtifact) {
    const planRef = payload.planRef || {
      id: payload.planArtifact.meta?.id,
      schema: payload.planArtifact.schema,
      schemaVersion: payload.planArtifact.schemaVersion,
    };
    return { planArtifact: payload.planArtifact, planRef, intentRef };
  }
  if (event !== "ingest_intent") {
    return { planArtifact: null, planRef: payload?.planRef ?? null, intentRef };
  }
  const planArtifact = buildPlanArtifactFromIntent({
    intentEnvelope,
    intentRef,
    runId: payload?.runId,
    clock,
    tick,
  });
  if (!planArtifact) {
    return { planArtifact: null, planRef: payload?.planRef ?? null, intentRef };
  }
  const planRef = {
    id: planArtifact.meta?.id,
    schema: planArtifact.schema,
    schemaVersion: planArtifact.schemaVersion,
  };
  return { planArtifact, planRef, intentRef };
}

const LAYOUT_POOL_ID = "rooms";
const HAZARD_PROPOSAL_KIND = "hazard_proposal";
const ARTIFACT_PROPOSAL_KIND = "artifact_proposal";
const DEFAULT_ARTIFACT_VITAL_KEY = "health";
const DEFAULT_ARTIFACT_DELTA = 10;

/**
 * For each room hint that carries an affinity, emit one hazard_proposal effect.
 * The budgetCeiling is derived from the layout pool share of the total budget.
 */
function buildHazardProposalEffects({ intentEnvelope, planRef, personaRef = "director" }) {
  const hints = intentEnvelope?.intent?.hints;
  if (!hints || typeof hints !== "object") return [];
  const rooms = Array.isArray(hints.rooms) ? hints.rooms : [];
  const affinityRooms = rooms
    .map((room, idx) => ({ room, idx }))
    .filter(({ room }) => typeof room?.affinity === "string" && room.affinity.trim().length > 0);
  if (affinityRooms.length === 0) return [];

  const budgetTokens = Number.isInteger(hints.budgetTokens) && hints.budgetTokens > 0
    ? hints.budgetTokens
    : 0;
  // CR.1 — the Director ASKS the Allocator for a split; it does not define one.
  // This used to call computeBudgetPools out of a module that lived in the Director's
  // own folder, which is how budget-allocation policy came to have a second origin.
  // The call goes through the Allocator's PUBLIC controller (persona.js), so it is a
  // controller-to-controller call, not a persona-internal import.
  const pools = budgetTokens > 0
    ? createAllocatorPersona({ clock: UNUSED_CLOCK }).pricing.budgetPools({ budgetTokens }).pools
    : [];
  const layoutPool = pools.find((p) => p.id === LAYOUT_POOL_ID);
  const budgetCeiling = layoutPool ? layoutPool.tokens : 0;

  return affinityRooms.map(({ room, idx }) => ({
    kind: HAZARD_PROPOSAL_KIND,
    affinity: room.affinity.trim(),
    roomIndex: idx,
    budgetCeiling,
    personaRef,
    ...(planRef ? { planRef } : {}),
  }));
}

/**
 * For each affinity-tagged room, emit one artifact_proposal effect.
 * Higher-affinity rooms receive a proportionally higher budgetCeiling.
 * Total artifact spend is capped by hints.dungeonBreakdown.artifacts.
 */
function buildArtifactProposalEffects({ intentEnvelope, planRef, personaRef = "director" }) {
  const hints = intentEnvelope?.intent?.hints;
  if (!hints || typeof hints !== "object") return [];
  const rooms = Array.isArray(hints.rooms) ? hints.rooms : [];
  const affinityRooms = rooms
    .map((room, idx) => ({ room, idx }))
    .filter(({ room }) => typeof room?.affinity === "string" && room.affinity.trim().length > 0);
  if (affinityRooms.length === 0) return [];

  const artifactBudget =
    typeof hints.dungeonBreakdown === "object" &&
    hints.dungeonBreakdown !== null &&
    Number.isInteger(hints.dungeonBreakdown.artifacts) &&
    hints.dungeonBreakdown.artifacts > 0
      ? hints.dungeonBreakdown.artifacts
      : 0;

  const perRoomBudget =
    artifactBudget > 0 ? Math.floor(artifactBudget / affinityRooms.length) : 0;

  return affinityRooms.map(({ room, idx }) => {
    const vitalKey = typeof room.artifactVitalKey === "string" && room.artifactVitalKey
      ? room.artifactVitalKey
      : DEFAULT_ARTIFACT_VITAL_KEY;
    const delta = perRoomBudget > 0 ? perRoomBudget : DEFAULT_ARTIFACT_DELTA;
    const vitals = Array.isArray(room.artifactVitals) && room.artifactVitals.length > 0
      ? room.artifactVitals
      : [{ key: vitalKey, delta }];
    return {
      kind: ARTIFACT_PROPOSAL_KIND,
      affinity: room.affinity.trim(),
      roomIndex: idx,
      vitals,
      permanent: room.artifactPermanent === true,
      budgetCeiling: perRoomBudget,
      personaRef,
      ...(planRef ? { planRef } : {}),
    };
  });
}

// Phases this persona listens to (others are ignored).
// #396 — the tactic vocabulary a plan carries. Pure readers, ungated: they stamp nothing.
export { PLAN_TACTIC_IDS, AUTO_TACTIC } from "./tactics.js";
/** #933 — the authoring request that drafts one injected element alone (pure). */
export { draftInjectionRequest, INJECTION_DRAFT_ROOM } from "./harness-injection.js";
/** #1245 — the level-build contract (tracker #1242): the model's tools and prompt, its choices checked, the plan they become. Pure. */
export {
  LEVEL_BUILD_CHOICE_PARAMETERS,
  LEVEL_BUILD_LAYERS,
  LEVEL_BUILD_MAX_CHOICES,
  LEVEL_BUILD_TOOLS,
  buildLevelBuildPlan,
  buildLevelBuildPrompt,
  levelBuildTools,
  normalizeLevelBuildChoices,
} from "./level-build-plan.js";

export const directorSubscribePhases = Object.freeze([TickPhases.DECIDE]);

// Phase-aware Director persona wrapper. Pure/deterministic; no IO.
export function createDirectorPersona({ initialState = DirectorStates.UNINITIALIZED, clock, from } = {}) {
  const fsm = createDirectorStateMachine({ initialState, clock, from });

  // Shared by both planes: resolve the plan for this event, then move the FSM.
  function advanceWithPlan(event, payload = {}, tick) {
    const resolved = resolvePlanArtifact({ event, payload, tick, clock });
    const payloadWithPlan = resolved.planRef
      ? { ...payload, planRef: resolved.planRef, planArtifact: resolved.planArtifact, intentRef: resolved.intentRef ?? payload.intentRef }
      : payload;
    const result = fsm.advance(event, payloadWithPlan);
    return { result, resolved, payloadWithPlan, planArtifact: resolved.planArtifact };
  }

  const services = attachDirectorServices({
    fsm,
    advanceWithPlan: (event, payload) => advanceWithPlan(event, payload),
    clock,
    // CR.4 M5b.2b — the Director answers the Orchestrator's pricing questions by asking
    // the Allocator, never by computing them. Injected as a factory rather than imported
    // inside director-services.js so this file stays the persona's only Allocator seam:
    // the call already above (hazard pool split, CR.1) goes through the same public barrel.
    //
    // Per-call construction, with the CALLER's price list, is deliberate. A persona built
    // once without one would answer every question against the DEFAULT price list, and a
    // silently defaulted price is still a well-formed number — nothing would report it.
    createAllocator: (options = {}) => createAllocatorPersona({ clock: UNUSED_CLOCK, ...options }),
    // D8.3 — the same seam for room geometry. `configurator/persona.js` is the PUBLIC
    // barrel, already not an allowlist row, so asking here does not launder the crossing
    // the way reaching into `configurator/card-model.js` did: that import is deleted, and
    // no new one replaces it. Constructed once rather than per call, unlike the Allocator:
    // `deriveRoomLayout` and `buildRoomDesign` are stateless, ungated and take no policy
    // input, so there is no caller-supplied value a shared instance could silently default.
    createConfigurator: () => createConfiguratorPersona({ clock: UNUSED_CLOCK }),
  });

  function view() {
    const snapshot = fsm.view();
    return { ...snapshot, context: { ...snapshot.context, ...services.serviceContext() } };
  }

  function advance({ phase, event, payload = {}, tick } = {}) {
    if (!directorSubscribePhases.includes(phase)) {
      const snapshot = view();
      return { ...snapshot, actions: [], effects: [], artifacts: [], telemetry: null };
    }
    if (!event) {
      const snapshot = view();
      return { ...snapshot, actions: [], effects: [], artifacts: [], telemetry: null };
    }
    const { result, resolved, payloadWithPlan } = advanceWithPlan(event, payload, tick);
    const effects = [];
    const artifacts = [];
    const solverEffect = buildSolverRequestEffect({
      solverRequest: payload.solver || payload.solverRequest,
      intentRef: payloadWithPlan.intentRef,
      planRef: payloadWithPlan.planRef,
      personaRef: "director",
      targetAdapter: payload.targetAdapter,
    });
    if (solverEffect) {
      effects.push(solverEffect);
      result.context = { ...result.context, lastSolverRequest: solverEffect.request };
    }
    if (resolved.planArtifact) {
      artifacts.push(resolved.planArtifact);
    }
    if (event === "ingest_intent") {
      const resolvedEnvelope = resolveIntentEnvelope(payload);
      const hazardEffects = buildHazardProposalEffects({
        intentEnvelope: resolvedEnvelope,
        planRef: payloadWithPlan.planRef,
        personaRef: "director",
      });
      effects.push(...hazardEffects);
      const artifactEffects = buildArtifactProposalEffects({
        intentEnvelope: resolvedEnvelope,
        planRef: payloadWithPlan.planRef,
        personaRef: "director",
      });
      effects.push(...artifactEffects);
    }
    return {
      ...result,
      tick,
      actions: [],
      effects,
      artifacts,
      telemetry: null,
    };
  }

  return {
    advance,
    view,
    subscribePhases: directorSubscribePhases,
    beginBuild: services.beginBuild,
    currentPlan: services.currentPlan,
    currentRound: services.currentRound,
    mapPool: services.mapPool,
    // D8.1 — level geometry for callers that want no BuildSpec (the preview path).
    deriveLevelGen: services.deriveLevelGen,
    // CR.4 M5b.2e — summary → cardSet; the budget loop used to do this by importing
    // `summary-selections.js`.
    buildCardSet: services.buildCardSet,
    // CR.7 / WP-5 — card-set TRANSLATION for authoring and preview surfaces. Ungated, unlike
    // `buildCardSet` directly above: these read/normalize a card set the caller already holds
    // and stamp nothing. `cardSetFromSummary` is an ungated sibling of `buildCardSet` on
    // purpose — read the long note in director-services.js before using either.
    resolveSummary: services.resolveSummary,
    normalizeCard: services.normalizeCard,
    cardSetFromSummary: services.cardSetFromSummary,
    // CR.7 / WP-5 — budget trimming for ui-flow. GATED: it decides which selections
    // survive, and the result reaches a BuildSpec.
    enforceBudget: services.enforceBudget,
    assembleBuildSpec: services.assembleBuildSpec,
    // CR.4 M5b.2b — the Orchestrator's budget loop asks the Director for these; the
    // Director asks the Allocator. One counterpart for the loop, one owner for pricing.
    resolveTileCosts: services.resolveTileCosts,
    allocateBudget: services.allocateBudget,
    evaluateSelectionSpend: services.evaluateSelectionSpend,
    prepareLayoutBudgetFit: services.prepareLayoutBudgetFit,
    completeLayoutBudgetFit: services.completeLayoutBudgetFit,
    fitLayoutToBudget: services.fitLayoutToBudget,
    evaluateLayoutSpend: services.evaluateLayoutSpend,
    // CR.4 M5b.2f — layout feasibility; the Director derives the levelGen, the Configurator
    // returns the verdict.
    assessFeasibility: services.assessFeasibility,
    // #396 — the authored tactic list, read and checked against the tactics that exist.
    parseTactic,
    normalizeTactics,
    tacticBudgetPools,
    // #401 — `--tactic auto`: a seeded tactic mix.
    pickSeededTactics,
  };
}
