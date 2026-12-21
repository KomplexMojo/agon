/**
 * Is a model's tool call schema-valid? Checked before the engine is spent on the call (#931).
 *
 * Moved from agon-ops' content-gen benchmark (json-schema-validate.js), unchanged in behaviour, so
 * the harness loop, the benchmark's one-shot classification and agent mode share one answer.
 *
 * It covers the JSON Schema vocabulary the tool schemas use (type, enum, minimum, pattern,
 * required, properties, items, anyOf, oneOf, not, dependentRequired) and nothing else. An unknown
 * keyword is ignored rather than guessed at. Pure: no IO.
 */

const typeMatches = (type, value) => {
  switch (type) {
    case "string": return typeof value === "string";
    case "integer": return Number.isInteger(value);
    case "number": return typeof value === "number" && Number.isFinite(value);
    case "boolean": return typeof value === "boolean";
    case "array": return Array.isArray(value);
    case "object": return value !== null && typeof value === "object" && !Array.isArray(value);
    case "null": return value === null;
    default: return true;
  }
};

const describe = (value) => {
  const text = JSON.stringify(value);
  if (text === undefined) return "undefined";
  return text.length > 40 ? `${text.slice(0, 37)}...` : text;
};

const child = (base, key) => (typeof key === "number" ? `${base}[${key}]` : (base ? `${base}.${key}` : key));

function validateNode(schema, value, at, errors) {
  if (!schema || typeof schema !== "object") return;

  if (schema.type !== undefined) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (!types.some((type) => typeMatches(type, value))) {
      errors.push({ path: at, keyword: "type", message: `must be ${types.join(" or ")} (got ${describe(value)})` });
      return;
    }
  }
  if (schema.enum && !schema.enum.includes(value)) {
    errors.push({ path: at, keyword: "enum", message: `must be one of: ${schema.enum.join(", ")} (got ${describe(value)})` });
  }
  if (typeof value === "number" && schema.minimum !== undefined && value < schema.minimum) {
    errors.push({ path: at, keyword: "minimum", message: `must be >= ${schema.minimum} (got ${value})` });
  }
  if (typeof value === "string" && schema.pattern !== undefined && !new RegExp(schema.pattern).test(value)) {
    errors.push({ path: at, keyword: "pattern", message: `must match ${schema.pattern} (got ${describe(value)})` });
  }

  if (Array.isArray(value) && schema.items) {
    value.forEach((item, index) => validateNode(schema.items, item, child(at, index), errors));
  }

  if (typeMatches("object", value)) {
    for (const key of schema.required || []) {
      if (value[key] === undefined) errors.push({ path: child(at, key), keyword: "required", message: "is required" });
    }
    for (const [key, spec] of Object.entries(schema.properties || {})) {
      if (value[key] !== undefined) validateNode(spec, value[key], child(at, key), errors);
    }
    for (const [key, needs] of Object.entries(schema.dependentRequired || {})) {
      if (value[key] === undefined) continue;
      for (const other of needs) {
        if (value[other] === undefined) {
          errors.push({ path: child(at, other), keyword: "dependentRequired", message: `is required when ${key} is given` });
        }
      }
    }
  }

  if (schema.not) {
    const inner = [];
    validateNode(schema.not, value, at, inner);
    if (inner.length === 0) errors.push({ path: at, keyword: "not", message: "has a combination of fields that is not allowed here" });
  }

  // oneOf is read as anyOf: the tool schemas use it for "a string or an object", whose branches
  // never overlap, so "exactly one" and "at least one" agree.
  const branchesOf = schema.anyOf || schema.oneOf;
  if (branchesOf) {
    const branches = branchesOf.map((branch) => {
      const inner = [];
      validateNode(branch, value, at, inner);
      return inner;
    });
    if (!branches.some((inner) => inner.length === 0)) {
      // Report the branch that came closest; the others are noise to the reader.
      const closest = branches.reduce((best, inner) => (inner.length < best.length ? inner : best));
      const onlyRequired = branches.every((inner) => inner.every((error) => error.keyword === "required"));
      if (onlyRequired) {
        const names = branches.map((inner) => inner.map((error) => error.path.split(".").pop()).join("+"));
        errors.push({ path: at, keyword: "anyOf", message: `needs at least one of: ${names.join(", ")}` });
      } else {
        errors.push({ path: at, keyword: "anyOf", message: "does not match any allowed shape", closest });
      }
    }
  }
}

/** A list of `{ path, keyword, message }`; empty when `value` satisfies `schema`. */
export function validateToolArguments(schema, value) {
  const errors = [];
  validateNode(schema, value, "", errors);
  return errors;
}

/** One line per error, nested "closest" errors flattened, path-prefixed so a model can find the field. */
export function formatToolArgumentErrors(errors) {
  const lines = [];
  for (const error of errors) {
    lines.push(`${error.path || "arguments"} ${error.message}`);
    for (const nested of error.closest || []) lines.push(`  ${nested.path || "arguments"} ${nested.message}`);
  }
  return lines;
}
