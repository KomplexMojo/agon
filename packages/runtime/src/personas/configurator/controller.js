import { createConfiguratorStateMachine, ConfiguratorStates } from "./state-machine.js";
import { TickPhases } from "../_shared/tick-state-machine.mts";
import { buildSolverRequestEffect } from "../_shared/persona-helpers.mts";
import { attachConfiguratorServices } from "./configurator-services.js";

/** #931 — the Configurator's judgement of a harness change (pure; reads the authoring outcome). */
export { buildHarnessVerdict } from "./harness-verdict.js";
/** #933 — the Configurator's judgement of a harness injection against the live level, and its fairness (pure). */
export {
  DEFAULT_INJECTION_FAIRNESS,
  arrivalReach,
  buildInjectionVerdict,
  extractInjectedElement,
  freeInjectionId,
  judgeInjection,
} from "./harness-injection.js";
/** #934 — the Configurator's judgement of a seat's order and a lore beat: both free, all fairness (pure). */
export { DEFAULT_LORE_FAIRNESS, LORE_SUBJECT_KINDS, judgeLoreBeat, judgeOrder, seenSubjects } from "./harness-live.js";

/**
 * #1244 — recipe identity, lookup fit and composite expansion for building a level from recipes
 * (tracker #1242). Pure: the recipe catalogue (commands/recipe-catalogue.js) attaches the Allocator's prices.
 */
export {
  DELVER_PROFILE_SCHEMA_VERSION,
  RECIPE_ID_KINDS,
  RECIPE_LAYERS,
  delverFit,
  delverNeeds,
  describeEncounterRecipes,
  encounterRecipe,
  encounterRecipeNames,
  expandRecipeChoice,
  layerFitScore,
  parseRecipeId,
  profileDelver,
  recipeId,
} from "./recipe-lookup.js";
/** #1250 — whether a level can be beaten with its wardens acting: the route to play, and the verdict on the play (pure; the host plays it). */
export { CHALLENGE_STATUSES, judgeChallengePlay, prepareChallengeCheck } from "./challenge-check.js";
/**
 * #1247 — the build request a plan's recipe choices assemble to, and the fixed order a refused build
 * backs off in (tracker #1242). Pure: the host runs the request through the existing authoring path.
 */
export { LEVEL_BUILD_GOAL_TEXT, MAX_LEVEL_BUILD_BACKOFFS, assembleLevelBuildRequest, levelBuildQuoteKeys, nextBackoff, playerDelverSpec } from "./level-build-assembly.js";

export const configuratorSubscribePhases = Object.freeze([TickPhases.INIT, TickPhases.OBSERVE]);

export function createConfiguratorPersona({ initialState = ConfiguratorStates.UNINITIALIZED, clock, from } = {}) {
  const fsm = createConfiguratorStateMachine({ initialState, clock, from });
  const services = attachConfiguratorServices({ fsm });

  function view() {
    const snapshot = fsm.view();
    return { ...snapshot, context: { ...snapshot.context, ...services.serviceContext() } };
  }

  function advance({ phase, event, payload = {}, tick } = {}) {
    if (!configuratorSubscribePhases.includes(phase) || !event) {
      const snapshot = view();
      return { ...snapshot, tick, actions: [], effects: [], telemetry: null };
    }
    const result = fsm.advance(event, payload);
    const effects = [];
    const solverEffect = buildSolverRequestEffect({
      solverRequest: payload.solver || payload.solverRequest,
      intentRef: payload.intentRef,
      planRef: payload.planRef,
      personaRef: "configurator",
      targetAdapter: payload.targetAdapter,
    });
    if (solverEffect) {
      effects.push(solverEffect);
      result.context = { ...result.context, lastSolverRequest: solverEffect.request };
    }
    return {
      ...result,
      tick,
      actions: [],
      effects,
      telemetry: null,
    };
  }

  return {
    subscribePhases: configuratorSubscribePhases,
    advance,
    view,
    provideConfig: services.provideConfig,
    prepareLevelGen: services.prepareLevelGen,
    mapResources: services.mapResources,
    validate: services.validate,
    lock: services.lock,
    lockedConfig: services.lockedConfig,
    deriveRoomLayout: services.deriveRoomLayout,
    // CR.4 M5b.2f — layout feasibility, reached through the Director on the budget loop's
    // behalf (Option 1: the loop's sole counterpart is the Director).
    assessFeasibility: services.assessFeasibility,
    // D8.3 — the Director asks for room SHAPE instead of deriving it from card sizes itself.
    buildRoomDesign: services.buildRoomDesign,
    authorCandidates: services.authorCandidates,
    // configurator/actors (2026-08-18) — a build/run request's delver roster entry.
    authorDelverCandidate: services.authorDelverCandidate,
    authorMotivations: services.authorMotivations,
    composeStrategyRecipeMotivations: services.composeStrategyRecipeMotivations,
    authorActorEquipment: services.authorActorEquipment,
    equipOmissionWarnings: services.equipOmissionWarnings,
    configurationRecipe: services.configurationRecipe,
    configurationRecipeNames: services.configurationRecipeNames,
    describeConfigurationRecipes: services.describeConfigurationRecipes,
    expandConfigurationRecipe: services.expandConfigurationRecipe,
    normalizeMotivations: services.normalizeMotivations,
    normalizeActorDefinition: services.normalizeActorDefinition,
    normalizeActorRoster: services.normalizeActorRoster,
    prepareAuthoredActor: services.prepareAuthoredActor,
    assembleMovementStamina: services.assembleMovementStamina,
    // CR.7 / WP-5 — the BUILD-PLANE helpers. `orchestrate-build.js`, `kernel.js` and
    // `mixed-room-summary.js` imported these seven modules directly and were 11 allowlist rows.
    // Ungated, like `deriveRoomLayout` above: pure functions of their arguments that stamp no
    // provenance. See the import-block note in configurator-services.js.
    generateGridLayoutFromInput: services.generateGridLayoutFromInput,
    buildInteriorBarrierActors: services.buildInteriorBarrierActors,
    buildResourceEnclosureBarrierActors: services.buildResourceEnclosureBarrierActors,
    buildResourceEnclosureBarrierActorsForResources: services.buildResourceEnclosureBarrierActorsForResources,
    enclosureDurabilityForTokenValue: services.enclosureDurabilityForTokenValue,
    planResourceEnclosureCells: services.planResourceEnclosureCells,
    buildSimConfigArtifact: services.buildSimConfigArtifact,
    buildInitialStateArtifact: services.buildInitialStateArtifact,
    withTokenCosts: services.withTokenCosts,
    resolveAffinityEffects: services.resolveAffinityEffects,
    normalizeAffinityRulesArtifact: services.normalizeAffinityRulesArtifact,
    resolveAffinityRules: services.resolveAffinityRules,
    // AM.5 — the authored per-cast mana price, needed on the tick plane.
    resolveAffinityManaCost: services.resolveAffinityManaCost,
    resolveActorTurnCosts: services.resolveActorTurnCosts,
    buildAmbientAffinityPressure: services.buildAmbientAffinityPressure,
    resolveAffinityUpkeep: services.resolveAffinityUpkeep,
    // RB2.1 — room-profile assignment and affinity-hazard synthesis are Configurator policy.
    composeMixedRooms: services.composeMixedRooms,
    // RB2.2 — actor grouping, role inference, and placement are Configurator policy.
    placeActors: services.placeActors,
    // Z9.1 — object assignment and path-preserving placement are Configurator policy.
    prepareObjectPlacement: services.prepareObjectPlacement,
    completeObjectPlacement: services.completeObjectPlacement,
    // #300 — a built level's hazards and resources as placement requests, for `agon solve`.
    levelObjectRequests: services.levelObjectRequests,
    // #301 — relational placement constraints: the `--place` spec grammar and its canonical shape.
    parsePlacementConstraint: services.parsePlacementConstraint,
    // #1187 — a spec id (`guard`) or a built id (`guard-1`) in any field that names an actor.
    resolveActorRefs: services.resolveActorRefs,
    requireKnownStrategyTargets: services.requireKnownStrategyTargets,
    // #1199 — the players' seats of a run with no player: handed to the computer, or reported idle.
    autoplaySeats: services.autoplaySeats,
    idleSeats: services.idleSeats,
    normalizePlacementConstraints: services.normalizePlacementConstraints,
    // #867 — level objectives: the `--objective` spec grammar, and whether this level can satisfy them.
    parseObjectiveSpec: services.parseObjectiveSpec,
    checkLevelObjectives: services.checkLevelObjectives,
    withLevelObjectives: services.withLevelObjectives,
    // #304 — can this level's delver get out alive within a bounded number of turns? A report; `requireLevelWinnable` refuses.
    checkLevelWinnable: services.checkLevelWinnable,
    describeWinnable: services.describeWinnable,
    requireLevelWinnable: services.requireLevelWinnable,
    // #868 — carrying the player's character between levels: write it down as it leaves, seat it as it arrives.
    characterStateFromActor: services.characterStateFromActor,
    seatArrivingCharacter: services.seatArrivingCharacter,
    applyTorchActivation: services.applyTorchActivation,
    validateCharacterState: services.validateCharacterState,
    // #396 — how each tactic in the plan was handled, for the placement report.
    reportTactics: services.reportTactics,
    // #398 — tactics it knows (`ambush`) compiled into placement constraints, with a report row each.
    compileTactics: services.compileTactics,
    // #1186 — which of a tactic's creatures had to stand on the ring round a pickup, said on its row.
    noteOnRings: services.noteOnRings,
    // #402 — a tactic list it didn't author (the LLM's) checked before the build.
    validateTactics: services.validateTactics,
    // #956 — what a tactic themed to one kind adds, for the recipe catalogue to have priced.
    themedTacticAdditions: services.themedTacticAdditions,
    fitRetinues: services.fitRetinues,
    minionRolesOf: services.minionRolesOf,
    baitsOf: services.baitsOf,
    // A retinue's minions for a leader, as the build composes them (the character sheet prices them).
    composeRetinue: services.composeRetinue,
    retinueRoles: services.retinueRoles,
    fitTacticHazards: services.fitTacticHazards,
    // #1027 — a minefield's safe line, which dividers and cages leave open.
    minefieldOpenCells: services.minefieldOpenCells,
    // #983 — the boss room: picked and sized before the level is carved, checked once it stands.
    planBossRoom: services.planBossRoom,
    fitBossRoom: services.fitBossRoom,
    bossRoomBypassCells: services.bossRoomBypassCells,
    finishBossRoom: services.finishBossRoom,
    // #985 — the maze: read before the level is carved, sized to the rooms share, checked once it stands.
    planMaze: services.planMaze,
    fitMaze: services.fitMaze,
    mazeOpenCells: services.mazeOpenCells,
    finishMaze: services.finishMaze,
    // The hazard a minefield or shrine adds, as the build composes it (#651 prices one to size `--tactic auto`).
    composeFieldHazard: services.composeFieldHazard,
    // #302 — the cheapest emitters that make a region favour a kind by k; the caller brings the Allocator's quote.
    // `fieldConditionOptions` is its candidate list, for the ledger that measures Z3 on the same problem.
    fieldConditionOptions: services.fieldConditionOptions,
    planFieldCondition: services.planFieldCondition,
    parseFieldConditionSpec: services.parseFieldConditionSpec,
    seatFieldConditions: services.seatFieldConditions,
    finishFieldConditions: services.finishFieldConditions,
    describeFieldCondition: services.describeFieldCondition,
    // #263 — a hazard authored with no affinity gets one picked from the run seed.
    nameUnnamedHazardAffinities: services.nameUnnamedHazardAffinities,
    normalizeMotivationRulesArtifact: services.normalizeMotivationRulesArtifact,
    resolveMotivationRules: services.resolveMotivationRules,
    // CR.7 / WP-5 — the third card-model derivation; its siblings are `deriveRoomLayout` and
    // `buildRoomDesign` above, which `card-authoring.js` can now use instead of the internal.
    deriveLevelGenFromRoomCards: services.deriveLevelGenFromRoomCards,
    // CR.7 / WP-5 — level preview rendering, for the web level-builder adapter.
    buildLevelPreviewFromGuidanceSummary: services.buildLevelPreviewFromGuidanceSummary,
    buildLevelPreviewFromLevelGen: services.buildLevelPreviewFromLevelGen,
    buildLevelRenderArtifactsFromTiles: services.buildLevelRenderArtifactsFromTiles,
  };
}
