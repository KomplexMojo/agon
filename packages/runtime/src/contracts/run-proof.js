/**
 * agon/RunProof (#924): what an attester needs to replay a run and check its result. The shape is
 * declared in `artifacts.ts` (`RunProofV1`); this checks it. It reads the proof alone: whether the
 * hashes are TRUE is what a replay settles.
 */
import {
  BUDGET_RECEIPT_ARTIFACT_SCHEMA, EXECUTION_POLICY_SCHEMA, INITIAL_STATE_SCHEMA, PRICE_LIST_SCHEMA,
  RUN_PROOF_SCHEMA, SIM_CONFIG_SCHEMA,
} from "./artifacts.ts";
import { contentIdOf, isContentId } from "./content-id.js";
import { artifactMetaErrors, validateContentRef } from "./content-refs.js";
import { LEVEL_OUTCOMES } from "./objectives.js";
import { PERSONA_IDS } from "./persona-stamps.js";

export { RUN_PROOF_SCHEMA };

/** The inputs a proof points at: the schema each must target, and whether every run has one. */
const INPUT_REFS = Object.freeze({
  simConfig: { targetSchema: SIM_CONFIG_SCHEMA, required: true },
  initialState: { targetSchema: INITIAL_STATE_SCHEMA, required: true },
  priceList: { targetSchema: PRICE_LIST_SCHEMA, required: false },
  budgetReceipt: { targetSchema: BUDGET_RECEIPT_ARTIFACT_SCHEMA, required: false },
  executionPolicy: { targetSchema: EXECUTION_POLICY_SCHEMA, required: false },
});

const isTick = (value) => Number.isInteger(value) && value >= 0;

/** Structural check of a RunProof. Returns `{ ok, errors }`; never throws. */
export function validateRunProof(proof) {
  if (proof === null || typeof proof !== "object" || Array.isArray(proof)) return { ok: false, errors: ["proof must be an object"] };
  const errors = [];
  if (proof.schema !== RUN_PROOF_SCHEMA) errors.push(`schema must be ${RUN_PROOF_SCHEMA}`);
  if (proof.schemaVersion !== 1) errors.push("schemaVersion must be 1");
  errors.push(...artifactMetaErrors(proof.meta));
  if (proof.meta?.producedBy !== PERSONA_IDS.annotator) errors.push(`meta.producedBy must be ${PERSONA_IDS.annotator}`);
  if (typeof proof.engineVersion !== "string" || !proof.engineVersion.trim()) errors.push("engineVersion is required");
  if (!Number.isFinite(proof.seed)) errors.push("seed must be a number");
  for (const [key, { targetSchema, required }] of Object.entries(INPUT_REFS)) {
    const ref = proof[key];
    if (ref === undefined) {
      if (required) errors.push(`${key} is required`);
      continue;
    }
    const checked = validateContentRef(ref);
    errors.push(...checked.errors.map((error) => `${key}: ${error}`));
    if (checked.ok && ref.targetSchema !== targetSchema) errors.push(`${key} must point at ${targetSchema}`);
  }
  if (!isTick(proof.ticks)) errors.push("ticks must be a non-negative integer");
  for (const key of ["actionLogHash", "finalStateHash"]) {
    if (!isContentId(proof[key])) errors.push(`${key} must be sha256:<64 lowercase hex>`);
  }
  if (!LEVEL_OUTCOMES.includes(proof.outcome?.status)) errors.push(`outcome.status must be one of: ${LEVEL_OUTCOMES.join(", ")}`);
  if (!isTick(proof.outcome?.tick)) errors.push("outcome.tick must be a non-negative integer");
  else if (isTick(proof.ticks) && proof.outcome.tick > proof.ticks) errors.push("outcome.tick cannot be after the last tick");
  else if (proof.outcome.status === "playing" && isTick(proof.ticks) && proof.outcome.tick !== proof.ticks) {
    errors.push("an undecided outcome's tick is the last tick");
  }
  return { ok: errors.length === 0, errors };
}

const withoutMeta = (value) => {
  if (value === null || typeof value !== "object") return value;
  const { meta: _meta, ...rest } = value;
  return rest;
};

/**
 * The fields in which two valid proofs disagree, every `meta` aside; empty when they prove the same
 * run. This is an attester's check: replay the inputs, prove the replay, compare.
 */
export function runProofDifferences(expected, actual) {
  const keys = new Set([...Object.keys(expected), ...Object.keys(actual)].filter((key) => key !== "meta"));
  const same = (key) => key in expected && key in actual
    && contentIdOf(withoutMeta(expected[key])) === contentIdOf(withoutMeta(actual[key]));
  return [...keys].filter((key) => !same(key)).sort();
}

/** The fields that say what a run did. The rest say what it was given, or which engine ran it. */
export const RUN_PROOF_RESULT_FIELDS = Object.freeze(["actionLogHash", "finalStateHash", "outcome", "ticks"]);
