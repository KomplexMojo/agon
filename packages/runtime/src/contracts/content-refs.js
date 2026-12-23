/**
 * agon/ContentRef (#922): a pointer from one artifact to another by content id. The shape is declared
 * in `artifacts.ts` (`ContentRefV1`); this makes and checks one.
 */
import { CONTENT_REF_SCHEMA } from "./artifacts.ts";
import { contentIdOf, isContentId } from "./content-id.js";

export { CONTENT_REF_SCHEMA };

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const isText = (value) => typeof value === "string" && value.trim().length > 0;
const isSchemaName = (value) => typeof value === "string" && /^agon\/\w+$/.test(value);
const isVersion = (value) => Number.isInteger(value) && value >= 1;

/** What is wrong with an `ArtifactMeta`; empty when it has all it must. */
export function artifactMetaErrors(meta) {
  if (!isObject(meta)) return ["meta is required"];
  return ["id", "runId", "createdAt", "producedBy"].filter((key) => !isText(meta[key])).map((key) => `meta.${key} is required`);
}

/** Structural check of a ContentRef. Returns `{ ok, errors }`; never throws. */
export function validateContentRef(ref) {
  if (!isObject(ref)) return { ok: false, errors: ["ref must be an object"] };
  const errors = [];
  if (ref.schema !== CONTENT_REF_SCHEMA) errors.push(`schema must be ${CONTENT_REF_SCHEMA}`);
  if (ref.schemaVersion !== 1) errors.push("schemaVersion must be 1");
  errors.push(...artifactMetaErrors(ref.meta));
  if (!isContentId(ref.contentId)) errors.push("contentId must be sha256:<64 lowercase hex>");
  if (!isSchemaName(ref.targetSchema)) errors.push("targetSchema must name an agon/* schema");
  if (!isVersion(ref.targetSchemaVersion)) {
    errors.push("targetSchemaVersion must be a whole number of at least 1");
  }
  return { ok: errors.length === 0, errors };
}

/** What names an artifact: its content id, with the `schema` and `schemaVersion` it carries. */
export function contentIdentityOf(artifact) {
  if (!isSchemaName(artifact?.schema) || !isVersion(artifact.schemaVersion)) {
    throw new Error("Only an artifact has a content identity: an object with an agon/* schema and a schemaVersion.");
  }
  return { contentId: contentIdOf(artifact), schema: artifact.schema, schemaVersion: artifact.schemaVersion };
}

/**
 * A ContentRef to `artifact`, by its own `schema` and `schemaVersion`. The id covers the whole
 * artifact, `meta` included: two builds of one level that differ only in `createdAt` have two ids.
 *
 * The ref's `meta` follows its target's, so the same target always gives the same ref; `meta`
 * overrides any of it (whoever makes the pointer stamps `producedBy`), and supplies what a target
 * without a full `meta` lacks (an ExecutionPolicy has none). A ref left incomplete is refused.
 */
export function contentRefOf(artifact, meta = {}) {
  const { id, runId, createdAt, producedBy } = artifact?.meta ?? {};
  const ref = {
    schema: CONTENT_REF_SCHEMA,
    schemaVersion: 1,
    meta: { id: id ? `${id}_ref` : undefined, runId, createdAt, producedBy, ...meta },
    contentId: contentIdOf(artifact),
    targetSchema: artifact?.schema,
    targetSchemaVersion: artifact?.schemaVersion,
  };
  const { ok, errors } = validateContentRef(ref);
  if (!ok) throw new Error(`Cannot reference this artifact by content: ${errors.join("; ")}.`);
  return ref;
}

/**
 * A level is the pair a build writes, `sim-config.json` and `initial-state.json`: both refs name it
 * (#923). A receipt is `budget-receipt.json` alone, so its ref is `contentRefOf(budgetReceipt)`.
 */
export function levelRefsOf({ simConfig, initialState }) {
  return { simConfig: contentRefOf(simConfig), initialState: contentRefOf(initialState) };
}

/**
 * What of an authored actor record is the character: who it is, its vitals (and which one ends it),
 * affinities, equip and motivations. Not its place in the level, nor what the level's rules give it.
 */
const CHARACTER_FIELDS = Object.freeze([
  "id", "vitals", "defeatVital", "affinities", "affinitySlots", "activeAffinityKey", "equippedAffinityKeys",
  "equippedAffinityStacks", "equippedAffinityIntensity", "motivations",
]);

/**
 * The content id of one delver as authored in a level's initial state (#923). An id and not a
 * ContentRef, because an authored delver has no artifact of its own for a ref to target until phase 1
 * (`agon/CharacterState` is a character that has left a level). Its position is left out, so the same
 * delver, actor id included, has one id wherever it stands.
 */
export function characterContentIdOf(initialState, actorId) {
  const actor = initialState?.actors?.find((entry) => entry.id === actorId);
  if (!actor || initialState.presentation?.[actorId]?.category !== "delver") {
    throw new Error(`"${actorId}" is not a delver in this initial state.`);
  }
  return contentIdOf(Object.fromEntries(CHARACTER_FIELDS.filter((key) => actor[key] !== undefined).map((key) => [key, actor[key]])));
}
