/**
 * #1245 — the Director's contract for building a level from recipes (tracker #1242): what the model
 * is asked for, what it may answer, and the constrained plan that answer becomes.
 *
 * The model chooses RECIPES, layer by layer: a way in the delver can survive (`entry`), a middle threat
 * (`threat`), a reward that helps this delver (`reward`) and a last challenge (`final`). It never writes
 * a create spec, a price, a vital, a pool count or a layout repair; the Configurator completes the
 * configuration and placement, the Allocator prices and fills the budget. So the answer is checked here
 * against exactly that: identities the catalogue can retrieve, the four layers, and a small set of
 * parameters. An identity the catalogue does not hold is refused by name, never guessed.
 *
 * Pure: no IO and no clock (`meta`, with its `createdAt`, is the caller's). The same intent and seed give
 * the same plan, and the plan's id is its content id.
 */
import { LEVEL_BUILD_PLAN_SCHEMA } from "../../contracts/artifacts.ts";
import { contentIdOf } from "../../contracts/content-id.js";
import { stampPersona, PERSONA_IDS } from "../_shared/persona-stamp.js";
import { RECIPE_LAYERS } from "../configurator/persona.js";
import { normalizeTactics } from "./tactics.js";

/** The layers, in design order: the Configurator names them (it files recipes by them), the Director asks the model for each. */
export const LEVEL_BUILD_LAYERS = RECIPE_LAYERS;
export const LEVEL_BUILD_TOOLS = Object.freeze({ list: "recipes_find", show: "recipe_show", commit: "choose_recipes" });
/** A level holds this many choices at most; the contract is small on purpose. */
export const LEVEL_BUILD_MAX_CHOICES = 8;
const CHOICE_FIELDS = Object.freeze(["layer", "id", "params", "count", "strategy"]);
const PARAM_KEYS = Object.freeze(["recipe", "kind", "vital"]);

/** The JSON Schema of the commit tool: a list of `{ layer, id, params?, count?, strategy? }` and nothing else. */
export const LEVEL_BUILD_CHOICE_PARAMETERS = Object.freeze({
  type: "object",
  properties: {
    choices: {
      type: "array",
      minItems: 1,
      maxItems: LEVEL_BUILD_MAX_CHOICES,
      items: {
        type: "object",
        properties: {
          layer: { type: "string", enum: [...LEVEL_BUILD_LAYERS] },
          id: { type: "string", description: "A recipe identity, <kind>:<name>, as recipes_find or recipe_show gave it." },
          params: { type: "object", description: "The recipe's own parameters (recipe, kind, vital), where its row lists them." },
          count: { type: "integer", minimum: 1, maximum: 20 },
          strategy: { type: "string", description: "A strategy recipe name, beside a configuration recipe." },
        },
        required: ["layer", "id"],
      },
    },
  },
  required: ["choices"],
});

/** The tools the model round exposes: two look-ups (`info`) and the one commit. */
export function levelBuildTools() {
  return [
    {
      name: LEVEL_BUILD_TOOLS.list,
      verb: "info",
      description: "Find recipes that suit a layer for this delver and the budget left. Arguments: layer (entry, threat, reward, final), kind (config, strategy, tactic, encounter), limit. Returns identities, one-line descriptions, prices and how each fits the delver.",
      parameters: { type: "object", properties: {
        layer: { type: "string", enum: [...LEVEL_BUILD_LAYERS] },
        kind: { type: "string", enum: ["config", "strategy", "tactic", "encounter"] },
        limit: { type: "integer", minimum: 1, maximum: 12 },
      } },
    },
    {
      name: LEVEL_BUILD_TOOLS.show,
      verb: "info",
      description: "Show one recipe by identity (<kind>:<name>) in full, with its price and what it expands to.",
      parameters: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
    },
    {
      name: LEVEL_BUILD_TOOLS.commit,
      verb: "commit",
      changeKind: "author",
      description: "Choose the level's recipes, layer by layer. The engine checks every identity before building; a refusal names what to fix.",
      parameters: LEVEL_BUILD_CHOICE_PARAMETERS,
    },
  ];
}

/**
 * The system and user prompt of the recipe-choice round. `delver` is the Configurator's profile of the
 * player's delver; `envelope` the Allocator's build envelope. Neither carries anything a seat would not
 * know: this is the level designer's prompt, never an actor's.
 */
/**
 * #1257: the shortlist as prompt lines, so most builds need no look-up round. `shortlist` is
 * `{ <layer>: [{ id, cost, band, description, needsParams?, params? }] }`, best fit first, already limited to
 * what the grade's dungeon share can hold; none is a rule, the tools still reach every recipe.
 */
function shortlistLines(shortlist) {
  const layers = Object.entries(shortlist ?? {}).filter(([, rows]) => rows.length > 0);
  if (layers.length === 0) return [];
  return [
    `Shortlist: the best fits for this delver that the dungeon budget can hold, best first (cost in tokens). Choose from these and commit; use ${LEVEL_BUILD_TOOLS.list} or ${LEVEL_BUILD_TOOLS.show} only for a recipe that is not here, or for the parameters of one.`,
    ...layers.flatMap(([layer, rows]) => [`${layer}:`, ...rows.map((row) => {
      const params = [...(row.needsParams ? [`needs ${JSON.stringify(row.needsParams)}`] : []), ...(row.params ? [`params ${row.params.join(", ")}`] : [])];
      return `- ${row.id} (${[`cost ${row.cost ?? "?"}`, row.band ? `fit ${row.band}` : null, ...params].filter(Boolean).join("; ")}): ${row.description}`;
    })]),
  ];
}

export function buildLevelBuildPrompt({ grade, delver, envelope, request, shortlist } = {}) {
  if (!delver) throw new Error("A level-build prompt needs the delver's profile.");
  const kinds = [...new Set((delver.affinities ?? []).map((entry) => entry.kind))];
  const vitals = Object.entries(delver.vitals ?? {}).map(([key, vital]) => `${key} ${vital.max}`).join(", ");
  const system = [
    "You design a dungeon level for one player's delver by choosing RECIPES. You do not write specs, prices, vitals, pool counts or layouts: the engine expands each recipe, prices it, places it and fills the budget.",
    `Use ${LEVEL_BUILD_TOOLS.list} and ${LEVEL_BUILD_TOOLS.show} to read recipes, then call ${LEVEL_BUILD_TOOLS.commit} once with your choices.`,
    "Design the level in layers, in this order:",
    "- entry: a way in the delver can survive;",
    "- threat: a real threat in the middle, one the delver has to deal with;",
    "- reward: a reward that helps THIS delver (its weakest vital, its kinds);",
    "- final: a last challenge, the hardest thing in the level.",
    "The level should be hard for this delver and still beatable. Give each layer at least one choice. Name a recipe only by the identity the tools gave (<kind>:<name>); set `params` only for the parameters a recipe lists (for example an encounter's `recipe`).",
    "Never put a price, a vital, a count of actors beyond `count`, or a coordinate in your answer.",
  ].join("\n");
  const user = [
    `Build a grade ${grade} level for this delver.`,
    `Delver: ${delver.recipe ? `recipe ${delver.recipe}` : "custom"}; affinities ${kinds.join(", ") || "none"}; vitals ${vitals || "unknown"}.`,
    ...(envelope ? [`Budget: ${envelope.budgetTokens} tokens in all, ${envelope.dungeonTokens} for the dungeon side${envelope.budgetOverride === undefined ? "" : " (an override of the grade's budget)"}.`] : []),
    ...(request ? [`The player asked for: ${request}`] : []),
    ...shortlistLines(shortlist),
  ].join("\n");
  return { system, user };
}

/**
 * The model's commit arguments → `{ choices }`, or `{ errors }` naming every defect. `known` is
 * `{ config, strategy, tactic, encounter }` name lists (what the catalogue can retrieve). Each choice is
 * rewritten to its full identity, so `tank` and `config:tank` are the same choice. Structure only:
 * whether a recipe's params and a build's budget hold is the Configurator's and the Allocator's to say.
 */
export function normalizeLevelBuildChoices(args, { known, parseId } = {}) {
  const errors = [];
  const raw = args?.choices;
  if (!Array.isArray(raw) || raw.length === 0) return { errors: ["choices must be a non-empty list of { layer, id }."] };
  if (raw.length > LEVEL_BUILD_MAX_CHOICES) errors.push(`choose at most ${LEVEL_BUILD_MAX_CHOICES} recipes (got ${raw.length}).`);
  if (typeof parseId !== "function") throw new Error("normalizeLevelBuildChoices needs the catalogue's parseId.");
  const choices = raw.map((entry, index) => {
    const at = `choices[${index}]`;
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) { errors.push(`${at} is not an object.`); return null; }
    const unknown = Object.keys(entry).filter((key) => !CHOICE_FIELDS.includes(key));
    if (unknown.length > 0) errors.push(`${at} has ${unknown.join(", ")}; a choice holds only ${CHOICE_FIELDS.join(", ")} (no specs, prices, vitals or coordinates).`);
    if (!LEVEL_BUILD_LAYERS.includes(entry.layer)) errors.push(`${at}.layer must be one of ${LEVEL_BUILD_LAYERS.join(", ")}.`);
    let id;
    try { id = parseId(entry.id, known).id; } catch (error) { errors.push(`${at}: ${error.message}`); }
    const params = {};
    if (entry.params !== undefined) {
      if (!entry.params || typeof entry.params !== "object" || Array.isArray(entry.params)) errors.push(`${at}.params must be an object.`);
      else for (const [key, value] of Object.entries(entry.params)) {
        if (!PARAM_KEYS.includes(key)) errors.push(`${at}.params.${key} is not a recipe parameter (${PARAM_KEYS.join(", ")}).`);
        else if (typeof value !== "string") errors.push(`${at}.params.${key} must be a string.`);
        else params[key] = value;
      }
    }
    if (entry.count !== undefined && !(Number.isSafeInteger(entry.count) && entry.count >= 1 && entry.count <= 20)) errors.push(`${at}.count must be a whole number from 1 to 20.`);
    if (entry.strategy !== undefined && !(typeof entry.strategy === "string" && (known?.strategy ?? []).includes(entry.strategy))) {
      errors.push(`${at}.strategy must name a strategy recipe (${(known?.strategy ?? []).join(", ")}).`);
    }
    return { layer: entry.layer, id, ...(Object.keys(params).length ? { params } : {}), ...(entry.count === undefined ? {} : { count: entry.count }),
      ...(entry.strategy === undefined ? {} : { strategy: entry.strategy }) };
  });
  if (errors.length > 0) return { errors };
  const layers = new Set(choices.map((choice) => choice.layer));
  const missing = LEVEL_BUILD_LAYERS.filter((layer) => !layers.has(layer));
  if (missing.length > 0) return { errors: [`the level needs a choice in every layer; missing: ${missing.join(", ")}.`] };
  // Layers in design order, the model's order kept within a layer: the same choices always plan alike.
  const ordered = [...choices].sort((left, right) => LEVEL_BUILD_LAYERS.indexOf(left.layer) - LEVEL_BUILD_LAYERS.indexOf(right.layer));
  return { choices: ordered };
}

/**
 * The plan: the build's whole intent as one content-addressed artifact. `delverSpec` is the player's
 * delver as typed (kept verbatim by the build), `delverProfile` the Configurator's reading of it.
 * `tactics` are the placement tactics the choices expand to, checked here against the tactics that exist.
 */
export function buildLevelBuildPlan({ grade, budgetOverride, delverSpec, delverProfile, seed, choices, tactics = [], meta } = {}) {
  if (typeof delverSpec !== "string" || delverSpec.trim() === "") throw new Error("A level-build plan needs the player's delver spec.");
  if (!delverProfile) throw new Error("A level-build plan needs the delver's profile.");
  if (!Number.isSafeInteger(seed) || seed < 0) throw new Error("A level-build plan needs a non-negative whole seed.");
  if (!Array.isArray(choices) || choices.length === 0) throw new Error("A level-build plan needs the recipe choices.");
  const hints = { tactics: normalizeTactics(tactics).map((entry) => (entry.params ? `${entry.tactic};${Object.entries(entry.params).map(([key, value]) => `${key}=${value}`).join(";")}` : entry.tactic)) };
  const body = {
    grade: String(grade).toUpperCase(),
    ...(budgetOverride === undefined || budgetOverride === null ? {} : { budgetOverride }),
    seed,
    delver: { spec: delverSpec, profile: JSON.parse(JSON.stringify(delverProfile)) },
    choices: JSON.parse(JSON.stringify(choices)),
    hints,
  };
  return {
    schema: LEVEL_BUILD_PLAN_SCHEMA,
    schemaVersion: 1,
    meta: stampPersona({ ...meta }, PERSONA_IDS.director),
    planId: contentIdOf(body),
    ...body,
  };
}
