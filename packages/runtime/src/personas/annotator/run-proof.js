/**
 * The Annotator's end-of-run proof (#925): what an attester needs to replay a run and check its
 * result. The contract is `contracts/run-proof.js` (#924); this derives one from what the Annotator
 * observed. Computed after the run and read-only, so it cannot affect the simulation.
 *
 * Everything is hashed in its JSON form, which is what the run writes to disk, so an attester who
 * holds the files computes the same ids: `contentIdOf` of `sim-config.json`, of the apply frames'
 * `acceptedActions` in `tick-frames.json` joined in order, and of `world-state.json` without `meta`.
 *
 * Pure: no IO, no clock.
 */
import { RUN_PROOF_SCHEMA } from "../../contracts/artifacts.ts";
import { contentIdOf } from "../../contracts/content-id.js";
import { contentRefOf } from "../../contracts/content-refs.js";
import { ENGINE_VERSION } from "../../contracts/engine-version.js";
import { validateRunProof } from "../../contracts/run-proof.js";
import { PERSONA_IDS, stampPersona } from "../_shared/persona-stamp.js";

const jsonForm = (value) => JSON.parse(JSON.stringify(value));

/**
 * @param {object} args
 * @param {object} args.meta           the run-scoped meta; the persona stamps `producedBy`
 * @param {number} args.seed
 * @param {object} args.simConfig      the level as the run played it
 * @param {object} args.initialState
 * @param {object} [args.priceList]
 * @param {object} [args.budgetReceipt]
 * @param {object} [args.executionPolicy]
 * @param {number} args.ticks          ticks the run executed
 * @param {object[]} args.tickFrames
 * @param {object} args.worldState     the WorldStateArtifact at the end of the run
 * @param {{ status: string, tick: number }} args.outcome  the Moderator's verdict
 * @returns {object} RunProofV1
 */
export function buildRunProof({
  meta, seed, simConfig, initialState, priceList, budgetReceipt, executionPolicy, ticks, tickFrames = [], worldState, outcome,
} = {}) {
  const stamped = stampPersona(jsonForm(meta), PERSONA_IDS.annotator);
  // A ref follows its target's meta. An ExecutionPolicy has none and a hand-made level may lack some of
  // it, which `agon run` accepts, so what is missing comes from the proof's own.
  const refTo = (artifact, key) => contentRefOf(jsonForm(artifact), {
    id: `${artifact.meta?.id || `${stamped.id}_${key}`}_ref`,
    runId: artifact.meta?.runId || stamped.runId,
    createdAt: artifact.meta?.createdAt || stamped.createdAt,
    producedBy: PERSONA_IDS.annotator,
  });
  const { meta: _snapshotMeta, ...world } = jsonForm(worldState);
  const proof = {
    schema: RUN_PROOF_SCHEMA,
    schemaVersion: 1,
    meta: stamped,
    engineVersion: ENGINE_VERSION,
    seed,
    simConfig: refTo(simConfig, "sim_config"),
    initialState: refTo(initialState, "initial_state"),
    ...(priceList ? { priceList: refTo(priceList, "price_list") } : {}),
    ...(budgetReceipt ? { budgetReceipt: refTo(budgetReceipt, "budget_receipt") } : {}),
    ...(executionPolicy ? { executionPolicy: refTo(executionPolicy, "execution_policy") } : {}),
    ticks,
    actionLogHash: contentIdOf(jsonForm(tickFrames.flatMap((frame) => frame?.acceptedActions ?? []))),
    finalStateHash: contentIdOf(world),
    outcome: { status: outcome?.status, tick: outcome?.tick },
  };
  const { ok, errors } = validateRunProof(proof);
  if (!ok) throw new Error(`The run proof is not valid: ${errors.join("; ")}.`);
  return proof;
}
