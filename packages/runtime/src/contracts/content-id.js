/**
 * Content ids for artifacts (#921, phase 0 of #835).
 *
 * `contentIdOf(artifact)` is the same id for the same artifact whatever its key order, so two
 * hosts that built the same thing agree on its name. It is a LOCAL id, `sha256:<64 hex>`, not an
 * IPFS CID: real CIDs are an adapter's job in phase 1.
 *
 * Canonical form: JSON with object keys sorted by UTF-16 code unit at every depth, no
 * insignificant whitespace, arrays in their own order, hashed as UTF-8. A value that cannot
 * round-trip through JSON (undefined, a function, NaN, Infinity, a Date or any other non-plain
 * object) has no id and is refused, rather than silently dropped or coerced the way
 * JSON.stringify would.
 *
 * Pure and synchronous: no IO, no clock, no `node:crypto` (runtime also runs in the browser).
 */
import { sha256Hex } from "./sha256.js";

function refuse(path, what) {
  throw new Error(`No content id: ${what} at ${path || "the top level"} cannot round-trip through JSON.`);
}

function canonical(value, path) {
  if (value === null) return "null";
  switch (typeof value) {
    case "string":
      return JSON.stringify(value);
    case "boolean":
      return value ? "true" : "false";
    case "number":
      if (!Number.isFinite(value)) refuse(path, String(value));
      return JSON.stringify(value);
    case "object": {
      if (Array.isArray(value)) {
        return `[${value.map((item, index) => canonical(item, `${path}[${index}]`)).join(",")}]`;
      }
      const proto = Object.getPrototypeOf(value);
      if (proto !== Object.prototype && proto !== null) refuse(path, `a ${proto?.constructor?.name || "non-plain"} object`);
      // Default sort compares UTF-16 code units, which is the order the contract names.
      const keys = Object.keys(value).sort();
      return `{${keys.map((key) => `${JSON.stringify(key)}:${canonical(value[key], `${path}.${key}`)}`).join(",")}}`;
    }
    default:
      return refuse(path, typeof value);
  }
}

/** The canonical JSON text of `value`. Throws for anything that cannot round-trip through JSON. */
export function canonicalizeArtifact(value) {
  return canonical(value, "");
}

/** `sha256:<64 lowercase hex>` of the canonical form of `value`. */
export function contentIdOf(value) {
  return `sha256:${sha256Hex(new TextEncoder().encode(canonicalizeArtifact(value)))}`;
}

/** Whether `value` has the form `contentIdOf` gives an id. */
export function isContentId(value) {
  return typeof value === "string" && /^sha256:[0-9a-f]{64}$/.test(value);
}
