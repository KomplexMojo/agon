// PX.3 extended beyond personas: this module defaulted its clock to
// `() => new Date().toISOString()`, the exact pattern require-clock.js removed from
// every persona. The rule was enforced on personas/ only, so five modules kept the
// default and nothing objected. UNUSED_CLOCK is the repo's deterministic marker: a
// caller that forgets to inject now gets a reproducible value, not wall-clock time.
import { UNUSED_CLOCK } from "../personas/_shared/require-clock.js";
import { createCore } from "../../../core-ts/src/index.ts";
import { GAMEPLAY_BUNDLE_SCHEMA } from "../contracts/artifacts.ts";
import { initializeCoreFromArtifacts } from "./core-setup.mjs";
import { createRuntime } from "./runtime.js";
import { readActorRegistryObservation } from "../../../core-ts/src/rules/actor-observation.ts";
import { createActorTurn } from "../../../core-ts/src/rules/actor-turn.ts";
import { computeActorMoveStaminaCost } from "../../../core-ts/src/rules/move.ts";

// The browser UI reads a registry observation through this facade, never from core-ts (#739).
export { readActorRegistryObservation };

export function createRuntimeCore() {
  return createCore();
}

export function createPlaybackRuntime(options = {}) {
  const core = options.core || createRuntimeCore();
  const adapters = options.adapters || {};
  return createRuntime({ ...options, core, adapters });
}

/**
 * One actor's step on a level that is not being played (the sandbox composes a run a move at a
 * time). Core judges the step and charges it. Each step is its own tick, so the actor first regains
 * the stamina one tick gives; nobody else acts and no field resolves.
 * Answers `{ accepted, reason?, cost, stamina, position }`; `reason` is core's word for a refusal.
 */
export function applyActorStep({ simConfig, initialState, actorId, target } = {}) {
  const { registry, costs } = initializeCoreFromArtifacts({ simConfig, initialState });
  const before = registry.getActor(actorId);
  if (!before) throw new Error(`no actor ${actorId} in this level`);
  if (before.vitals.stamina) registry.changeVital(actorId, "stamina", before.vitals.stamina.regen);
  const stamina = () => registry.getActor(actorId).vitals.stamina?.current ?? 0;
  const cost = computeActorMoveStaminaCost(before.position, target, undefined, costs.movementStamina[actorId] ?? 0, Boolean(before.soaked));
  const turn = createActorTurn(registry, 1, costs);
  const accepted = turn.apply({ actorId, tick: 1, kind: "move", params: { target: { ...target } } });
  return { accepted, ...(accepted ? {} : { reason: turn.lastRejection() ?? "InvalidAction" }), cost,
    stamina: stamina(), position: { ...registry.getActor(actorId).position } };
}

export function readCoreAffinityFieldRecordsFromArtifacts({ simConfig, initialState } = {}) {
  const { registry } = initializeCoreFromArtifacts({ simConfig, initialState });
  const snapshot = registry.snapshot();
  const observation = readActorRegistryObservation(registry, 0);
  const source = (observation.affinityContributions && observation.affinityContributions.length > 0)
    ? observation.affinityContributions
    : (observation.affinityFields || []);
  const fieldRecords = source.map((field) => ({
    x: field.position.x,
    y: field.position.y,
    kind: field.kind,
    intensity: field.falloff,
    stacks: field.stacks,
    expression: field.expression,
    expressionName: field.expression,
    contributionCount: 1,
  }));
  return {
    ok: fieldRecords.length >= 0,
    layout: { ok: true, dimensions: snapshot.dimensions },
    dimensions: snapshot.dimensions,
    fieldRecords,
  };
}

export async function compileScenarioPlaybackBundle(scenario, { now = UNUSED_CLOCK } = {}) {
  if (!scenario?.simConfig || !scenario?.initialState) {
    throw new Error("compileScenarioPlaybackBundle: scenario must include simConfig and initialState");
  }

  const ticks = Number.isInteger(scenario.ticks) && scenario.ticks > 0 ? scenario.ticks : 10;
  const runtime = createPlaybackRuntime();
  await runtime.init({
    seed: 0,
    simConfig: scenario.simConfig,
    initialState: scenario.initialState,
  });
  for (let i = 0; i < ticks; i += 1) {
    await runtime.step();
  }

  return {
    schema: GAMEPLAY_BUNDLE_SCHEMA,
    schemaVersion: 1,
    meta: {
      id: scenario.id || "scenario_bundle",
      scenarioId: scenario.id || null,
      ticks,
      createdAt: now(),
    },
    artifacts: [
      scenario.simConfig,
      scenario.initialState,
    ],
    spec: { scenario: { id: scenario.id, name: scenario.name } },
    tickFrames: runtime.getTickFrames(),
  };
}
