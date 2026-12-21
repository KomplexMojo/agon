/**
 * #931 — the Orchestrator's request intake for a harness: what an agent asks for becomes a
 * HarnessChange, a normalized, auditable request envelope (this persona's README: "All external
 * inputs are normalized into explicit, auditable request envelopes"). Proposing applies nothing;
 * the Configurator judges the change and the Allocator prices it.
 *
 * Pure: no IO, no clock (meta, with its createdAt, is the caller's).
 */
import { HARNESS_CHANGE_KINDS, HARNESS_CHANGE_SCHEMA, harnessChangeId } from "../../contracts/harness.js";
import { stampPersona, PERSONA_IDS } from "../_shared/persona-stamp.js";

export function buildHarnessChange({ kind = "author", args, basisStateId, meta } = {}) {
  if (!HARNESS_CHANGE_KINDS.includes(kind)) {
    throw new Error(`Harness change kind must be one of: ${HARNESS_CHANGE_KINDS.join(", ")} (got ${kind}).`);
  }
  if (!args || typeof args !== "object" || Array.isArray(args)) {
    throw new Error("Harness change args must be an object of agon create arguments.");
  }
  // The id is computed first: it refuses args that cannot round-trip through JSON, and the copy
  // below is then exact.
  const changeId = harnessChangeId({ kind, args });
  return {
    schema: HARNESS_CHANGE_SCHEMA,
    schemaVersion: 1,
    meta: stampPersona({ ...meta }, PERSONA_IDS.orchestrator),
    kind,
    args: JSON.parse(JSON.stringify(args)),
    changeId,
    basisStateId,
  };
}
