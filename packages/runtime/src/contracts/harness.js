/**
 * The harness contract (#931): one runtime origin for its VALUES. Shapes are declared in
 * `artifacts.ts` (`HarnessChangeArtifactV1`, `HarnessVerdictArtifactV1`, `HarnessReceiptArtifactV1`).
 *
 * A harness is an agent on any model that works on a level through four verbs (observe, propose,
 * validate, commit). It never holds rules, prices or state of its own: the Orchestrator takes its
 * request in, the Configurator judges it, the Allocator prices it. Nothing here names a model
 * vendor; providers are adapters (`adapters-*`), reached through the `harness_completion` effect.
 */
import { BUDGET_RECEIPT_ARTIFACT_SCHEMA, HARNESS_CHANGE_SCHEMA, HARNESS_RECEIPT_SCHEMA, HARNESS_SCENARIO_SCHEMA, HARNESS_VERDICT_SCHEMA } from "./artifacts.ts";
import { contentIdOf } from "./content-id.js";

export { HARNESS_CHANGE_SCHEMA, HARNESS_RECEIPT_SCHEMA, HARNESS_SCENARIO_SCHEMA, HARNESS_VERDICT_SCHEMA };

/**
 * The structured effect the harness loop returns instead of calling a model. `ports/effects.js`
 * carries an explicit case for it: without one, `dispatchEffect`'s default branch would report a
 * model that was never called as `fulfilled`.
 */
export const HARNESS_COMPLETION_EFFECT_KIND = "harness_completion";

/** Returned by `dispatchEffect` when no provider is wired. Never "fulfilled". */
export const HARNESS_MISSING_PROVIDER_REASON = "missing_harness_provider";

/**
 * `author` a whole level (H1); `inject` an element into a live game, or take one out (H3, #933);
 * `order` gives a seat's own actor a standing order and `lore` tells the player a beat of the story
 * they have earned by seeing what it is about (H4, #934). Orders and lore are free.
 */
export const HARNESS_CHANGE_KINDS = Object.freeze(["author", "inject", "order", "lore"]);

/**
 * #933: what an `inject` may add: one actor of these roles, in the authoring spec vocabulary
 * (`agon create --warden/--hazard/--resource`). A torch is a hazard with a light emit.
 */
export const HARNESS_INJECTABLE_ELEMENTS = Object.freeze(["warden", "hazard", "resource"]);

/** The shape of an `inject` change's args (the engine judges everything else); a list of errors. */
export function injectArgsErrors(args) {
  if (!isObject(args)) return ["args must be an object"];
  const errors = [];
  if (args.why !== undefined && typeof args.why !== "string") errors.push("why must be a string");
  if (args.op === "remove") {
    if (!isString(args.actorId)) errors.push("a remove names the actorId to take off");
    return errors;
  }
  if (args.op !== "add") return [...errors, "op must be add or remove"];
  if (!HARNESS_INJECTABLE_ELEMENTS.includes(args.element)) errors.push(`element must be one of: ${HARNESS_INJECTABLE_ELEMENTS.join(", ")}`);
  if (!(isString(args.spec) || isObject(args.spec))) errors.push("spec must be an authoring spec (a string or an object)");
  if (!isObject(args.at) || !Number.isInteger(args.at.x) || !Number.isInteger(args.at.y)) errors.push("at must be a cell { x, y }");
  if (args.revealOk !== undefined && typeof args.revealOk !== "boolean") errors.push("revealOk must be a boolean");
  return errors;
}

/** The shape of an `order` change's args (the engine judges the rest); a list of errors. */
export function orderArgsErrors(args) {
  if (!isObject(args)) return ["args must be an object"];
  const errors = [];
  if (args.why !== undefined && typeof args.why !== "string") errors.push("why must be a string");
  if (!isString(args.actor)) errors.push("actor must name the seat's own actor");
  if (!Array.isArray(args.goals) || args.goals.length === 0 || !args.goals.every(isObject)) {
    errors.push("goals must be a non-empty list of goals, each an object with a kind");
  }
  return errors;
}

/** The shape of a `lore` change's args: the id of a passage the session holds; a list of errors. */
export function loreArgsErrors(args) {
  if (!isObject(args)) return ["args must be an object"];
  const errors = [];
  if (args.why !== undefined && typeof args.why !== "string") errors.push("why must be a string");
  if (!isString(args.passage)) errors.push("passage must name a passage of the lore the session holds");
  return errors;
}

/**
 * What a harness may see (#932), chosen when its session opens and kept for its life:
 *   designer       the whole level, no fog (the analysis console, #500)
 *   director       what the player has seen, plus play signals (turns, vital bands, kills, stuck)
 *   seat:<actor>   one actor's fogged view (the #681 dungeon-master seat), written `seat:<actorId>`
 */
export const HARNESS_KNOWLEDGE_LEVELS = Object.freeze(["designer", "director", "seat"]);

/** `designer`, `director` or `seat:<actor>` as `{ level, actorId? }`; anything else throws. */
export function parseHarnessKnowledgeLevel(value) {
  if (value === "designer" || value === "director") return { level: value };
  if (typeof value === "string" && value.startsWith("seat:") && value.length > "seat:".length) {
    return { level: "seat", actorId: value.slice("seat:".length) };
  }
  throw new Error(`A harness knowledge level is designer, director or seat:<actor> (got ${JSON.stringify(value)}).`);
}

/** The loop's tool verbs: what each tool the model is offered asks the session (or host) to do. */
export const HARNESS_TOOL_VERBS = Object.freeze(["commit", "validate", "observe", "info"]);

/**
 * #953: a change's `replaces` when it takes the place of the whole committed level. Any other value
 * is the changeId of one committed change, whose place it takes. Absent: the change adds to the level.
 */
export const HARNESS_REPLACES_LEVEL = "level";

/** The id of a change: the content id of what it asks for, whatever its key order. */
export function harnessChangeId({ kind, args, replaces } = {}) {
  return contentIdOf({ kind, args, ...(replaces === undefined ? {} : { replaces }) });
}

/** The session state with no level committed. */
export const HARNESS_EMPTY_STATE_ID = contentIdOf({ level: null });

/**
 * A model's capabilities, as its provider adapter reports them. Runtime knows the SHAPE only;
 * which model has which profile is adapter knowledge.
 *   nativeTools       the provider takes tool definitions and returns structured tool calls;
 *                     false: tools are described in the prompt and the reply is JSON (fallback)
 *   forcedToolChoice  the provider honours "you must call a tool" / "call this tool"
 *   contextTokens     the context window to ask for, when the provider takes one
 *   maxTurns          a lower commit-turn cap for this model, when it needs one
 */
const DEFAULT_CAPABILITY_PROFILE = Object.freeze({ nativeTools: true, forcedToolChoice: true, contextTokens: null, maxTurns: null });

/**
 * @param {any} [profile]
 * @returns {{ nativeTools: boolean, forcedToolChoice: boolean, contextTokens: number|null, maxTurns: number|null }}
 */
export function resolveCapabilityProfile(profile = {}) {
  const resolved = { ...DEFAULT_CAPABILITY_PROFILE };
  for (const key of Object.keys(DEFAULT_CAPABILITY_PROFILE)) {
    if (profile?.[key] !== undefined && profile[key] !== null) resolved[key] = profile[key];
  }
  for (const key of ["nativeTools", "forcedToolChoice"]) {
    if (typeof resolved[key] !== "boolean") throw new Error(`capability ${key} must be a boolean`);
  }
  for (const key of ["contextTokens", "maxTurns"]) {
    if (resolved[key] !== null && (!Number.isInteger(resolved[key]) || resolved[key] < 1)) {
      throw new Error(`capability ${key} must be a positive integer or null`);
    }
  }
  return resolved;
}

// ── validators ────────────────────────────────────────────────────────────────

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const isString = (value) => typeof value === "string" && value.length > 0;
const isStringList = (value) => Array.isArray(value) && value.every((item) => typeof item === "string");
const isCount = (value) => value === null || (Number.isFinite(value) && value >= 0);

function envelopeErrors(artifact, schema, producedBy) {
  const errors = [];
  if (!isObject(artifact)) return ["artifact must be an object"];
  if (artifact.schema !== schema) errors.push(`schema must be ${schema}`);
  if (artifact.schemaVersion !== 1) errors.push("schemaVersion must be 1");
  const meta = artifact.meta;
  if (!isObject(meta)) {
    errors.push("meta is required");
  } else {
    for (const key of ["id", "runId", "createdAt"]) if (!isString(meta[key])) errors.push(`meta.${key} is required`);
    if (meta.producedBy !== producedBy) errors.push(`meta.producedBy must be ${producedBy}`);
  }
  return errors;
}

const result = (errors) => ({ ok: errors.length === 0, errors });

export function validateHarnessChange(artifact) {
  const errors = envelopeErrors(artifact, HARNESS_CHANGE_SCHEMA, "orchestrator");
  if (!isObject(artifact)) return result(errors);
  if (!HARNESS_CHANGE_KINDS.includes(artifact.kind)) errors.push(`kind must be one of: ${HARNESS_CHANGE_KINDS.join(", ")}`);
  if (!isObject(artifact.args)) errors.push("args must be an object");
  else if (artifact.kind === "inject") errors.push(...injectArgsErrors(artifact.args));
  else if (artifact.kind === "order") errors.push(...orderArgsErrors(artifact.args));
  else if (artifact.kind === "lore") errors.push(...loreArgsErrors(artifact.args));
  if (artifact.replaces !== undefined && !(artifact.kind === "author" && isString(artifact.replaces))) {
    errors.push(`replaces is for an author change: "${HARNESS_REPLACES_LEVEL}" or the changeId of a committed change`);
  }
  if (!isString(artifact.basisStateId)) errors.push("basisStateId is required");
  if (!isString(artifact.changeId)) {
    errors.push("changeId is required");
  } else if (isObject(artifact.args)) {
    let expected = null;
    try { expected = harnessChangeId({ kind: artifact.kind, args: artifact.args, replaces: artifact.replaces }); } catch (error) { errors.push(`args: ${error.message}`); }
    if (expected && artifact.changeId !== expected) errors.push("changeId must be the content id of { kind, args, replaces? }");
  }
  return result(errors);
}

export function validateHarnessVerdict(artifact) {
  const errors = envelopeErrors(artifact, HARNESS_VERDICT_SCHEMA, "configurator");
  if (!isObject(artifact)) return result(errors);
  if (!isString(artifact.changeId)) errors.push("changeId is required");
  if (!isString(artifact.stateId)) errors.push("stateId is required");
  if (typeof artifact.valid !== "boolean") errors.push("valid must be a boolean");
  for (const key of ["errors", "warnings", "ask", "fairness"]) if (!isStringList(artifact[key])) errors.push(`${key} must be a list of strings`);
  if (artifact.valid === true && isStringList(artifact.errors) && artifact.errors.length > 0) errors.push("a valid verdict has no errors");
  if (artifact.valid === false && isStringList(artifact.errors) && artifact.errors.length === 0) errors.push("an invalid verdict names its errors");
  if (!isCount(artifact.price)) errors.push("price must be a non-negative number or null");
  if (!isObject(artifact.budget) || !isCount(artifact.budget.granted) || !(artifact.budget.remainingAfter === null || Number.isFinite(artifact.budget.remainingAfter))) {
    errors.push("budget must be { granted, remainingAfter }, numbers or null");
  }
  return result(errors);
}

export function validateHarnessReceipt(artifact) {
  const errors = envelopeErrors(artifact, HARNESS_RECEIPT_SCHEMA, "allocator");
  if (!isObject(artifact)) return result(errors);
  for (const key of ["changeId", "verdictId", "stateId", "summary"]) if (!isString(artifact[key])) errors.push(`${key} is required`);
  if (!(artifact.appliedAtTick === null || (Number.isInteger(artifact.appliedAtTick) && artifact.appliedAtTick >= 0))) {
    errors.push("appliedAtTick must be a tick or null");
  }
  if (artifact.price !== undefined && !(Number.isFinite(artifact.price) && artifact.price >= 0)) errors.push("price must be a non-negative number");
  const receipt = artifact.budgetReceipt;
  // #933: a removal builds nothing and spends nothing, so it has no budget receipt.
  const free = receipt === null && artifact.price === 0;
  if (!free && (!isObject(receipt) || receipt.schema !== BUDGET_RECEIPT_ARTIFACT_SCHEMA || receipt.meta?.producedBy !== "allocator")) {
    errors.push("budgetReceipt must be the Allocator's BudgetReceiptArtifact");
  }
  return result(errors);
}

/** The scenario's id: the content id of everything a replay depends on. */
export function harnessScenarioId({ request, system = null, tools, policy, capability, replies, authorSeed = null } = {}) {
  return contentIdOf({ request, system, tools, policy, capability, replies, authorSeed });
}

export function validateHarnessScenario(artifact) {
  const errors = envelopeErrors(artifact, HARNESS_SCENARIO_SCHEMA, "orchestrator");
  if (!isObject(artifact)) return result(errors);
  if (!isString(artifact.request)) errors.push("request is required");
  if (!(artifact.system === null || typeof artifact.system === "string")) errors.push("system must be a string or null");
  for (const key of ["tools", "replies"]) if (!Array.isArray(artifact[key])) errors.push(`${key} must be a list`);
  for (const key of ["policy", "capability"]) if (!isObject(artifact[key])) errors.push(`${key} must be an object`);
  if (Array.isArray(artifact.replies) && artifact.replies.length === 0) errors.push("a scenario needs at least one recorded reply");
  if (!(artifact.authorSeed === null || Number.isInteger(artifact.authorSeed))) errors.push("authorSeed must be an integer or null");
  if (!isStringList(artifact.reasons) || artifact.reasons.length === 0) errors.push("reasons must name why it was exported");
  const expect = artifact.expect;
  if (!isObject(expect) || !isString(expect.stopReason) || !isStringList(expect.outcomes) || !isStringList(expect.errors)
    || !(expect.firstSuccessTurn === null || Number.isInteger(expect.firstSuccessTurn))) {
    errors.push("expect must be { stopReason, outcomes, firstSuccessTurn, errors }");
  }
  const source = artifact.source;
  if (!isObject(source) || !isString(source.engineVersion)) errors.push("source.engineVersion is required");
  if (!isString(artifact.scenarioId)) {
    errors.push("scenarioId is required");
  } else if (Array.isArray(artifact.tools) && Array.isArray(artifact.replies) && isObject(artifact.policy) && isObject(artifact.capability)) {
    let expected = null;
    try { expected = harnessScenarioId(artifact); } catch (error) { errors.push(`scenario: ${error.message}`); }
    if (expected && artifact.scenarioId !== expected) errors.push("scenarioId must be the content id of what a replay depends on");
  }
  return result(errors);
}
