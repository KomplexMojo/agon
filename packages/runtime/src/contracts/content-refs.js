/**
 * agon/ContentRef (#922): a pointer from one artifact to another by content id. The shape is declared
 * in `artifacts.ts` (`ContentRefV1`); this checks it.
 */
import { CONTENT_REF_SCHEMA } from "./artifacts.ts";
import { isContentId } from "./content-id.js";

export { CONTENT_REF_SCHEMA };

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const isText = (value) => typeof value === "string" && value.trim().length > 0;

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
  if (typeof ref.targetSchema !== "string" || !/^agon\/\w+$/.test(ref.targetSchema)) errors.push("targetSchema must name an agon/* schema");
  if (!Number.isInteger(ref.targetSchemaVersion) || ref.targetSchemaVersion < 1) {
    errors.push("targetSchemaVersion must be a whole number of at least 1");
  }
  return { ok: errors.length === 0, errors };
}
