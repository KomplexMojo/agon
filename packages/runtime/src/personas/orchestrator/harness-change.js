/**
 * #931 — the Orchestrator's request intake for a harness: what an agent asks for becomes a
 * HarnessChange, a normalized, auditable request envelope (this persona's README: "All external
 * inputs are normalized into explicit, auditable request envelopes"). Proposing applies nothing;
 * the Configurator judges the change and the Allocator prices it.
 *
 * Pure: no IO, no clock (meta, with its createdAt, is the caller's).
 */
import { HARNESS_CHANGE_KINDS, HARNESS_CHANGE_SCHEMA, HARNESS_REPLACES_LEVEL, harnessChangeId } from "../../contracts/harness.js";
import { stampPersona, PERSONA_IDS } from "../_shared/persona-stamp.js";

export function buildHarnessChange({ kind = "author", args, replaces, basisStateId, meta } = {}) {
  if (!HARNESS_CHANGE_KINDS.includes(kind)) {
    throw new Error(`Harness change kind must be one of: ${HARNESS_CHANGE_KINDS.join(", ")} (got ${kind}).`);
  }
  if (!args || typeof args !== "object" || Array.isArray(args)) {
    throw new Error("Harness change args must be an object of agon create arguments.");
  }
  // The id is computed first: it refuses args that cannot round-trip through JSON, and the copy
  // below is then exact.
  const changeId = harnessChangeId({ kind, args, replaces });
  return {
    schema: HARNESS_CHANGE_SCHEMA,
    schemaVersion: 1,
    meta: stampPersona({ ...meta }, PERSONA_IDS.orchestrator),
    kind,
    args: JSON.parse(JSON.stringify(args)),
    ...(replaces === undefined ? {} : { replaces }),
    changeId,
    basisStateId,
  };
}

// `agon_create` arguments that hold a list: a later change's entries follow the earlier ones.
const LAYERED_LIST_KEYS = new Set(["room", "floorTile", "hazard", "resource", "delver", "warden", "place", "tactics", "objectives"]);
// A new grade brings its own budget, so it drops the token caps an earlier change set.
const GRADE_BUDGET_KEYS = Object.freeze(["budgetTokens", "dungeonBudgetTokens", "delverBudgetTokens"]);

const asList = (value) => (value === undefined || value === null ? [] : [value].flat());

/**
 * #953 — the whole request a level stands for once `change` joins the committed ones. `layers` is
 * what the session committed, oldest first (`{ changeId, args }`). Lists run on (so ids, and a
 * `place` subject's number, count over the whole level); anything else, such as budgetTokens or
 * seed, is the latest given.
 * Returns `{ ok: true, layers, args }`, or `{ ok: false, error }` for a `replaces` naming no layer.
 */
export function layerHarnessChange({ layers = [], change } = {}) {
  let kept = layers;
  if (change.replaces === HARNESS_REPLACES_LEVEL) {
    kept = [];
  } else if (change.replaces !== undefined) {
    const at = layers.findLastIndex((layer) => layer.changeId === change.replaces);
    if (at < 0) return { ok: false, error: `replaces names ${change.replaces}, which is not a change this level was built from.` };
    kept = layers.filter((_, index) => index !== at);
  }
  const next = [...kept, { changeId: change.changeId, args: change.args }];
  const args = {};
  for (const layer of next) {
    if (layer.args.grade !== undefined) for (const key of GRADE_BUDGET_KEYS) delete args[key];
    for (const [key, value] of Object.entries(layer.args)) {
      args[key] = LAYERED_LIST_KEYS.has(key) && args[key] !== undefined ? [...asList(args[key]), ...asList(value)] : value;
    }
  }
  return { ok: true, layers: next, args };
}
