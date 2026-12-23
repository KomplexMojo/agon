/**
 * agon/ContentRef (#922): the one way an artifact points at another across a boundary. The shape is
 * declared in `artifacts.ts` (`ContentRefV1`); this checks it.
 */
import { CONTENT_REF_SCHEMA } from "./artifacts.ts";
import { isContentId } from "./content-id.js";

export { CONTENT_REF_SCHEMA };

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const isText = (value) => typeof value === "string" && value.length > 0;

/** Structural check of a ContentRef. Returns `{ ok, errors }`; never throws. */
export function validateContentRef(ref) {
  if (!isObject(ref)) return { ok: false, errors: ["ref must be an object"] };
  const errors = [];
  if (ref.schema !== CONTENT_REF_SCHEMA) errors.push(`schema must be ${CONTENT_REF_SCHEMA}`);
  if (ref.schemaVersion !== 1) errors.push("schemaVersion must be 1");
  if (!isObject(ref.meta)) {
    errors.push("meta is required");
  } else {
    for (const key of ["id", "runId", "createdAt", "producedBy"]) if (!isText(ref.meta[key])) errors.push(`meta.${key} is required`);
  }
  if (!isContentId(ref.contentId)) errors.push("contentId must be sha256:<64 lowercase hex>");
  if (!isText(ref.targetSchema) || !ref.targetSchema.startsWith("agon/")) errors.push("targetSchema must name an agon/* schema");
  if (!Number.isInteger(ref.targetSchemaVersion) || ref.targetSchemaVersion < 1) {
    errors.push("targetSchemaVersion must be a whole number of at least 1");
  }
  return { ok: errors.length === 0, errors };
}
