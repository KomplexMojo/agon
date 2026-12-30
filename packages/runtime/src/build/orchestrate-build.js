import { UNUSED_CLOCK } from "../personas/_shared/require-clock.js";
import { mapBuildSpecToArtifacts } from "./map-build-spec.js";
import { solveWithAdapter } from "../ports/solver.js";
// CR.7 / WP-5 — design spend is the Allocator's, taken from its PUBLIC barrel.
import { evaluateConfiguratorSpend } from "../personas/allocator/persona.js";
import { createConfiguratorPersona } from "../personas/configurator/persona.js";
import { createAllocatorPersona } from "../personas/allocator/persona.js";
import { createDefaultResourceBundleArtifact } from "../render/resource-bundle.js";
import { createHostedObjectPlacer } from "../commands/solver-host.js";
// M9: every value in SCHEMAS below now comes from contracts/artifacts.ts. M8 relocated the
// two rules schemas here; the other five were the tree-wide retype backlog it deferred.
import {
  ACTOR_LOADOUT_SCHEMA,
  AFFINITY_PRESET_SCHEMA,
  AFFINITY_PRESET_SCHEMA_VERSIONS,
  AFFINITY_RULES_ARTIFACT_SCHEMA,
  AFFINITY_SUMMARY_SCHEMA,
  MOTIVATION_RULES_ARTIFACT_SCHEMA,
  SOLVER_REQUEST_SCHEMA,
  SOLVER_RESULT_SCHEMA,
  BUDGET_ARTIFACT_SCHEMA,
} from "../contracts/artifacts.ts";

// CR.7 / WP-5 — the build-geometry helpers this file used to import out of seven Configurator
// internals now come off the persona's PUBLIC surface, which retired seven allowlist rows. The
// local names are unchanged, so every call site below reads exactly as it did.
const configuratorBuild = createConfiguratorPersona({ clock: UNUSED_CLOCK });
const {
  generateGridLayoutFromInput,
  buildInteriorBarrierActors,
  buildResourceEnclosureBarrierActorsForResources,
  buildSimConfigArtifact,
  buildInitialStateArtifact,
  assembleMovementStamina,
  prepareAuthoredActor,
  resolveAffinityEffects,
  normalizeAffinityRulesArtifact,
  resolveAffinityRules,
  buildAmbientAffinityPressure,
  composeMixedRooms,
  normalizeMotivationRulesArtifact,
  resolveMotivationRules,
} = configuratorBuild;

// CR.9 M3: spend proposals price raw actor motivations, and motivation vocabulary is
// Configurator law. The Allocator no longer owns a copy of it, so this composition
// root hands over the Configurator's own function.
const configuratorMotivations = configuratorBuild.normalizeMotivations;

// WP-5/D10: same pattern for budget maximization. Scaling authored actors to fill an
// unspent budget is Configurator work, so it comes off the Configurator's public
// surface rather than out of `configurator/budget-maximizer.js` directly — the prices
// it scales against are supplied separately, by the Allocator.
const configuratorMaximizeActorBudget = createConfiguratorPersona({ clock: UNUSED_CLOCK })
  .authorCandidates.maximizeActorBudget;

// AM.2b / AM.5 / viability — what an actor's motivation, affinities and survival REQUIRE of its
// vitals is configuration validity, so it comes off the Configurator's public surface. #371: one
// call applies all three and says which values someone set were raised, for the create result.
const configuratorApplyAuthoredActorVitalFloors = createConfiguratorPersona({ clock: UNUSED_CLOCK })
  .authorCandidates.applyAuthoredActorVitalFloors;
// #732: the casts an authored actor holds but its mana max can never pay for, for the create result.
const configuratorReportUnaffordableCasts = createConfiguratorPersona({ clock: UNUSED_CLOCK })
  .authorCandidates.reportUnaffordableCasts;
// #1185: the traps whose upkeep their mana max can never pay, for the create result.
const configuratorReportUnpayableUpkeep = createConfiguratorPersona({ clock: UNUSED_CLOCK })
  .authorCandidates.reportUnpayableUpkeep;

const SCHEMAS = Object.freeze({
  solverRequest: SOLVER_REQUEST_SCHEMA,
  solverResult: SOLVER_RESULT_SCHEMA,
  affinityPreset: AFFINITY_PRESET_SCHEMA,
  actorLoadout: ACTOR_LOADOUT_SCHEMA,
  affinityRules: AFFINITY_RULES_ARTIFACT_SCHEMA,
  motivationRules: MOTIVATION_RULES_ARTIFACT_SCHEMA,
  affinitySummary: AFFINITY_SUMMARY_SCHEMA,
});

function createBuildMeta(spec, producedBy, suffix) {
  return {
    id: `${spec.meta.id}_${suffix}`,
    runId: spec.meta.runId,
    createdAt: spec.meta.createdAt,
    producedBy,
    correlationId: spec.meta.correlationId,
    note: spec.meta.note,
  };
}

function toRef(artifact) {
  if (!artifact || typeof artifact !== "object") {
    return null;
  }
  if (!artifact.schema || !artifact.schemaVersion) {
    return null;
  }
  const id = artifact.meta?.id;
  if (!id) {
    return null;
  }
  return {
    id,
    schema: artifact.schema,
    schemaVersion: artifact.schemaVersion,
  };
}

function formatBudgetReceiptDenial(receipt) {
  const parts = [
    `status=${receipt?.status}`,
    `remaining=${receipt?.remaining}`,
  ];
  const allDeniedItems = Array.isArray(receipt?.lineItems)
    ? receipt.lineItems.filter((item) => item?.status !== "approved")
    : [];
  const deniedLines = allDeniedItems
    .slice(0, 5)
    .map((item) => `${item.kind}:${item.id}${item.category ? `:${item.category}` : ""}`);
  if (deniedLines.length > 0) {
    const omitted = allDeniedItems.length - deniedLines.length;
    parts.push(`deniedLines=${deniedLines.join(",")}${omitted > 0 ? ` (+${omitted} more)` : ""}`);
  }
  // #145 — the denial reported what was denied (id, spent, cap) but not the shortfall, so a
  // caller had no way to compute the minimum budget that would clear it without trial and error.
  // `short N` is the extra capacity this one pool alone needed; the total budgetTokens that would
  // resolve it isn't computable from the receipt (capTokens' relationship to the overall budget
  // isn't a simple proportion — see #145's own investigation), so this reports the one thing that
  // is always correct: how far over this pool's own cap the spend landed.
  const deniedPools = Array.isArray(receipt?.poolStatuses)
    ? receipt.poolStatuses
      .filter((pool) => pool?.status !== "approved")
      .map((pool) => {
        const shortfall = Number(pool.spentTokens) - Number(pool.capTokens);
        const shortfallText = Number.isFinite(shortfall) && shortfall > 0 ? ` (short ${shortfall})` : "";
        return `${pool.id}:${pool.spentTokens}/${pool.capTokens}${shortfallText}`;
      })
    : [];
  if (deniedPools.length > 0) {
    parts.push(`deniedPools=${deniedPools.join(",")}`);
  }
  return `Budget receipt denied: ${parts.join("; ")}`;
}

// #148 — level-layout.js raises five distinct error codes, each with its own detail shape. This
// used to be one hardcoded template (`requested X, need at least Y for Z rooms`) applied to every
// code; only floor_tile_budget_insufficient's detail actually has {target, required, roomCount}, so
// the other four silently formatted as "(requested undefined, need at least undefined for undefined
// rooms)" — a real rejection with a broken message. Code-aware now: each code formats its own known
// shape, and an error code with no formatter here (or a detail object missing the fields it expects)
// falls back to no parenthetical rather than guessing wrong.
const LEVEL_GEN_ERROR_DETAIL_FORMATTERS = {
  floor_tile_budget_insufficient: (detail) => {
    if (!Number.isFinite(detail?.target) || !Number.isFinite(detail?.required) || !Number.isFinite(detail?.roomCount)) {
      return "";
    }
    return ` (requested ${detail.target}, need at least ${detail.required} for `
      + `${detail.roomCount} room${detail.roomCount === 1 ? "" : "s"})`;
  },
  hazard_outside_room: (detail) => {
    if (!Number.isFinite(detail?.x) || !Number.isFinite(detail?.y)) return "";
    const bounds = Number.isFinite(detail?.roomWidth) && Number.isFinite(detail?.roomHeight)
      ? ` — room ${detail.roomId ?? "?"}'s interior is ${detail.roomWidth}x${detail.roomHeight}`
      : "";
    return ` (position ${detail.x},${detail.y} is outside the target room${bounds})`;
  },
  hazard_on_wall: (detail) => {
    if (!Number.isFinite(detail?.x) || !Number.isFinite(detail?.y)) return "";
    const affinity = detail?.affinity ? ` (affinity ${detail.affinity})` : "";
    return ` (position ${detail.x},${detail.y} is a wall tile${affinity})`;
  },
  element_on_wall: (detail) => {
    if (!Number.isFinite(detail?.x) || !Number.isFinite(detail?.y)) return "";
    const id = detail?.id ? ` (id ${detail.id})` : "";
    return ` (position ${detail.x},${detail.y} is a wall tile${id})`;
  },
  target_mismatch: (detail) => {
    if (!Number.isFinite(detail?.target) || !Number.isFinite(detail?.walkableTiles)) return "";
    return ` (expected ${detail.target} walkable tiles, computed ${detail.walkableTiles})`;
  },
};

function formatLevelGenErrorDetail(err) {
  if (!err?.detail || typeof err.detail !== "object") return "";
  const formatter = LEVEL_GEN_ERROR_DETAIL_FORMATTERS[err.code];
  return formatter ? formatter(err.detail) : "";
}

function assertSchema(artifact, expectedSchema, acceptedVersions = [1]) {
  if (!artifact || typeof artifact !== "object") {
    throw new Error(`Expected ${expectedSchema} artifact.`);
  }
  if (artifact.schema !== expectedSchema) {
    throw new Error(`Expected schema ${expectedSchema}, got ${artifact.schema || "missing"}.`);
  }
  if (!acceptedVersions.includes(artifact.schemaVersion)) {
    throw new Error(`Expected schemaVersion ${acceptedVersions.join(" or ")} for ${expectedSchema}.`);
  }
}

function normalizeResolvedRulesArtifact({
  artifact,
  schema,
  normalizeArtifact,
  resolveDefaultArtifact,
  label,
} = {}) {
  if (!artifact) {
    return resolveDefaultArtifact();
  }
  assertSchema(artifact, schema);
  const normalized = normalizeArtifact(artifact);
  if (!normalized.ok) {
    const details = normalized.errors.map((entry) => `${entry.field}:${entry.code}`).join(", ");
    throw new Error(`${label} invalid: ${details}`);
  }
  return normalized.value;
}

export async function orchestrateBuild({
  spec,
  producedBy = "runtime-build",
  solver,
  placeObjects,
  // #299: where this build's solver decisions are recorded. A caller that hosts its own
  // `placeObjects` passes the same array to that host's `record`; it is returned either way.
  solverDecisions = [],
  capturedInputs,
  // CR.3: `{intent, plan}` from the Director round that produced this spec, when
  // the caller ran one. Without it map-build-spec reconstructs a plan from the
  // finished spec, which is a lineage derived from the product rather than the
  // cause. Callers that never ran a Director (sandbox bridge, fixture-driven
  // tests) legitimately omit it.
  directorRound,
} = {}) {
  if (!spec) {
    throw new Error("orchestrateBuild requires spec");
  }

  const mapped = mapBuildSpecToArtifacts(spec, { producedBy, directorRound });

  // #280: every build validates and locks its config through the Configurator, not only
  // create/configure. A config the Configurator rejects fails the build, whoever called it.
  const roundConfigurator = createConfiguratorPersona({ clock: () => spec.meta.createdAt });
  roundConfigurator.provideConfig(mapped.configuratorInputs || {});
  roundConfigurator.validate();
  roundConfigurator.lock();

  // #371: values someone set that a vital floor raised, for the create result.
  const vitalsReport = [];
  const unaffordableCasts = [];
  const unpayableTraps = [];
  let fieldReport;
  let solverRequest = null;
  let solverResult = null;
  if (solver?.adapter) {
    const solverClock = solver.clock || (() => spec.meta.createdAt);
    solverRequest = {
      schema: SCHEMAS.solverRequest,
      schemaVersion: 1,
      meta: createBuildMeta(spec, producedBy, "solver_request"),
      intentRef: toRef(mapped.intent),
      planRef: toRef(mapped.plan),
      problem: {
        language: "custom",
        data: solver.scenario ?? { planRef: toRef(mapped.plan) },
      },
      options: solver.options || undefined,
    };

    solverResult = await solveWithAdapter(solver.adapter, solverRequest, { clock: solverClock });
    solverResult.schema = solverResult.schema || SCHEMAS.solverResult;
    solverResult.schemaVersion = solverResult.schemaVersion || 1;
    solverResult.requestRef = solverResult.requestRef || toRef(solverRequest);
  }

  const configuratorInputs = mapped.configuratorInputs;
  // #396: the plan's tactics; a BuildSpec built without a Director round carries them as plan hints.
  const planTactics = mapped.plan?.directives?.tactics ?? spec?.plan?.hints?.tactics;
  let compiledTacticReport = null;
  const levelGenInput = configuratorInputs?.levelGen;
  const actorsInputRaw = configuratorInputs?.actors;
  const hasLevelGen = levelGenInput && typeof levelGenInput === "object" && !Array.isArray(levelGenInput);
  const hasActors = Array.isArray(actorsInputRaw) || (actorsInputRaw && typeof actorsInputRaw === "object");

  let simConfig = null;
  let initialState = null;
  let budgetReceipt = mapped.budget?.receipt || null;
  let spendProposal = null;
  let affinitySummary = null;
  let affinityRules = null;
  let motivationRules = null;
  // PX.6: the actors the build actually resolved (budget-maximized, then position-
  // normalized). Function-scoped because `actorsInput` is block-scoped inside the layout
  // branch, and this is published as build OUTPUT at the end rather than written back over
  // the Configurator's locked inputs.
  let resolvedActors = null;
  let resourceBundle = null;
  let resolvedPriceList = null;
  let budgetAllocation = null;

  if (hasLevelGen) {
    if (!hasActors) {
      const receivedKind = actorsInputRaw === undefined
        ? "undefined"
        : actorsInputRaw === null ? "null" : typeof actorsInputRaw;
      throw new Error(
        `configurator inputs require actors when levelGen is provided (received ${receivedKind}, `
        + `expected an array or object).`,
      );
    }

    // #263 — the Configurator names any hazard affinity left unnamed, from the run seed.
    const authoredHazards = configuratorBuild.nameUnnamedHazardAffinities(
      Array.isArray(levelGenInput.hazards) ? levelGenInput.hazards : [],
      { seed: levelGenInput.seed },
    );
    const positionedHazards = authoredHazards.filter(
      (hazard) => Number.isFinite(hazard?.x) && Number.isFinite(hazard?.y),
    );
    const unpositionedHazards = authoredHazards.filter(
      (hazard) => !Number.isFinite(hazard?.x) || !Number.isFinite(hazard?.y),
    );
    const shapedLevelGen = { ...levelGenInput, hazards: positionedHazards };
    let layoutResult = generateGridLayoutFromInput(shapedLevelGen);
    // #983: a boss room is picked on the plain build, then the same seed is carved again around it,
    // at the largest size the Allocator approves for the rooms share.
    let bossRoom = null;
    let maze = null;
    if (layoutResult.ok) {
      const planned = configuratorBuild.planBossRoom({
        tactics: planTactics,
        layout: layoutResult.value,
        seed: Number.isFinite(levelGenInput.seed) ? levelGenInput.seed : 0,
      });
      const mazePlan = configuratorBuild.planMaze({ tactics: planTactics });
      const sizer = planned || mazePlan ? createAllocatorPersona({
        priceListMeta: createBuildMeta(spec, producedBy, "default_price_list"),
        clock: UNUSED_CLOCK,
      }) : null;
      const affordable = (shape) => {
        const carved = generateGridLayoutFromInput(shapedLevelGen, shape);
        if (!carved.ok) return false;
        return budgetReceipt ? true : sizer.roomsShareApproved({
          layout: carved.value,
          budget: mapped.budget?.budget,
          priceList: mapped.budget?.priceList,
          poolWeights: spec.intent?.hints?.poolWeights,
        });
      };
      if (planned) {
        bossRoom = configuratorBuild.fitBossRoom({ focal: planned, affordable: (focal) => affordable({ focal }) });
        const carved = generateGridLayoutFromInput(shapedLevelGen, { focal: bossRoom });
        // A floor budget too small to carve it (the bypass costs floor): keep the plain level.
        if (carved.ok) layoutResult = carved;
        else bossRoom = { ...planned, size: 0, bypass: false, uncarved: true };
      }
      // #985: a maze's halls come after the boss room, from what the rooms share has left.
      if (mazePlan) {
        const focal = bossRoom?.uncarved ? null : bossRoom;
        const plan = configuratorBuild.fitMaze({ maze: mazePlan, affordable: (halls) => affordable({ focal, maze: halls }) });
        const carved = generateGridLayoutFromInput(shapedLevelGen, { focal, maze: plan });
        if (carved.ok) {
          layoutResult = carved;
          maze = { plan, made: carved.maze };
        }
      }
    }
    if (!layoutResult.ok) {
      const details = layoutResult.errors.map((err) => {
        return `${err.field}:${err.code}${formatLevelGenErrorDetail(err)}`;
      }).join(", ");
      throw new Error(`level-gen input invalid: ${details}`);
    }

    const actorsInput = Array.isArray(actorsInputRaw) ? { actors: actorsInputRaw } : actorsInputRaw;
    if (!actorsInput || !Array.isArray(actorsInput.actors)) {
      const receivedKind = actorsInput?.actors === undefined ? "undefined" : typeof actorsInput.actors;
      throw new Error(`configurator inputs must include an actors array (received ${receivedKind}).`);
    }

    // AM.2b — raise each actor's vitals to what its motivation requires BEFORE
    // anything prices them.
    //
    // An actor whose motivation implies movement needs a stamina POOL, not just
    // stamina regen: core clamps regen to max, so the {0,0,0} default made every
    // move it ever proposed fail InsufficientStamina (F12). Applying the floor
    // here rather than after the build is what keeps the Allocator whole — the
    // spend proposal below is built from `actorsInput.actors`, so the stamina
    // appears as priced line items instead of a vital the actor was handed for
    // free. An unpriced grant is exactly the silent fallback the charter forbids.
    // COPY, never mutate in place. `actorsInput.actors` may be the Configurator's
    // LOCKED input — deep-frozen, and recorded as this build's causal input. An
    // earlier draft of this called the two helpers on the actors directly and
    // `build-locked-input-immutability.test.js` caught it twice over: a
    // TypeError on the frozen vital, and the byte-identity check that exists
    // precisely because affinityRules/motivationRules/actors used to be written
    // back over the locked artifact after the Configurator's round had closed.
    const prepareForPricing = (actor) => {
      const prepared = prepareAuthoredActor(actor);
      const draft = {
        ...prepared,
        vitals: prepared?.vitals
          ? Object.fromEntries(
            Object.entries(prepared.vitals).map(([key, vital]) => [key, { ...vital }]),
          )
          : prepared?.vitals,
      };
      vitalsReport.push(...configuratorApplyAuthoredActorVitalFloors(draft));
      unaffordableCasts.push(...configuratorReportUnaffordableCasts(draft));
      return draft;
    };
    actorsInput.actors = actorsInput.actors.map(prepareForPricing);

    const affinityPresets = configuratorInputs?.affinityPresets || null;
    const affinityLoadouts = configuratorInputs?.affinityLoadouts || null;
    affinityRules = normalizeResolvedRulesArtifact({
      artifact: configuratorInputs?.affinityRules || null,
      schema: SCHEMAS.affinityRules,
      normalizeArtifact: normalizeAffinityRulesArtifact,
      resolveDefaultArtifact: () => resolveAffinityRules(),
      label: "affinity rules",
    });
    motivationRules = normalizeResolvedRulesArtifact({
      artifact: configuratorInputs?.motivationRules || null,
      schema: SCHEMAS.motivationRules,
      normalizeArtifact: normalizeMotivationRulesArtifact,
      resolveDefaultArtifact: () => resolveMotivationRules(),
      label: "motivation rules",
    });
    if ((affinityPresets && !affinityLoadouts) || (!affinityPresets && affinityLoadouts)) {
      const missing = affinityPresets ? "affinityLoadouts" : "affinityPresets";
      throw new Error(`configurator inputs require both affinityPresets and affinityLoadouts (missing ${missing}).`);
    }
    if (affinityPresets) {
      assertSchema(affinityPresets, SCHEMAS.affinityPreset, AFFINITY_PRESET_SCHEMA_VERSIONS);
    }
    if (affinityLoadouts) {
      assertSchema(affinityLoadouts, SCHEMAS.actorLoadout);
    }
    // PX.6: these used to be written INTO spec.configurator.inputs — the artifact recorded
    // as the build's causal input — after the Configurator's round had closed. Both are
    // already returned as top-level build results, and both are now republished on the spec
    // under `configurator.resolved` instead. See the publish site near the return.

    let layout = layoutResult.value;
    if (levelGenInput?.budgetScaffold === true) {
      layout.budgetScaffold = true;
    }
    const seed = Number.isFinite(levelGenInput.seed) ? levelGenInput.seed : 0;
    layout = composeMixedRooms({
      layout,
      cardSet: configuratorInputs?.cardSet,
      seed,
    }).layout;
    // #398: the plan's tactics, compiled by the Configurator into placement constraints over
    // this level's rooms, wardens and resources, after any authored `--place` constraints.
    const compiled = configuratorBuild.compileTactics({
      tactics: planTactics,
      layout,
      actors: actorsInput.actors,
      resources: Array.isArray(configuratorInputs?.resources) ? configuratorInputs.resources : [],
      hazards: authoredHazards,
      placement: Array.isArray(configuratorInputs?.placement) ? configuratorInputs.placement : [],
      seed,
      // #983: a boss room's leader is the warden the Allocator prices highest.
      ...(bossRoom ? {
        focal: bossRoom,
        tokenCosts: createAllocatorPersona({
          priceListMeta: createBuildMeta(spec, producedBy, "default_price_list"),
          clock: UNUSED_CLOCK,
          normalizeMotivations: configuratorMotivations,
        }).quoteActorCosts({ actors: actorsInput.actors, priceList: mapped.budget?.priceList }),
      } : {}),
      ...(maze ? { maze } : {}),
    });
    // The ways a tactic promises: no divider, cage or sealing hazard that is still to be seated may close them.
    const keepOpen = [
      ...configuratorBuild.bossRoomBypassCells(layout, bossRoom),
      ...configuratorBuild.mazeOpenCells(layout, maze),
      ...configuratorBuild.minefieldOpenCells(compiled.report),
    ];
    compiledTacticReport = compiled.report;
    // #400: the actors a tactic adds (retinue minions) are priced and floored like authored ones.
    if (compiled.actors.length > 0) {
      actorsInput.actors = [...actorsInput.actors, ...compiled.actors.map(prepareForPricing)];
    }
    // Without a hosted solver the placement still goes through the host, so the build records
    // that the fallback answered and why (no adapter: `solver_domain_unavailable`).
    const objectPlacement = await (typeof placeObjects === "function"
      ? placeObjects
      : createHostedObjectPlacer({
        prepare: configuratorBuild.prepareObjectPlacement,
        complete: configuratorBuild.completeObjectPlacement,
        record: (decision) => solverDecisions.push(decision),
      }))({
      layout,
      // #418: the hazards a tactic adds (minefields) are placed and priced like authored ones.
      hazards: [...unpositionedHazards, ...compiled.hazards],
      resources: Array.isArray(configuratorInputs?.resources) ? configuratorInputs.resources : [],
      actors: actorsInput.actors,
      affinityRules,
      // #301: the authored relational placement constraints, then the compiled tactics (#398).
      ...(compiled.placement.length > 0 ? { placement: compiled.placement } : {}),
      ...(keepOpen.length > 0 ? { keepOpen } : {}),
      // #1186: the creatures a tactic seats keep off the pickups' cages.
      ...(compiled.offRings.length > 0 ? { offRings: compiled.offRings } : {}),
      meta: createBuildMeta(spec, producedBy, "object_placement"),
    });
    if (!objectPlacement?.ok) {
      const error = new Error(`configurator object placement ${objectPlacement?.status || "failed"}: ${objectPlacement?.reason || "unknown"}`
        + (objectPlacement?.detail ? ` — ${objectPlacement.detail}` : ""));
      error.code = objectPlacement?.reason || "configurator_object_placement_failed";
      error.status = objectPlacement?.status || "error";
      throw error;
    }
    layout = objectPlacement.layout;
    let placedActors = Array.isArray(objectPlacement.actors) ? objectPlacement.actors : [];
    // #301: delvers and wardens a placement constraint named were placed with the objects;
    // they keep those cells when the rest of the actors are seated.
    const constrainedActorPositions = objectPlacement.actorPositions || {};
    const baseVitalsByActorId = Object.fromEntries(
      actorsInput.actors
        .filter((actor) => actor?.id && actor.vitals)
        .map((actor) => [actor.id, actor.vitals]),
    );
    let resolvedEffects = {};
    if (affinityPresets && affinityLoadouts) {
      resolvedEffects = resolveAffinityEffects({
        presets: affinityPresets.presets,
        loadouts: affinityLoadouts.loadouts,
        baseVitalsByActorId,
        rooms: Array.isArray(layout.rooms) ? layout.rooms : [],
        hazards: Array.isArray(layout.hazards) ? layout.hazards : [],
        affinityRules,
      });
    }

    const buildAllocator = createAllocatorPersona({
      priceListMeta: createBuildMeta(spec, producedBy, "default_price_list"),
      clock: UNUSED_CLOCK,
    });
    // #276: a spec with no budget is priced against the Allocator's reference budget, as
    // `agon create` is (#274). A missing input picks the Allocator's default, never skips the
    // Allocator. Only a spec that brings its own receipt (already priced) has no budget here.
    if (mapped.budget?.budget || !budgetReceipt) {
      mapped.budget = {
        ...(mapped.budget || {}),
        budget: mapped.budget?.budget || {
          schema: BUDGET_ARTIFACT_SCHEMA,
          schemaVersion: 1,
          meta: createBuildMeta(spec, producedBy, "default_budget"),
          budget: { tokens: buildAllocator.pricing.levelAuthoring().referenceBudgetTokens },
        },
      };
      resolvedPriceList = buildAllocator.resolvePriceList(mapped.budget.priceList);
    }
    const mixedRoomPriceList = resolvedPriceList || buildAllocator.resolvePriceList();
    if (Array.isArray(layout.rooms)) {
      layout.rooms = layout.rooms.map((room) => {
        if (!room?.mixedRoomComposition) return room;
        const designTokenSpend = buildAllocator.priceMixedRoomDesignSpend({
          room,
          composition: room.mixedRoomComposition,
          priceList: mixedRoomPriceList,
        });
        return {
          ...room,
          mixedRoomComposition: { ...room.mixedRoomComposition, designTokenSpend },
        };
      });
    }
    if (mapped.budget?.budget && resolvedPriceList) {
      // CR.7 / WP-5 — asked of the Allocator's public surface rather than by importing
      // `budget-allocation.js`. `allocateBudget` IS `buildBudgetAllocation`, wrapped only to
      // default an absent `priceList` from the persona's own — and this call site supplies one
      // explicitly, so the wrapper is a no-op here and the allocation is byte-identical.
      // Constructed inline with `UNUSED_CLOCK` because that is this file's existing idiom for
      // asking the Allocator a stateless question (see `scenarioSpendReport` below).
      const allocationResult = buildAllocator.allocateBudget({
        budget: mapped.budget.budget,
        priceList: resolvedPriceList,
        meta: createBuildMeta(spec, producedBy, "budget_allocation"),
        poolWeights: spec.intent?.hints?.poolWeights,
      });
      if (!allocationResult.ok) {
        const details = allocationResult.errors.map((entry) => `${entry.field || "poolWeights"}:${entry.code}`).join(", ");
        throw new Error(`Budget allocation invalid: ${details}`);
      }
      budgetAllocation = allocationResult.allocation;
    }

    // #302: the rooms asked to favour a kind.
    const favour = Array.isArray(configuratorInputs?.favour) ? configuratorInputs.favour : [];
    const pricedActors = () => [...actorsInput.actors, ...placedActors];

    if (configuratorInputs?.maximizeBudget && !budgetReceipt && mapped.budget?.budget && resolvedPriceList) {
      const probeResult = evaluateConfiguratorSpend({
        budget: mapped.budget.budget,
        priceList: resolvedPriceList,
        allocation: budgetAllocation,
        layout,
        actors: pricedActors(),
        resources: [],
        proposalMeta: createBuildMeta(spec, producedBy, "spend_proposal_probe"),
        receiptMeta: createBuildMeta(spec, producedBy, "budget_receipt_probe"),
        normalizeMotivations: configuratorMotivations,
      });
      const maximizeRemaining = buildAllocator.resolveActorExpansionAvailability({
        receipt: probeResult.receipt,
      });
      if (maximizeRemaining > 0) {
        // The prices are the Allocator's, read off its published surface against
        // the very price list this build resolved — not derived here, and not
        // derived inside the Configurator from the Allocator's own tools.
        const { pricing } = createAllocatorPersona({
          priceList: resolvedPriceList,
          clock: UNUSED_CLOCK,
        });
        actorsInput.actors = configuratorMaximizeActorBudget({
          actors: actorsInput.actors,
          remaining: maximizeRemaining,
          unitCosts: pricing.unitCosts(),
          priceItems: pricing.priceMap(),
        });
        resolvedActors = actorsInput.actors;
      }
    }

    if (!budgetReceipt && mapped.budget?.budget && resolvedPriceList) {
      if (compiled.actors.length > 0) {
        // #400: a retinue its share (warden, or delver for a delver's minions) cannot afford shrinks. The Allocator prices each try;
        // the Configurator decides which minions go.
        const fitted = configuratorBuild.fitRetinues({
          report: compiledTacticReport,
          affordable: (dropped) => {
            const { receipt } = evaluateConfiguratorSpend({
              budget: mapped.budget.budget,
              priceList: resolvedPriceList,
              allocation: budgetAllocation,
              layout,
              actors: pricedActors().filter((actor) => !dropped.has(actor?.id)),
              resources: [],
              motivationRules,
              affinityRules,
              proposalMeta: createBuildMeta(spec, producedBy, "spend_proposal_probe"),
              receiptMeta: createBuildMeta(spec, producedBy, "budget_receipt_probe"),
              normalizeMotivations: configuratorMotivations,
            });
            return buildAllocator.wardenShareApproved({ receipt }) && buildAllocator.delverShareApproved({ receipt });
          },
        });
        if (fitted.dropped.size > 0) {
          actorsInput.actors = actorsInput.actors.filter((actor) => !fitted.dropped.has(actor?.id));
          placedActors = placedActors.filter((actor) => !fitted.dropped.has(actor?.id));
          compiledTacticReport = fitted.report;
        }
      }
      if (compiled.hazards.length > 0) {
        // #418, #486: tactic hazards (minefields, shrines) the hazard share cannot afford are dropped. The Allocator prices each
        // try; the Configurator decides which hazards go.
        const withoutHazards = (dropped) => ({
          ...layout,
          hazards: (Array.isArray(layout.hazards) ? layout.hazards : []).filter((hazard) => !dropped.has(hazard?.id)),
        });
        const fitted = configuratorBuild.fitTacticHazards({
          report: compiledTacticReport,
          affordable: (dropped) => {
            const { receipt } = evaluateConfiguratorSpend({
              budget: mapped.budget.budget,
              priceList: resolvedPriceList,
              allocation: budgetAllocation,
              layout: withoutHazards(dropped),
              actors: pricedActors().filter((actor) => !dropped.has(actor?.id)),
              resources: [],
              motivationRules,
              affinityRules,
              proposalMeta: createBuildMeta(spec, producedBy, "spend_proposal_probe"),
              receiptMeta: createBuildMeta(spec, producedBy, "budget_receipt_probe"),
              normalizeMotivations: configuratorMotivations,
            });
            return buildAllocator.hazardShareApproved({ receipt });
          },
        });
        if (fitted.dropped.size > 0) {
          layout = withoutHazards(fitted.dropped);
          actorsInput.actors = actorsInput.actors.filter((actor) => !fitted.dropped.has(actor?.id));
          placedActors = placedActors.filter((actor) => !fitted.dropped.has(actor?.id));
          if (Array.isArray(resolvedEffects.hazards)) {
            resolvedEffects = { ...resolvedEffects, hazards: resolvedEffects.hazards.filter((hazard) => !fitted.dropped.has(hazard?.id)) };
          }
          compiledTacticReport = fitted.report;
        }
      }
      if (favour.length > 0) {
        // #302: the emitters that make a room favour a kind, planned round the hazards already placed. The Allocator
        // quotes each candidate and says whether the hazard share still holds; the Configurator picks and seats them.
        const { pricing } = createAllocatorPersona({ priceList: resolvedPriceList, clock: UNUSED_CLOCK, normalizeMotivations: configuratorMotivations });
        const seated = configuratorBuild.seatFieldConditions({
          conditions: favour,
          layout,
          actors: placedActors,
          reserved: [...Object.values(constrainedActorPositions), ...actorsInput.actors.map((actor) => actor?.position).filter(Boolean)],
          keepOpen,
          affinityRules,
          // The whole price, spawn included, as the receipt will charge it: it decides how many emitters are cheapest.
          quoteHazard: ({ vitals, affinities, motivations }) => pricing.quoteActor({ type: "hazard", vitals, affinities, motivations }).cost,
          affordable: (added) => {
            const { receipt } = evaluateConfiguratorSpend({
              budget: mapped.budget.budget,
              priceList: resolvedPriceList,
              allocation: budgetAllocation,
              layout,
              actors: [...pricedActors(), ...added],
              resources: [],
              motivationRules,
              affinityRules,
              proposalMeta: createBuildMeta(spec, producedBy, "spend_proposal_probe"),
              receiptMeta: createBuildMeta(spec, producedBy, "budget_receipt_probe"),
              normalizeMotivations: configuratorMotivations,
            });
            return buildAllocator.hazardShareApproved({ receipt });
          },
        });
        placedActors = [...placedActors, ...seated.actors];
        fieldReport = seated.report;
      }
      const spendResult = evaluateConfiguratorSpend({
        budget: mapped.budget.budget,
        priceList: resolvedPriceList,
        allocation: budgetAllocation,
        layout,
        actors: pricedActors(),
        resources: [],
        motivationRules,
        affinityRules,
        proposalMeta: createBuildMeta(spec, producedBy, "spend_proposal"),
        receiptMeta: createBuildMeta(spec, producedBy, "budget_receipt"),
        normalizeMotivations: configuratorMotivations,
      });
      spendProposal = spendResult.proposal;
      budgetReceipt = spendResult.receipt;
      budgetReceipt.scenarioSpendReport = buildAllocator.scenarioSpendReport({
        lineItems: budgetReceipt.lineItems,
        allocation: budgetAllocation,
        budgetTokens: mapped.budget.budget?.budget?.tokens,
      });
      if (budgetReceipt.status !== "approved") {
        throw new Error(formatBudgetReceiptDenial(budgetReceipt));
      }
    }
    if (budgetReceipt && budgetReceipt.status !== "approved") {
      throw new Error(formatBudgetReceiptDenial(budgetReceipt));
    }

    resolvedActors = resolvedActors || actorsInput.actors;
    const barrierCellKey = (point) => `${point?.x},${point?.y}`;
    // #1185: asked once every trap is seated (authored, tactic and field ones) and the unaffordable dropped.
    unpayableTraps.push(...placedActors.filter((actor) => actor?.category === "hazard")
      .flatMap(configuratorReportUnpayableUpkeep));
    const rosterBeforeBarriers = [...actorsInput.actors, ...placedActors];
    const occupiedBeforeBarriers = new Set(
      rosterBeforeBarriers
        .map((actor) => actor?.position)
        .filter((point) => Number.isInteger(point?.x) && Number.isInteger(point?.y))
        .map(barrierCellKey),
    );
    const resourceActorsForEnclosure = rosterBeforeBarriers.filter((actor) => actor?.category === "resource");
    // Allocator token totals per resource (receipt line items); Configurator maps them to cage durability.
    const resourceTokenValueById = new Map();
    for (const item of budgetReceipt?.lineItems || []) {
      if (item?.category !== "resources") continue;
      const id = item?.subjectRef?.id;
      if (typeof id !== "string" || !id) continue;
      const add = Number.isFinite(item.totalCost) ? item.totalCost : 0;
      resourceTokenValueById.set(id, (resourceTokenValueById.get(id) || 0) + add);
    }
    const takeFree = (cells) => {
      const out = [];
      const seen = new Set();
      for (const cell of cells) {
        const key = barrierCellKey(cell);
        if (!Number.isInteger(cell?.x) || !Number.isInteger(cell?.y)) continue;
        if (occupiedBeforeBarriers.has(key) || seen.has(key)) continue;
        seen.add(key);
        out.push(cell);
      }
      return out;
    };
    // Dividers are planned with the layout, before a minefield has a safe line to keep off.
    const keptOpen = new Set(keepOpen.map(barrierCellKey));
    const freeDividerCells = takeFree(layout.interiorBarriers || []).filter((cell) => !keptOpen.has(barrierCellKey(cell)));
    const dividerKeys = new Set(freeDividerCells.map(barrierCellKey));
    // Furniture alone does not make an actor-less (room-only) build runnable or "has actors".
    const hasRealActors = actorsInput.actors.length > 0 || placedActors.length > 0;
    const dividerActors = hasRealActors ? buildInteriorBarrierActors(freeDividerCells).map(prepareForPricing) : [];
    const cageActors = hasRealActors
      ? buildResourceEnclosureBarrierActorsForResources(layout, resourceActorsForEnclosure, {
        occupied: occupiedBeforeBarriers,
        tokenValueById: resourceTokenValueById,
        skipKeys: dividerKeys,
        keepOpen,
      }).map(prepareForPricing)
      : [];
    const { barriers: interiorBarrierActors = [], ...normalizedActors } = configuratorBuild.placeActors({
      actors: actorsInput.actors,
      layout,
      reservedActors: placedActors,
      dividers: dividerActors,
      cages: cageActors,
      delverCount: configuratorInputs?.delverCount,
      pinnedPositions: constrainedActorPositions,
    });
    if (normalizedActors.changed) {
      actorsInput.actors = normalizedActors.actors;
    }
    const existingActorIds = new Set(actorsInput.actors.map((actor) => actor?.id).filter(Boolean));
    const withPlaced = [...actorsInput.actors,
      ...placedActors.filter((actor) => actor?.id && !existingActorIds.has(actor.id))];
    const afterPlacedIds = new Set(withPlaced.map((actor) => actor?.id).filter(Boolean));
    const occupiedAfterPlace = new Set(
      withPlaced
        .map((actor) => actor?.position)
        .filter((point) => Number.isInteger(point?.x) && Number.isInteger(point?.y))
        .map(barrierCellKey),
    );
    actorsInput.actors = [...withPlaced,
      ...interiorBarrierActors.filter((actor) => (
        actor?.id && !afterPlacedIds.has(actor.id)
        && !occupiedAfterPlace.has(barrierCellKey(actor.position))
      ))];
    resolvedActors = actorsInput.actors;
    if (bossRoom) {
      compiledTacticReport = configuratorBuild.finishBossRoom({ report: compiledTacticReport, layout, actors: actorsInput.actors });
    }
    if (objectPlacement.onRings) {
      compiledTacticReport = configuratorBuild.noteOnRings({ report: compiledTacticReport, onRings: objectPlacement.onRings });
    }
    if (maze) {
      compiledTacticReport = configuratorBuild.finishMaze({ report: compiledTacticReport, layout, actors: actorsInput.actors });
    }

    simConfig = buildSimConfigArtifact({
      meta: createBuildMeta(spec, producedBy, "sim_config"),
      planRef: toRef(mapped.plan),
      budgetReceiptRef: budgetReceipt ? toRef(budgetReceipt) : undefined,
      affinityRules,
      movementStamina: assembleMovementStamina({
        actors: actorsInput.actors,
        movementStamina: configuratorInputs?.movementStamina,
      }),
      seed,
      layout,
    });
    initialState = buildInitialStateArtifact({
      meta: createBuildMeta(spec, producedBy, "initial_state"),
      simConfigRef: toRef(simConfig),
      actors: actorsInput.actors,
      dimensions: { width: layout.width, height: layout.height },
      terrain: layout.terrain,
      // #976: what the Allocator charged for each element, so a client can draw power.
      tokenCosts: buildAllocator.elementTokenCosts(budgetReceipt),
      // #977: the role each retinue minion was given, so a client can draw it.
      minionRoles: configuratorBuild.minionRolesOf(compiledTacticReport),
      // #1097: the loot each ambush guard was seated to guard, which it leaves alone.
      baits: configuratorBuild.baitsOf(compiledTacticReport),
    });
    // #302 — each favoured room judged on the level as it starts, wardens and barriers included.
    if (favour.length > 0) {
      fieldReport = configuratorBuild.finishFieldConditions({ conditions: favour, report: fieldReport, layout, actors: initialState.actors });
    }
    // #1187 — a strategy may name only actors the level has.
    configuratorBuild.requireKnownStrategyTargets(initialState);
    // #867 — the level's objectives, checked by the Configurator against the roster it just built.
    simConfig = configuratorBuild.withLevelObjectives({ simConfig, initialState, objectives: configuratorInputs?.objectives });
    // #893 — objectives are free; the Allocator lists them on the receipt as zero-cost lines.
    if (budgetReceipt) budgetReceipt = buildAllocator.withObjectiveLines({ receipt: budgetReceipt, objectives: simConfig?.objectives });

    if (affinityPresets && affinityLoadouts) {
      const ambientPressure = buildAmbientAffinityPressure({
        rooms: Array.isArray(layout.rooms) ? layout.rooms : [],
        hazards: Array.isArray(layout.hazards) ? layout.hazards : [],
      });
      affinitySummary = {
        schema: SCHEMAS.affinitySummary,
        schemaVersion: 2,
        // Builds run NO tick, and the Annotator subscribes only to the EMIT/SUMMARIZE tick
        // phases — so it cannot have produced this. Stamp the real caller, as every sibling
        // artifact here does; glue must not claim persona provenance it did not earn (P3.4).
        meta: createBuildMeta(spec, producedBy, "affinity_summary"),
        presetsRef: toRef(affinityPresets),
        loadoutsRef: toRef(affinityLoadouts),
        affinityRulesRef: affinityRules ? toRef(affinityRules) : undefined,
        simConfigRef: toRef(simConfig),
        initialStateRef: toRef(initialState),
        actors: resolvedEffects.actors || [],
        hazards: resolvedEffects.hazards || [],
        ambientPressure,
      };
    }

    resourceBundle = createDefaultResourceBundleArtifact({
      createMeta: (metaOverrides) => createBuildMeta(spec, metaOverrides.producedBy, "resource_bundle"),
      runId: spec.meta.runId,
      producedBy: "cli-build",
      emitVisualAssets: true,
    });
  }

  const resolvedBudget = mapped.budget
    ? {
      ...mapped.budget,
      ...(resolvedPriceList && !mapped.budget.priceList ? { priceList: resolvedPriceList } : {}),
      ...(budgetAllocation ? { allocation: budgetAllocation } : {}),
    }
    : mapped.budget;

  if (spendProposal && budgetReceipt) {
    const runCostContext = {
      runTotalTokens: budgetReceipt.totalCost,
      budgetTokens: budgetReceipt.totalCost + (budgetReceipt.remaining ?? 0),
      // #422: the grade that set the budget, stamped on the level and listed on the receipt.
      ...(typeof spec?.intent?.hints?.grade === "string" ? { grade: spec.intent.hints.grade } : {}),
      receiptRef: toRef(budgetReceipt),
      proposalRef: toRef(spendProposal),
    };
    for (const artifact of [spec, mapped.intent, mapped.plan, simConfig, initialState, resourceBundle, affinitySummary]) {
      if (artifact?.meta) {
        artifact.meta.cost = runCostContext;
      }
    }
    if (runCostContext.grade && budgetReceipt.meta) budgetReceipt.meta.cost = { grade: runCostContext.grade };
  }

  // ── PX.6: what the build RESOLVED, published as output ──────────────────────────
  //
  // The Configurator's `inputs` are the causal record: what it was asked to build from,
  // locked when its round closed. The build then resolves them further — affinity and
  // motivation rules get expanded, actors get budget-maximized and normalized — and those
  // results USED to be written back on top of `inputs`, which made the artifact recorded as
  // the cause partly a product of the effect. Nothing failed, because the mutated shape is
  // still well-formed; you simply could not tell afterwards what the Configurator had
  // actually approved.
  //
  // Same data, honest location. `inputs` is now immutable after the round, and a consumer
  // that wants "what the build used" reads `resolved`. A spec with no `resolved` has not
  // been built yet, which is a fact worth being able to observe.
  if (spec?.configurator && typeof spec.configurator === "object") {
    spec.configurator.resolved = {
      affinityRules,
      motivationRules,
      ...(Array.isArray(resolvedActors) ? { actors: resolvedActors } : {}),
    };
  }

  // #396: the Configurator reports what it did with each of the plan's tactics.
  const tacticReport = compiledTacticReport ?? configuratorBuild.reportTactics(planTactics);

  return {
    spec,
    intent: mapped.intent,
    plan: mapped.plan,
    ...(tacticReport.length > 0 ? { tacticReport } : {}),
    ...(fieldReport ? { fieldReport } : {}),
    budget: resolvedBudget,
    solverRequest,
    solverResult,
    solverDecisions,
    vitalsReport,
    unaffordableCasts,
    unpayableTraps,
    spendProposal,
    budgetReceipt,
    affinityRules,
    motivationRules,
    affinitySummary,
    simConfig,
    initialState,
    resourceBundle,
    capturedInputs: Array.isArray(capturedInputs) ? capturedInputs : undefined,
  };
}
