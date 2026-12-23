/**
 * Authored build pipelines — the runtime-owned domain builds behind the CLI's
 * authoring commands. Two entry points over a shared Director-routed spine:
 *   - runAuthoringBuild  (create/configure, P2.3.2): adds Configurator input prep
 *     (grid sizing, hazard placement, resource mapping, maximize flag) and actor
 *     motivation patching.
 *   - runPlanBuild        (*-plan commands, P2.3.3): the plain build with neither.
 *
 * agon-impl previously reimplemented these pipelines inline (agentAuthoringCommand
 * and the five *-plan handlers): assemble the BuildSpec → [Configurator prep] →
 * orchestrateBuild → post-process. That is the same pipeline the kernel already
 * owns for llm-plan. This module hosts it so the CLI keeps only arg parsing,
 * maximize, summary/request assembly, and host IO; the domain build runs here.
 *
 * Translation runs through the Director controller (never its buildspec-assembler
 * internal): the IntentEnvelope is synthesized at this boundary and the build
 * round opened with beginBuild before assembleBuildSpec, exactly as the kernel's
 * llm-plan path does (P2.1b). No persona-internal import, so no new boundary
 * violation.
 *
 * The three post-processors moved here from the adapter. attachMixedRoomAssembliesToBuildResult
 * is also exported because the adapter's logMixedRoomAssembliesFromBuildResult still
 * calls it; applyAuthoringSection and applyMotivationToInitialStateActors are internal
 * to these pipelines.
 */
import { validateBuildSpec } from "../contracts/build-spec.js";
import { summarizeMixedRoomAssemblies } from "./mixed-room-summary.js";
import { orchestrateBuild } from "./orchestrate-build.js";
import { createDirectorPersona } from "../personas/director/persona.js";
import { createConfiguratorPersona } from "../personas/configurator/persona.js";
import { INTENT_ENVELOPE_SCHEMA } from "../contracts/artifacts.ts";

// Matches the kernel's local SCHEMAS.intent (commands/kernel.js); the Director's
// beginBuild only needs a well-formed envelope object, and the plan it drafts is
// discarded here (the persisted plan comes from orchestrateBuild's map-build-spec,
// P2.1c), so the literal is sufficient and avoids a .js -> .ts import.

function isNonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
}

export function applyAuthoringSection(spec, authoring, commandName) {
  if (!authoring) {
    return;
  }
  spec.authoring = authoring;
  const validation = validateBuildSpec(spec);
  if (!validation.ok) {
    throw new Error(`${commandName} build spec failed: ${validation.errors.join("; ")}`);
  }
}

export function attachMixedRoomAssembliesToBuildResult(buildResult) {
  const assemblies = summarizeMixedRoomAssemblies(buildResult?.simConfig?.layout?.data?.rooms);
  if (buildResult?.affinitySummary && typeof buildResult.affinitySummary === "object") {
    buildResult.affinitySummary = {
      ...buildResult.affinitySummary,
      mixedRoomAssemblies: assemblies,
    };
  }
  return assemblies;
}

// Extract the primary motivation string from a parsed delver/warden card's
// `motivations` array. Delver cards append a synthetic "user_controlled" tag
// (see parseDelverSpec) alongside the actual requested motivation, so that
// tag must be excluded when resolving the single motivation.kind value the
// runtime persona layer reads (resolveActorMotivationKind expects
// actor.motivation.kind — see packages/runtime/src/personas/actor/controller.js).
function resolvePrimaryCardMotivation(card) {
  const motivations = resolveCardMotivations(card);
  return motivations[0] || null;
}

/** Full authored motivation list, excluding user_controlled, in order, de-duplicated. */
function resolveCardMotivations(card) {
  const raw = Array.isArray(card?.motivations) ? card.motivations : [];
  const kinds = [];
  const seen = new Set();
  for (const entry of raw) {
    const kind = typeof entry === "string" ? entry : entry?.kind;
    if (!kind || kind === "user_controlled") continue;
    if (seen.has(kind)) continue;
    seen.add(kind);
    kinds.push(kind);
  }
  return kinds;
}

// agon_create/agon_configure accept --delver/--warden "motivation=<kind>" but
// orchestrateBuild (packages/runtime) does not carry that value through onto
// the actor records it writes into InitialStateArtifact — it is only used
// authoring-side for cost calculation (hasNonStationaryMobilityMotivation /
// requiresMovementStamina). Patch `motivation: { kind }` onto each actor here,
// matched by archetype + base-id prefix back to the parsed CLI card that
// produced it. InitialStateArtifactV1.actors entries are not a closed/enumerated
// key set (packages/runtime/src/contracts/artifacts.ts), so adding this field
// does not require a schemaVersion bump.
export function applyMotivationToInitialStateActors(initialState, { parsedDelvers = [], parsedWardens = [] } = {}) {
  const actors = Array.isArray(initialState?.actors) ? initialState.actors : [];
  if (actors.length === 0) {
    return;
  }

  const cardsByArchetype = {
    delver: parsedDelvers.map((entry) => ({
      baseId: entry?.value?.id,
      motivation: resolvePrimaryCardMotivation(entry?.value),
      motivations: resolveCardMotivations(entry?.value),
    })).filter((entry) => isNonEmptyString(entry.baseId) && isNonEmptyString(entry.motivation)),
    warden: parsedWardens.map((entry) => ({
      baseId: entry?.value?.id,
      motivation: resolvePrimaryCardMotivation(entry?.value),
      motivations: resolveCardMotivations(entry?.value),
    })).filter((entry) => isNonEmptyString(entry.baseId) && isNonEmptyString(entry.motivation)),
  };

  if (cardsByArchetype.delver.length === 0 && cardsByArchetype.warden.length === 0) {
    return;
  }

  actors.forEach((actor) => {
    const cards = cardsByArchetype[actor?.archetype];
    if (!cards || cards.length === 0) {
      return;
    }
    const match = cards.find((card) => actor.id === card.baseId || actor.id.startsWith(`${card.baseId}-`));
    if (match) {
      actor.motivation = { kind: match.motivation };
      actor.motivations = Array.isArray(match.motivations) && match.motivations.length > 0
        ? [...match.motivations]
        : [match.motivation];
      // NOTE (AM.2b): what this motivation requires of the actor's vitals is NOT
      // applied here. It is applied in build/orchestrate-build.js, before the
      // Allocator prices the actor list. Raising a vital at this point — after
      // pricing — would give the actor something the budget never paid for.
    }
  });
}

/**
 * Assemble a BuildSpec through the Director controller — the spine shared by the
 * authoring build (create/configure) and the plain *-plan builds. Synthesize the
 * IntentEnvelope at this boundary, open the build round with beginBuild, then
 * assembleBuildSpec (which fronts buildspec-assembler). Mirrors the kernel's
 * llm-plan path (P2.1b). Throws on failure.
 *
 * Returns the WHOLE round — `{intent, plan, spec}` — not just the spec (CR.3).
 * It previously returned `built.spec` and threw the plan away, and its own doc
 * comment called that "a discarded draft plan". Downstream, map-build-spec.js then
 * constructed a SECOND Director from the finished spec to generate the plan that
 * actually persists, so the artifact stamped as the causal
 * `IntentEnvelope → PlanArtifact → BuildSpec` chain had never driven anything: it
 * was reconstructed afterwards from the finished product. Returning the round makes
 * the persisted lineage the real one.
 */
function assembleSpecThroughDirector({ summary, commandName, runId, createdAt, budgetArtifact, priceListArtifact }) {
  const source = `cli-${commandName}`;
  const director = createDirectorPersona({ clock: () => createdAt });
  // #396: the Director reads the authored tactics; the list rides in the plan's directives.
  const tactics = director.normalizeTactics(summary?.tactics);
  const intentEnvelope = {
    schema: INTENT_ENVELOPE_SCHEMA,
    schemaVersion: 1,
    meta: { id: `intent_${runId}`, runId, createdAt, producedBy: "cli" },
    source,
    intent: {
      goal: isNonEmptyString(summary?.goal) ? summary.goal : `author ${runId}`,
      ...(tactics.length > 0 ? { hints: { tactics } } : {}),
    },
  };
  const { planArtifact } = director.beginBuild(intentEnvelope, { runId });
  const built = director.assembleBuildSpec({
    summary,
    runId,
    createdAt,
    source,
    budgetArtifact: budgetArtifact || undefined,
    priceListArtifact: priceListArtifact || undefined,
  });
  if (!built.ok || !built.spec) {
    throw new Error(`${commandName} build spec failed: ${built.errors.join("; ")}`);
  }
  return { spec: built.spec, plan: planArtifact, intent: intentEnvelope };
}

/**
 * The plain authored build behind the *-plan commands (room/hazard/resource/
 * delver/warden-plan): Director-routed spec assembly → authoring section →
 * orchestrateBuild → mixed-room post-process. No Configurator input prep and no
 * motivation patching — those are authoring-only (create/configure). The CLI
 * keeps per-entity summary + authoring-section assembly and all writing.
 *
 * @returns {{ spec: object, buildResult: object, requestArtifact: (object|null) }}
 */
export async function runPlanBuild(input = {}) {
  const {
    summary,
    authoring,
    requestArtifact = null,
    commandName,
    runId,
    createdAt,
    budgetArtifact = null,
    priceListArtifact = null,
    placeObjects,
    solverDecisions,
  } = input;

  const { spec, plan, intent } = assembleSpecThroughDirector({
    summary, commandName, runId, createdAt, budgetArtifact, priceListArtifact,
  });
  applyAuthoringSection(spec, authoring, commandName);

  const buildResult = await orchestrateBuild({
    spec,
    producedBy: `cli-${commandName}`,
    // CR.3: the plan this build persists is the one the Director drafted above,
    // not a second Director's reconstruction from the finished spec.
    directorRound: { intent, plan },
    // #296: the host's solver round trip for the Configurator's object placement.
    placeObjects,
    solverDecisions,
  });
  attachMixedRoomAssembliesToBuildResult(buildResult);

  return { spec: buildResult.spec, buildResult, requestArtifact };
}

/**
 * The authoring domain build (create/configure). Adds Configurator input prep
 * (grid sizing, hazard placement, resource mapping, maximize flag) and actor
 * motivation patching around the shared Director-routed spine. Input is the CLI's
 * assembled, wide bag; the CLI retains parse/maximize/summary+request construction
 * and all writing (plus the dry-run branch — "don't write, emit summary" is a
 * decision on the returned buildResult, so no dryRun flag is needed here).
 *
 * @returns {{ spec: object, buildResult: object, requestArtifact: (object|null) }}
 */
export async function runAuthoringBuild(input = {}) {
  const {
    summary,
    authoring,
    requestArtifact = null,
    commandName,
    runId,
    createdAt,
    budgetArtifact = null,
    priceListArtifact = null,
    rooms = [],
    floorTiles = [],
    hazards = [],
    resources = [],
    movementStamina,
    maximizeBudget = false,
    parsedDelvers = [],
    parsedWardens = [],
    placement = [],
    tactics = [],
    objectives,
    favour = [],
    winnable,
    seed,
    placeObjects,
    solverDecisions,
  } = input;

  const { spec, plan, intent } = assembleSpecThroughDirector({
    summary: tactics.length > 0 ? { ...summary, tactics } : summary,
    commandName, runId, createdAt, budgetArtifact, priceListArtifact,
  });

  // Configurator owns input preparation (P2.2/P2.3.1): grid sizing, hazard
  // placement, and resource mapping run behind the persona's CONFIG-plane surface.
  // A real assembly round, so the clock is the build's own timestamp — not a
  // marker (PX.3). createdAt is already threaded through this function.
  const configurator = createConfiguratorPersona({ clock: () => createdAt });
  configurator.provideConfig(spec.configurator?.inputs || {});
  // #396: the build seed, when one is given, so the level can be rebuilt exactly.
  const existingLevelGen = spec.configurator?.inputs?.levelGen || {};
  spec.configurator.inputs.levelGen = configurator.prepareLevelGen({
    existingLevelGen: Number.isSafeInteger(seed) ? { ...existingLevelGen, seed } : existingLevelGen,
    rooms,
    floorTiles,
    hazards,
  });
  if (maximizeBudget) {
    spec.configurator.inputs.maximizeBudget = true;
  }
  if (Array.isArray(resources) && resources.length > 0) {
    spec.configurator.inputs.resources = configurator.mapResources(resources);
  }
  if (movementStamina !== undefined) {
    spec.configurator.inputs.movementStamina = structuredClone(movementStamina);
  }
  // #301 — relational placement constraints, in the Configurator's canonical shape.
  const placementConstraints = configurator.normalizePlacementConstraints(placement);
  if (placementConstraints.length > 0) {
    spec.configurator.inputs.placement = placementConstraints;
  }
  // #867 — level objectives, parsed by the Configurator's grammar; checked once the roster is built.
  if (Array.isArray(objectives) && objectives.length > 0) {
    spec.configurator.inputs.objectives = structuredClone(objectives);
  }

  // #302 — rooms asked to favour a kind, parsed by the Configurator's grammar; it seats the emitters once the level's own hazards stand.
  if (favour.length > 0) {
    spec.configurator.inputs.favour = structuredClone(favour);
  }

  // CR.2 / #280 — the Configurator validates and locks the assembled config inside
  // orchestrateBuild, which every build path runs, so a config it rejects fails the build
  // here as it does for `agon build`, `agon llm-plan` and the *-plan commands.

  applyAuthoringSection(spec, authoring, commandName);

  const buildResult = await orchestrateBuild({
    spec,
    producedBy: `cli-${commandName}`,
    // CR.3 — see runPlanBuild.
    directorRound: { intent, plan },
    placeObjects,
    solverDecisions,
  });
  attachMixedRoomAssembliesToBuildResult(buildResult);
  applyMotivationToInitialStateActors(buildResult.initialState, { parsedDelvers, parsedWardens });
  // #304 — asked for (`"check"` or `"require"`), the Configurator says whether the finished level can be won.
  if (winnable) {
    buildResult.winnable = configurator.checkLevelWinnable(buildResult);
    if (winnable === "require") configurator.requireLevelWinnable(buildResult.winnable);
  }

  return { spec: buildResult.spec, buildResult, requestArtifact };
}
