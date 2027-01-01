/**
 * #275: the persona that must have produced each boundary artifact of a level.
 *
 * `ArtifactMeta.producedBy` names the originating persona. The persona stamps its own output
 * (`personas/_shared/persona-stamp.js`), so a flow that goes around the persona leaves the
 * artifact with some other stamp, and `personaStampViolations` reports it. Enforced on every
 * level-producing command by `tests/architecture/persona-stamps.test.mjs`.
 */
import {
  BATTLE_LOG_ENTRY_SCHEMA,
  BUDGET_ALLOCATION_SCHEMA,
  BUDGET_RECEIPT_ARTIFACT_SCHEMA,
  CHARACTER_STATE_SCHEMA,
  HARNESS_CHANGE_SCHEMA,
  HARNESS_RECEIPT_SCHEMA,
  HARNESS_SCENARIO_SCHEMA,
  HARNESS_VERDICT_SCHEMA,
  INITIAL_STATE_SCHEMA,
  LEVEL_BUILD_COST_SCHEMA,
  LEVEL_BUILD_PLAN_SCHEMA,
  LEVEL_BUILD_USAGE_SCHEMA,
  PLAN_ARTIFACT_SCHEMA,
  PRICE_LIST_SCHEMA,
  RUNTIME_BUDGET_RECEIPT_SCHEMA,
  RUN_PROOF_SCHEMA,
  RUN_SUMMARY_SCHEMA,
  SIM_CONFIG_SCHEMA,
  SPEND_PROPOSAL_SCHEMA,
  WORLD_STATE_SCHEMA,
} from "./artifacts.ts";

export const PERSONA_IDS = Object.freeze({
  orchestrator: "orchestrator",
  director: "director",
  configurator: "configurator",
  allocator: "allocator",
  actor: "actor",
  moderator: "moderator",
  annotator: "annotator",
});

// agon/ContentRef (#922) is deliberately absent: it is a pointer, made by whichever persona holds its target.
export const REQUIRED_PERSONA_STAMPS = Object.freeze({
  [PLAN_ARTIFACT_SCHEMA]: PERSONA_IDS.director,
  [SIM_CONFIG_SCHEMA]: PERSONA_IDS.configurator,
  [INITIAL_STATE_SCHEMA]: PERSONA_IDS.configurator,
  [CHARACTER_STATE_SCHEMA]: PERSONA_IDS.configurator,
  [PRICE_LIST_SCHEMA]: PERSONA_IDS.allocator,
  [SPEND_PROPOSAL_SCHEMA]: PERSONA_IDS.allocator,
  [BUDGET_RECEIPT_ARTIFACT_SCHEMA]: PERSONA_IDS.allocator,
  [BUDGET_ALLOCATION_SCHEMA]: PERSONA_IDS.allocator,
  [RUNTIME_BUDGET_RECEIPT_SCHEMA]: PERSONA_IDS.allocator,
  [RUN_PROOF_SCHEMA]: PERSONA_IDS.annotator,
  [RUN_SUMMARY_SCHEMA]: PERSONA_IDS.annotator,
  [WORLD_STATE_SCHEMA]: PERSONA_IDS.annotator,
  [BATTLE_LOG_ENTRY_SCHEMA]: PERSONA_IDS.annotator,
  // #931: the harness session's three artifacts.
  [HARNESS_CHANGE_SCHEMA]: PERSONA_IDS.orchestrator,
  [HARNESS_VERDICT_SCHEMA]: PERSONA_IDS.configurator,
  [HARNESS_RECEIPT_SCHEMA]: PERSONA_IDS.allocator,
  [HARNESS_SCENARIO_SCHEMA]: PERSONA_IDS.orchestrator,
  // #1242: a level built from recipes: the plan is the Director's, the model round's usage the Orchestrator's, the cost the Allocator's.
  [LEVEL_BUILD_PLAN_SCHEMA]: PERSONA_IDS.director,
  [LEVEL_BUILD_USAGE_SCHEMA]: PERSONA_IDS.orchestrator,
  [LEVEL_BUILD_COST_SCHEMA]: PERSONA_IDS.allocator,
});

/**
 * Artifacts whose schema names a required persona but whose `meta.producedBy` is another.
 * Artifacts of other schemas are not judged.
 * @returns {{ schema: string, id: (string|undefined), expected: string, found: (string|undefined) }[]}
 */
export function personaStampViolations(artifacts = []) {
  const violations = [];
  for (const artifact of artifacts) {
    const expected = REQUIRED_PERSONA_STAMPS[artifact?.schema];
    if (expected && artifact?.meta?.producedBy !== expected) {
      violations.push({ schema: artifact.schema, id: artifact?.meta?.id, expected, found: artifact?.meta?.producedBy });
    }
  }
  return violations;
}
