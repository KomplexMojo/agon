/**
 * #1242 — the host that builds a level from a grade, the player's delver, a seed and a model: it
 * sequences the personas and decides nothing (tracker #1242; the entry point of #1251).
 *
 *   Allocator      resolveBuildEnvelope         the grade's budget
 *   Configurator   profileDelver                 the delver as a profile the fit is judged on
 *   Director       buildLevelBuildPrompt/tools   what the model is asked, what it may answer
 *   Orchestrator   createLevelBuildRound         the model round: look-ups, one commit, its usage
 *   Configurator   expandRecipeChoice            each choice → create specs
 *   Allocator      planBuildSpend                which choices the grade's dungeon share can hold
 *   Director       buildLevelBuildPlan           the plan, content-addressed
 *   Configurator   assembleLevelBuildRequest     the one `agon create` request
 *   (existing)     authorLevel                   the build: placement, maximizer, the Allocator's receipt
 *   Configurator   nextBackoff                   a refused build, smaller, with no further model call
 *   Allocator      reconcileLevelBuild, buildLevelBuildCost   spend against the envelope, and the cost
 *
 * Replay: the same grade, delver, seed, recipe choices and `createdAt` rebuild the same level. `choices`
 * given up front skip the model round (`usage` is then a build with no model).
 * Model IO goes through `ports/effects.js`, as every harness round's does. Nothing here reads a file or
 * the clock: `now`, `createdAt` and `runId` are the caller's.
 */
import {
  buildLevelBuildCost,
  planBuildSpend,
  reconcileLevelBuild,
  resolveBuildEnvelope,
} from "../personas/allocator/persona.js";
import {
  MAX_LEVEL_BUILD_BACKOFFS,
  assembleLevelBuildRequest,
  expandRecipeChoice,
  levelBuildQuoteKeys,
  nextBackoff,
  parseRecipeId,
  profileDelver,
} from "../personas/configurator/persona.js";
import {
  LEVEL_BUILD_LAYERS,
  LEVEL_BUILD_TOOLS,
  buildLevelBuildPlan,
  buildLevelBuildPrompt,
  levelBuildTools,
  normalizeLevelBuildChoices,
} from "../personas/director/persona.js";
import { buildLevelBuildUsage, createLevelBuildRound } from "../personas/orchestrator/persona.js";
import { createRecipeCatalogue } from "./recipe-catalogue.js";
import { authorLevel } from "./author-level.js";
import { complete } from "./harness-host.js";

const FIND_LIMIT = 8;

function trimRow(row) {
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    ...(row.cost === undefined ? {} : { cost: row.cost }),
    ...(row.needs ? { needsParams: row.needs } : {}),
    ...(row.params && Object.keys(row.params).length > 0 ? { params: Object.keys(row.params) } : {}),
    ...(row.layers ? { layers: row.layers } : {}),
    ...(row.fit ? { fit: row.fit } : {}),
    ...(row.fitsBudget === undefined ? {} : { fitsBudget: row.fitsBudget }),
  };
}

/** How many rows of each layer's shortlist the first prompt carries (#1257). */
const SHORTLIST_LIMIT = 6;

/**
 * The first prompt's shortlist (#1257): for each layer, the catalogue's best fits for THIS delver that the
 * grade's dungeon share can hold, found once here rather than by a model look-up (each look-up is a full
 * round that resends the whole conversation). A ranking, not a rule: the look-up tools still reach every
 * recipe. The same grade, delver and seed always give the same shortlist.
 */
function createShortlist({ catalogue, delver, envelope }) {
  return Object.fromEntries(LEVEL_BUILD_LAYERS.map((layer) => [layer,
    catalogue.find({ layer, delver, remainingTokens: envelope.dungeonTokens, onlyAffordable: true, limit: SHORTLIST_LIMIT }).map((row) => ({
      id: row.id,
      cost: typeof row.cost === "object" ? row.cost?.warden : row.cost,
      band: row.fit?.band,
      description: row.description,
      ...(row.needs ? { needsParams: row.needs } : {}),
      ...(row.params && Object.keys(row.params).length > 0 ? { params: Object.keys(row.params) } : {}),
    }))]));
}

/** What the model's look-ups are answered with: the catalogue's own rows, trimmed to what a choice needs. */
function createLookups({ catalogue, delver, envelope }) {
  return (tool, args = {}) => {
    try {
      if (tool === LEVEL_BUILD_TOOLS.list) {
        const rows = catalogue.find({ layer: args.layer, kind: args.kind, delver, remainingTokens: envelope.dungeonTokens, limit: Number.isInteger(args.limit) ? args.limit : FIND_LIMIT });
        return JSON.stringify(rows.map((row) => trimRow(row)));
      }
      if (tool === LEVEL_BUILD_TOOLS.show) {
        const row = catalogue.show(String(args.id ?? ""), { role: "warden" });
        return JSON.stringify(row);
      }
    } catch (error) {
      return `No result: ${error.message}`;
    }
    return `Unknown tool ${tool}.`;
  };
}

/** Expand and price every choice; the reasons any cannot be built are returned, never thrown. */
function expandChoices({ catalogue, choices }) {
  const errors = [];
  const expansions = choices.map((choice, index) => {
    try {
      const priced = catalogue.price({ ...choice, index: index + 1 });
      if (priced.unpriced.length > 0) errors.push(`${choice.id} has parts with no Allocator price (${priced.unpriced.join(", ")}).`);
      return { choice, expansion: priced.expansion, cost: priced.cost, unpriced: priced.unpriced };
    } catch (error) {
      errors.push(`${choice.id}: ${error.message}`);
      return null;
    }
  });
  return { expansions: expansions.filter(Boolean), errors };
}

/**
 * Build a level. Returns `{ ok, plan, usage, cost, spend, request, backoffs, refused, buildResult, choicesFrom }` (`ok` false, with
 * `errors`, when the model made no usable plan or no build could be made).
 * @param {object} options
 * @param {string} options.grade  H to S
 * @param {string|object} options.delver  the player's delver: a `--delver` spec or its fields (kept as it is)
 * @param {number} options.seed
 * @param {object} [options.provider]  the model (an adapter with `complete`); omit when `choices` are given
 * @param {object[]} [options.choices]  recipe choices `{ layer, id, params?, count?, strategy? }`, skipping the model round
 * @param {number} [options.budgetOverride]
 * @param {string} [options.request]  what the player asked for, in words, shown to the model
 * @param {object} [options.modelPricing]  `{ currency, inputPerMTok, outputPerMTok, source? }` for the model used
 * @param {object} [options.adapter]  the solver adapter the build hosts placement on
 * @param {string} options.runId
 * @param {string} options.createdAt
 * @param {() => number} options.now  milliseconds
 * @param {object} [options.policy]  round policy overrides
 */
export async function runLevelBuild({ grade, delver, seed, provider, choices: givenChoices, budgetOverride, request, modelPricing, adapter, runId, createdAt, now, policy, catalogue: givenCatalogue } = {}) {
  if (!runId || !createdAt) throw new Error("runLevelBuild needs a runId and a createdAt.");
  if (typeof now !== "function") throw new Error("runLevelBuild needs an injected now().");
  if (!Number.isSafeInteger(seed) || seed < 0) throw new Error("a level build needs a non-negative whole seed.");
  const delverSpec = typeof delver === "string" ? delver : Object.entries(delver ?? {}).map(([key, value]) => `${key}=${value}`).join(";");
  const envelope = resolveBuildEnvelope({ grade, budgetOverride });
  const profile = profileDelver(delverSpec);
  const catalogue = givenCatalogue ?? createRecipeCatalogue();
  const known = catalogue.knownNames();
  const meta = { id: `${runId}-build`, runId, createdAt };

  // ── 1. the model's choices (the Orchestrator's round), or the choices a caller replays ──
  let choices;
  let usage;
  let rounds = null;
  if (givenChoices !== undefined) {
    const normalized = normalizeLevelBuildChoices({ choices: givenChoices }, { known, parseId: parseRecipeId });
    if (normalized.errors) return { ok: false, errors: normalized.errors, envelope };
    choices = normalized.choices;
    usage = buildLevelBuildUsage({ provider: {}, loop: null, outcome: "chosen", meta: { ...meta, id: `${runId}-usage` } });
  } else {
    if (!provider || typeof provider.complete !== "function") throw new Error("runLevelBuild needs a model provider, or the recipe choices to build from.");
    const prompt = buildLevelBuildPrompt({ grade: envelope.grade, delver: profile, envelope, request, shortlist: createShortlist({ catalogue, delver: delverSpec, envelope }) });
    const round = createLevelBuildRound({ prompt, tools: levelBuildTools(), provider, policy, capability: provider.capability, now, meta: { ...meta, id: `${runId}-usage` } });
    const lookups = createLookups({ catalogue, delver: delverSpec, envelope });
    const validateChoices = (args) => {
      const normalized = normalizeLevelBuildChoices(args, { known, parseId: parseRecipeId });
      if (normalized.errors) return { valid: false, errors: normalized.errors };
      const { expansions, errors } = expandChoices({ catalogue, choices: normalized.choices });
      if (errors.length > 0) return { valid: false, errors };
      const built = assembleLevelBuildRequest({ plan: { grade: envelope.grade, seed, delver: { spec: delverSpec } }, expansions });
      return built.errors.length > 0 ? { valid: false, errors: built.errors } : { valid: true, errors: [] };
    };
    let step = round.begin();
    while (!step.done) {
      const pending = step.request;
      if (pending.type === "complete") step = round.fulfill(await complete(provider, pending.effect), "complete");
      else if (pending.type === "info") step = round.fulfill({ text: lookups(pending.tool, pending.args) }, "info");
      else if (pending.type === "validate") step = round.fulfill(validateChoices(pending.args), "validate");
      else throw new Error(`Unknown level-build request ${pending.type}.`);
    }
    usage = step.usage;
    rounds = step.loop;
    if (step.args === null) {
      const cost = buildLevelBuildCost({ planId: "none", envelope, receipt: null, usage, modelPricing, meta: { ...meta, id: `${runId}-cost` } });
      return { ok: false, errors: [usage.error], usage, cost, envelope, rounds };
    }
    choices = normalizeLevelBuildChoices(step.args, { known, parseId: parseRecipeId }).choices;
  }

  // ── 2. the Allocator's fit, before anything is built: what the dungeon share can hold ──
  // Choices the share cannot hold are backed off in the Configurator's fixed order until it can (or nothing
  // more can go); an unpriced choice is refused outright, never priced at a guess.
  const priced = expandChoices({ catalogue, choices });
  if (priced.errors.length > 0) return { ok: false, errors: priced.errors, usage, envelope };
  const costOf = new Map(choices.map((choice, index) => [choice, priced.expansions[index].cost]));
  let live = [...choices];
  const backoffs = [];
  let refused = [];
  for (;;) {
    const keys = levelBuildQuoteKeys(live);
    const fitted = planBuildSpend({ envelope, quotes: keys.map((entry) => ({ key: entry.key, cost: costOf.get(live[entry.key]), priority: entry.priority, required: entry.required })) });
    const blocking = fitted.refused.filter((entry) => entry.code !== "backed_off");
    if (blocking.some((entry) => entry.code === "unpriced")) return { ok: false, errors: blocking.map((entry) => entry.message), usage, envelope, refused: fitted.refused };
    if (blocking.length === 0) {
      refused = fitted.refused;
      backoffs.push(...fitted.refused.map((entry) => ({ action: "drop", id: live[entry.key].id, layer: live[entry.key].layer, because: entry.message })));
      live = live.filter((_, index) => fitted.approved.includes(index));
      break;
    }
    const next = nextBackoff(live);
    if (!next) return { ok: false, errors: blocking.map((entry) => entry.message), usage, envelope, refused: fitted.refused };
    backoffs.push({ ...next.step, because: blocking[0].message });
    live = next.choices;
  }

  // The plan is the model's choices, as chosen: it is what a replay is given.
  const tactics = priced.expansions.flatMap(({ expansion }) => expansion.tactics);
  const plan = buildLevelBuildPlan({ grade: envelope.grade, budgetOverride: envelope.budgetOverride, delverSpec, delverProfile: profile, seed, choices, tactics, meta: { ...meta, id: `${runId}-plan` } });

  // ── 3. the build, and a smaller one each time it is refused: no further model call ──
  let buildResult = null;
  let assembled = null;
  let lastError = null;
  // The ladder, each rung deterministic: the design with the maximizer, the same design without it (its
  // share-blind split is the usual reason a receipt is denied, #1252), then a smaller design.
  let maximized = true;
  for (let attempt = 0; attempt <= MAX_LEVEL_BUILD_BACKOFFS; attempt += 1) {
    const { expansions, errors } = expandChoices({ catalogue, choices: live });
    if (errors.length > 0) { lastError = errors.join("; "); break; }
    let built = false;
    for (const maximize of [true, false]) {
      assembled = assembleLevelBuildRequest({ plan: { ...plan, choices: live }, expansions, maximize });
      if (assembled.errors.length > 0) { lastError = assembled.errors.join("; "); break; }
      try {
        ({ buildResult } = await authorLevel([...assembled.argv, "--run-id", runId, "--created-at", createdAt], { adapter }));
        built = true;
        maximized = maximize;
        if (!maximize) backoffs.push({ action: "no_maximizer", because: lastError });
        break;
      } catch (error) {
        lastError = error?.message || String(error);
      }
    }
    if (built) break;
    const next = nextBackoff(live);
    if (!next) break;
    backoffs.push({ ...next.step, because: lastError });
    live = next.choices;
  }
  if (!buildResult) {
    return { ok: false, errors: [`no level could be built from these choices: ${lastError}`], plan, usage, envelope, backoffs, refused };
  }

  // ── 4. what it cost ──
  const receipt = buildResult.budgetReceipt;
  const cost = buildLevelBuildCost({ planId: plan.planId, envelope, receipt, usage, modelPricing, meta: { ...meta, id: `${runId}-cost` } });
  return {
    ok: true,
    plan,
    usage,
    cost,
    spend: reconcileLevelBuild({ envelope, receipt }),
    envelope,
    request: assembled,
    chosen: live,
    maximized,
    backoffs,
    refused,
    buildResult,
    rounds,
  };
}
