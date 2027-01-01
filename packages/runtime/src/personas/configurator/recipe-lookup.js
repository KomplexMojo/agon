/**
 * #1244 — recipe identity, lookup fit and composite expansion: the Configurator's half of building a
 * level from recipes (tracker #1242).
 *
 * The Configurator owns what a recipe IS (configuration recipes, `recipes.js`; encounter recipes,
 * `recipes/encounter-recipes.json`) and what a choice of one EXPANDS to. It does not own a price: the
 * recipe catalogue (commands/recipe-catalogue.js) attaches the Allocator's quote, and filters on it.
 *
 * Identity. Every recipe is `<kind>:<name>`: `config:tank`, `strategy:kite`, `tactic:ambush`,
 * `encounter:boss-with-minions`. A bare name is accepted where exactly one kind holds it.
 *
 * Delver fit. `profileDelver` reads the player's delver (a `--delver` spec string or its fields) into a
 * versioned, plain profile: the affinities it holds and the vitals it has. `delverFit` compares a
 * recipe against it with the affinity table's opposites and nothing else: no number here is a rule.
 *
 * Composite encounters expand only to existing create specs (warden, resource and hazard spec strings
 * and placement tactics); `expandRecipeChoice` is the single place a choice becomes specs, so the same
 * identity and input always give the same expansion.
 */
import ENCOUNTERS from "./recipes/encounter-recipes.json" with { type: "json" };
import { AFFINITY_KINDS } from "../../contracts/domain-constants.js";
import { GAME_VITAL_KEYS } from "../../contracts/game-vocabulary.js";
import { getOppositeAffinityKind } from "../../../../core-ts/src/state/affinity.ts";
import { configurationRecipe, configurationRecipeNames, expandConfigurationRecipe } from "./recipes.js";

export const RECIPE_ID_KINDS = Object.freeze(["config", "strategy", "tactic", "encounter"]);
export const RECIPE_LAYERS = Object.freeze(["entry", "threat", "reward", "final"]);
export const DELVER_PROFILE_SCHEMA_VERSION = 1;
const RESTORABLE_VITALS = Object.freeze(["health", "mana", "stamina"]);
const NAME = /^[a-z][a-z0-9_]*([-_][a-z0-9]+)*$/;
/** A warden this much stronger than the delver is `stronger`; this much weaker, `weaker`. */
const WEAKER_BELOW = 0.6;
const STRONGER_ABOVE = 1.6;

function fail(message) {
  throw new Error(`encounter recipe catalogue: ${message}`);
}

function loadEncounters(source) {
  const seen = new Set();
  const rows = (source?.recipes ?? []).map((recipe) => {
    const label = `encounter ${JSON.stringify(recipe?.name)}`;
    if (typeof recipe?.name !== "string" || !NAME.test(recipe.name)) fail(`${label}: name must be lowercase kebab-case.`);
    if (seen.has(recipe.name)) fail(`${label} is listed twice.`);
    seen.add(recipe.name);
    for (const key of ["title", "description"]) if (typeof recipe[key] !== "string" || recipe[key].trim() === "") fail(`${label}: ${key} must be a non-empty string.`);
    if (!Array.isArray(recipe.layers) || recipe.layers.length === 0 || !recipe.layers.every((layer) => RECIPE_LAYERS.includes(layer))) {
      fail(`${label}: layers must list ${RECIPE_LAYERS.join(", ")}.`);
    }
    const parts = ["wardens", "resources", "hazards", "tactics"].reduce((sum, key) => sum + (recipe[key]?.length ?? 0), 0);
    if (parts === 0) fail(`${label}: it expands to nothing.`);
    return Object.freeze(structuredClone(recipe));
  });
  if (rows.length === 0) fail("recipes must be a non-empty list.");
  return Object.freeze(rows);
}

const ENCOUNTER_RECIPES = loadEncounters(ENCOUNTERS);
const ENCOUNTER_BY_NAME = new Map(ENCOUNTER_RECIPES.map((recipe) => [recipe.name, recipe]));

/** `<kind>:<name>`. */
export function recipeId(kind, name) {
  if (!RECIPE_ID_KINDS.includes(kind)) throw new Error(`recipe kind must be one of ${RECIPE_ID_KINDS.join(", ")}, got ${JSON.stringify(kind)}.`);
  if (typeof name !== "string" || name === "") throw new Error("a recipe identity needs a name.");
  return `${kind}:${name}`;
}

/**
 * A recipe identity (`config:tank`, or a bare name held by one kind only) → `{ kind, name, id }`.
 * `known` lists the names each kind holds: `{ config?, strategy?, tactic?, encounter? }`; the
 * Configurator's own kinds are filled in when absent. Throws, naming what is known, otherwise.
 */
export function parseRecipeId(text, known = {}) {
  const raw = String(text ?? "").trim();
  if (raw === "") throw new Error("a recipe identity is empty.");
  const names = {
    config: known.config ?? configurationRecipeNames(),
    strategy: known.strategy ?? [],
    tactic: known.tactic ?? [],
    encounter: known.encounter ?? ENCOUNTER_RECIPES.map((recipe) => recipe.name),
  };
  const colon = raw.indexOf(":");
  if (colon > 0) {
    const kind = raw.slice(0, colon);
    const name = raw.slice(colon + 1);
    if (!RECIPE_ID_KINDS.includes(kind)) throw new Error(`unknown recipe kind ${JSON.stringify(kind)} in ${JSON.stringify(raw)} (one of ${RECIPE_ID_KINDS.join(", ")}).`);
    if (!names[kind].includes(name)) throw new Error(`unknown ${kind} recipe ${JSON.stringify(name)} (known: ${names[kind].join(", ")}).`);
    return { kind, name, id: recipeId(kind, name) };
  }
  const holders = RECIPE_ID_KINDS.filter((kind) => names[kind].includes(raw));
  if (holders.length === 0) throw new Error(`unknown recipe ${JSON.stringify(raw)}; give <kind>:<name> (agon recipes lists them).`);
  if (holders.length > 1) throw new Error(`recipe name ${JSON.stringify(raw)} is held by ${holders.join(" and ")}; give ${holders.map((kind) => `${kind}:${raw}`).join(" or ")}.`);
  return { kind: holders[0], name: raw, id: recipeId(holders[0], raw) };
}

/** Encounter recipes as the listing shows them (no price: the catalogue asks the Allocator). */
export function describeEncounterRecipes() {
  return ENCOUNTER_RECIPES.map((recipe) => ({
    name: recipe.name,
    title: recipe.title,
    description: recipe.description,
    layers: [...recipe.layers],
    params: Object.fromEntries(Object.entries(recipe.params ?? {}).map(([key, value]) => [key, { ...value }])),
    adds: Object.fromEntries(["wardens", "resources", "hazards", "tactics"].filter((key) => recipe[key]?.length).map((key) => [key, recipe[key].length])),
    ...(recipe.supports ? { supports: recipe.supports.startsWith("{") ? "param:vital" : recipe.supports } : {}),
  }));
}

/** The encounter recipe called `name`, or undefined. Frozen. */
export function encounterRecipe(name) {
  return ENCOUNTER_BY_NAME.get(name);
}

export function encounterRecipeNames() {
  return ENCOUNTER_RECIPES.map((recipe) => recipe.name);
}

// ── the delver profile ────────────────────────────────────────────────────────────────────────

function readSpecFields(spec) {
  const fields = new Map();
  for (const part of String(spec).split(";").map((entry) => entry.trim()).filter(Boolean)) {
    const equals = part.indexOf("=");
    if (equals <= 0) throw new Error(`delver spec: "${part}" is not key=value.`);
    fields.set(part.slice(0, equals).trim(), part.slice(equals + 1).trim());
  }
  return fields;
}

function readAffinityList(text) {
  return String(text).split(",").map((entry) => entry.trim()).filter(Boolean).map((entry) => {
    const [kind, expression] = entry.split(":").map((part) => part.trim().toLowerCase());
    if (!AFFINITY_KINDS.includes(kind)) throw new Error(`delver spec: unknown affinity kind ${JSON.stringify(kind)} in ${JSON.stringify(entry)}.`);
    return { kind, expression: expression || "push" };
  });
}

function readVitalList(text) {
  const vitals = {};
  for (const entry of String(text).split(",").map((part) => part.trim()).filter(Boolean)) {
    const parts = entry.split(":").map((part) => part.trim());
    const key = parts[0]?.toLowerCase();
    if (!GAME_VITAL_KEYS.includes(key)) throw new Error(`delver spec: unknown vital ${JSON.stringify(parts[0])}.`);
    // vital:max:regen, or vital:current:max:regen
    const max = Number(parts.length >= 4 ? parts[2] : parts[1]);
    if (!Number.isFinite(max)) throw new Error(`delver spec: vital ${key} has no number for max.`);
    vitals[key] = { max };
  }
  return vitals;
}

const powerOf = (vitals) => GAME_VITAL_KEYS.reduce((sum, key) => sum + (vitals?.[key]?.max ?? 0), 0);

/**
 * The player's delver as a plain profile, from a `--delver` spec string (`recipe=`, `kind=`,
 * `affinities=`, `vitals=` are read; any other field is the build's) or an object with the same fields.
 * `{ schemaVersion, recipe?, kind?, affinities: [{ kind, expression }], vitals: { key: { max } }, power }`.
 */
export function profileDelver(input) {
  const fields = typeof input === "string" ? readSpecFields(input) : new Map(Object.entries(input ?? {}).filter(([, value]) => value !== undefined && value !== null).map(([key, value]) => [key, String(value)]));
  if (fields.size === 0) throw new Error("a delver is needed to build a level: give its spec (recipe=<name> or affinities=...).");
  let affinities = [];
  let vitals = {};
  let recipe;
  let kind;
  if (fields.has("recipe")) {
    recipe = fields.get("recipe").toLowerCase();
    kind = fields.get("kind")?.toLowerCase();
    const expanded = expandConfigurationRecipe({ name: recipe, role: "delver", kind, label: "delver" });
    affinities = expanded.affinities.map(({ kind: of, expression }) => ({ kind: of, expression }));
    vitals = Object.fromEntries(Object.entries(expanded.vitals).map(([key, vital]) => [key, { max: vital.max }]));
    kind = expanded.kind ?? kind;
  }
  if (fields.has("affinities")) affinities = readAffinityList(fields.get("affinities"));
  else if (fields.has("affinity") && affinities.length === 0) affinities = [{ kind: fields.get("affinity").toLowerCase(), expression: "push" }];
  if (fields.has("vitals")) vitals = { ...vitals, ...readVitalList(fields.get("vitals")) };
  if (affinities.length === 0 && Object.keys(vitals).length === 0) {
    throw new Error("a delver needs a recipe, affinities or vitals for a level to be built around it.");
  }
  for (const entry of affinities) if (!AFFINITY_KINDS.includes(entry.kind)) throw new Error(`delver spec: unknown affinity kind ${JSON.stringify(entry.kind)}.`);
  return { schemaVersion: DELVER_PROFILE_SCHEMA_VERSION, ...(recipe ? { recipe } : {}), ...(kind ? { kind } : {}), affinities, vitals, power: powerOf(vitals) };
}

/** The vitals a delver is lowest in, weakest first (ties in vital order): what a reward helps most. */
export function delverNeeds(profile) {
  return RESTORABLE_VITALS.map((key, order) => ({ key, max: profile?.vitals?.[key]?.max ?? 0, order }))
    .sort((left, right) => left.max - right.max || left.order - right.order).map(({ key }) => key);
}

/**
 * How a recipe sits against the delver. For a configuration recipe played as a warden:
 * `counters` (its kinds that oppose a kind the delver holds), `shared` (kinds both hold) and `band`
 * (`weaker` / `even` / `stronger` by total vital maxima). For an encounter that restores a vital:
 * `helps` (that vital's place in the delver's needs, 0 = weakest). Anything else: `{ band: "n/a" }`.
 */
export function delverFit({ kind, name, params = {} }, profile) {
  if (!profile) return { band: "n/a" };
  const held = new Set((profile.affinities ?? []).map((entry) => entry.kind));
  if (kind === "config") {
    const expanded = expandConfigurationRecipe({ name, role: "warden", kind: params.kind, label: "warden" });
    const kinds = [...new Set(expanded.affinities.map((entry) => entry.kind))];
    const counters = kinds.filter((of) => held.has(getOppositeAffinityKind(of)));
    const shared = kinds.filter((of) => held.has(of));
    const ratio = profile.power > 0 ? powerOf(expanded.vitals) / profile.power : null;
    const band = ratio === null ? "n/a" : ratio < WEAKER_BELOW ? "weaker" : ratio > STRONGER_ABOVE ? "stronger" : "even";
    return { band, counters, shared, ...(ratio === null ? {} : { powerRatio: Math.round(ratio * 100) / 100 }) };
  }
  if (kind === "encounter") {
    const recipe = ENCOUNTER_BY_NAME.get(name);
    const vital = recipe?.supports === "{vital}" ? params.vital ?? recipe.params?.vital?.default : recipe?.supports;
    if (vital && RESTORABLE_VITALS.includes(vital)) return { band: "n/a", supports: vital, helps: delverNeeds(profile).indexOf(vital) };
  }
  return { band: "n/a" };
}

/** Does a recipe of the row's kind belong in `layer` for this profile? Used to rank, never to refuse. */
export function layerFitScore(row, fit, layer) {
  if (!layer) return 0;
  if (row.kind === "encounter") {
    const belongs = row.layers?.includes(layer) ? 2 : 0;
    const helps = layer === "reward" && typeof fit?.helps === "number" && fit.helps >= 0 ? 2 - Math.min(2, fit.helps) : 0;
    return belongs + helps;
  }
  if (row.kind !== "config") return 0;
  const bandScore = { entry: { weaker: 2, even: 1, stronger: -1 }, threat: { weaker: 0, even: 2, stronger: 1 }, final: { weaker: -1, even: 1, stronger: 2 }, reward: { weaker: 1, even: 1, stronger: 0 } };
  return (bandScore[layer]?.[fit?.band] ?? 0) + (layer === "entry" ? 0 : Math.min(2, fit?.counters?.length ?? 0));
}

// ── expansion ─────────────────────────────────────────────────────────────────────────────────

function fill(value, params, label) {
  return String(value).replace(/\{(\w+)\}/g, (_, key) => {
    if (params[key] === undefined || params[key] === null || params[key] === "") throw new Error(`${label}: param ${key} is needed.`);
    return String(params[key]);
  });
}

function specOf(fields, params, label, ids) {
  const parts = [];
  for (const [key, raw] of Object.entries(fields)) {
    if (typeof raw === "string" && raw.includes("{")) {
      const unset = [...raw.matchAll(/\{(\w+)\}/g)].some(([, name]) => params[name] === undefined || params[name] === "");
      if (unset && key === "kind") continue; // an optional {kind} left out
    }
    const value = key === "id" ? ids(fill(raw, params, label)) : fill(raw, params, label);
    parts.push(`${key}=${value}`);
  }
  return parts.join(";");
}

/**
 * One chosen recipe → the create specs it stands for:
 * `{ id, kind, name, wardens: [spec], resources: [spec], hazards: [spec], tactics: [spec] }`.
 * `index` makes ids unique across a build (`entry-1-keeper`). Same input, same output.
 *   config:   a warden `recipe=<name>[;kind=][;count=][;strategy-recipe=]` holding its post (`defending`)
 *   strategy: refused alone (it adds a standing order to a warden: give `strategy` with a config recipe)
 *   tactic:   the placement tactic `name[;params]`
 *   encounter: its data, params filled in
 * @param {{ id: string, params?: object, count?: number, strategy?: string, index?: number, layer?: string }} choice
 */
export function expandRecipeChoice(choice, known = {}) {
  const parsed = parseRecipeId(choice?.id, known);
  const params = { ...(choice.params ?? {}) };
  const index = Number.isInteger(choice.index) ? choice.index : 1;
  const prefix = `${choice.layer ?? "build"}-${index}`;
  const ids = (id) => `${prefix}-${id}`;
  const label = `recipe ${parsed.id}`;
  // `parts` is the same expansion as data, for the Allocator to quote: wardens `{ recipe, kind?, count }`,
  // resources `{ permanenceMode, vital, delta }`, tactics `{ tactic, kind? }`.
  const out = { id: parsed.id, kind: parsed.kind, name: parsed.name, wardens: [], resources: [], hazards: [], tactics: [], parts: { wardens: [], resources: [], tactics: [] } };
  if (parsed.kind === "config") {
    if (!configurationRecipe(parsed.name)) throw new Error(`${label} is not a configuration recipe.`);
    const count = choice.count === undefined ? 1 : choice.count;
    if (!Number.isSafeInteger(count) || count < 1 || count > 20) throw new Error(`${label}: count must be a whole number from 1 to 20.`);
    const fields = [`id=${prefix}-${parsed.name}`, `count=${count}`, `recipe=${parsed.name}`, ...(params.kind ? [`kind=${params.kind}`] : []), "motivation=defending",
      ...(choice.strategy ? [`strategy-recipe=${choice.strategy}`] : [])];
    out.wardens.push(fields.join(";"));
    out.parts.wardens.push({ recipe: parsed.name, ...(params.kind ? { kind: params.kind } : {}), count });
    return out;
  }
  if (parsed.kind === "strategy") throw new Error(`${label}: a strategy recipe is a standing order, not a piece of a level; give it as \`strategy\` beside a config recipe.`);
  if (parsed.kind === "tactic") {
    out.tactics.push(params.kind ? `${parsed.name};kind=${params.kind}` : parsed.name);
    out.parts.tactics.push({ tactic: parsed.name, ...(params.kind ? { kind: params.kind } : {}) });
    return out;
  }
  const recipe = ENCOUNTER_BY_NAME.get(parsed.name);
  if (!recipe) throw new Error(`${label} is not an encounter recipe.`);
  for (const [name, def] of Object.entries(recipe.params ?? {})) {
    if (params[name] === undefined && def.default !== undefined) params[name] = def.default;
    if (params[name] === undefined && !def.optional) throw new Error(`${label}: param ${name} is needed (a ${def.kind}).`);
    if (def.kind === "config" && params[name] !== undefined && !configurationRecipe(params[name])) throw new Error(`${label}: param ${name} must name a configuration recipe, got ${JSON.stringify(params[name])}.`);
    if (def.kind === "vital" && params[name] !== undefined && !RESTORABLE_VITALS.includes(params[name])) throw new Error(`${label}: param ${name} must be one of ${RESTORABLE_VITALS.join(", ")}.`);
    if (def.kind === "affinity" && params[name] !== undefined && !AFFINITY_KINDS.includes(params[name])) throw new Error(`${label}: param ${name} must be an affinity kind.`);
  }
  const unknown = Object.keys(params).filter((name) => !(name in (recipe.params ?? {})));
  if (unknown.length > 0) throw new Error(`${label}: unknown param ${unknown.join(", ")} (${Object.keys(recipe.params ?? {}).join(", ") || "none"}).`);
  // The encounter's own ids are prefixed, so the tactic params that name them are rewritten to match.
  const localIds = new Map();
  for (const fields of recipe.wardens ?? []) {
    const local = fields.id;
    const full = ids(local);
    localIds.set(`${local}-1`, `${full}-1`);
  }
  for (const fields of recipe.wardens ?? []) {
    out.wardens.push(`count=1;${specOf(fields, params, label, ids)}`);
    out.parts.wardens.push({ recipe: fill(fields.recipe, params, label), ...(fields.kind && params.kind ? { kind: params.kind } : {}), count: 1 });
  }
  for (const fields of recipe.resources ?? []) {
    out.resources.push(specOf(fields, params, label, ids));
    out.parts.resources.push({ permanenceMode: fields.permanenceMode, vital: fill(fields.vital, params, label), delta: Number(fields.delta) });
  }
  for (const fields of recipe.hazards ?? []) out.hazards.push(specOf(fields, params, label, ids));
  for (const text of recipe.tactics ?? []) {
    let tactic = text;
    for (const [local, full] of localIds) tactic = tactic.replaceAll(`leader=${local}`, `leader=${full}`);
    if (params.kind && /^(shrine|minefield)/.test(tactic)) tactic = `${tactic};kind=${params.kind}`;
    out.tactics.push(tactic);
    const [name, ...rest] = tactic.split(";");
    const kind = rest.map((part) => part.split("=")).find(([key]) => key === "kind")?.[1];
    out.parts.tactics.push({ tactic: name, ...(kind ? { kind } : {}) });
  }
  return out;
}
