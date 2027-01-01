/**
 * The recipe catalogue as every front end reads it (#716): `agon recipes` / `agon recipe`, the MCP
 * tools, the character sheet and the LLM planner. Glue only: the recipes are the Configurator's
 * (configuration) and the Actor's (strategy), each row's price is the Allocator's quote of the
 * recipe's expansion. Nothing here decides what a recipe holds or costs. Strategy recipes have no
 * price (decided): the motivations they add are priced where the spec is. Placement tactics (#956)
 * are listed with what they add per affinity kind, so a themed group can be budgeted before a build.
 */
import { AFFINITY_KINDS } from "../contracts/domain-constants.js";
import { UNUSED_CLOCK } from "../personas/_shared/require-clock.js";
import { calculateObjectCardUnitCost, createAllocatorPersona } from "../personas/allocator/persona.js";
import { createConfiguratorPersona, delverFit, describeEncounterRecipes, expandRecipeChoice, layerFitScore, parseRecipeId, profileDelver, recipeId } from "../personas/configurator/persona.js";
import { actorStrategyRecipe, actorStrategyRecipeNames, describeActorStrategyRecipes } from "../personas/actor/persona.js";

// The Actor's strategy recipes (#719): listed as they are, with no price of their own.
const ACTOR_STRATEGY_RECIPES = Object.freeze({
  describe: describeActorStrategyRecipes,
  show: actorStrategyRecipe,
  names: actorStrategyRecipeNames,
});

export const RECIPE_LISTING_KINDS = Object.freeze(["config", "strategy", "tactic", "encounter"]);
export const RECIPE_LISTING_ROLES = Object.freeze(["attack", "defence", "support"]);
const PRICED_ROLES = Object.freeze(["delver", "warden"]);
// What a recipe is quoted with: a playable delver (the character sheet's case) and a defending
// warden (the spec's default warden motivation). The quote is the Allocator's either way.
const QUOTE_MOTIVATIONS = Object.freeze({ delver: ["user_controlled"], warden: ["defending"] });

export function createRecipeCatalogue({ configurator, allocator, strategyRecipes = ACTOR_STRATEGY_RECIPES } = {}) {
  const config = configurator ?? createConfiguratorPersona({ clock: UNUSED_CLOCK });
  const pricing = allocator ?? createAllocatorPersona({ clock: UNUSED_CLOCK, normalizeMotivations: config.normalizeMotivations });

  function quote(name, role, kind) {
    const expanded = config.expandConfigurationRecipe({ name, role, kind });
    const result = pricing.pricing.quoteActor({ type: role, vitals: expanded.vitals, affinities: expanded.affinities,
      affinitySlots: expanded.affinities.length, motivations: QUOTE_MOTIVATIONS[role] });
    return { expanded, cost: result.cost, lineItems: result.detail?.lineItems ?? [], errors: result.errors ?? [] };
  }

  function configRows({ role } = {}) {
    return config.describeConfigurationRecipes()
      .filter((row) => !role || row.roles[role] > 0)
      .map((row) => ({
        kind: "config",
        id: recipeId("config", row.name),
        ...row,
        cost: Object.fromEntries(PRICED_ROLES.map((actor) => [actor, quote(row.name, actor).cost])),
      }));
  }

  function strategyRows() {
    return typeof strategyRecipes?.describe === "function" ? strategyRecipes.describe().map((row) => ({ kind: "strategy", id: recipeId("strategy", row.name), ...row })) : [];
  }

  // #956: what one tactic themed to `kind` adds, priced line by line by the Allocator.
  function quoteTactic({ type, entries }) {
    return entries.map((entry) => pricing.pricing.quoteActor({ type, vitals: entry.vitals, affinities: entry.affinityStacks ?? entry.affinities,
      affinitySlots: 1, motivations: entry.motivations ?? [] }));
  }

  // One row per placement tactic: its themed spec, and what it adds for each kind it can be of.
  function tacticRows() {
    const rows = new Map();
    for (const kind of AFFINITY_KINDS) {
      for (const addition of config.themedTacticAdditions(kind)) {
        const row = rows.get(addition.tactic) ?? { kind: "tactic", id: recipeId("tactic", addition.tactic), name: addition.tactic,
          spec: addition.spec.replace(`kind=${kind}`, "kind=<kind>"), adds: addition.adds, count: addition.count, ...(addition.note ? { note: addition.note } : {}), cost: {} };
        row.cost[kind] = quoteTactic(addition).reduce((sum, quoted) => sum + quoted.cost, 0);
        rows.set(addition.tactic, row);
      }
    }
    // A tactic with only a note to quote (a boss room, #983) comes last.
    return [...rows.values()].sort((left, right) => Number(Boolean(left.note)) - Number(Boolean(right.note)));
  }

  function showTactic(name, kind) {
    const row = tacticRows().find((entry) => entry.name === name);
    if (!row || kind === undefined) return row;
    if (!(kind in row.cost)) throw new Error(`tactic ${name} cannot be of kind ${JSON.stringify(kind)} (one of: ${Object.keys(row.cost).join(", ")}).`);
    const addition = config.themedTacticAdditions(kind).find((entry) => entry.tactic === name);
    const quotes = quoteTactic(addition);
    return { ...row, spec: addition.spec, cost: { [kind]: row.cost[kind] },
      additions: addition.entries.map((entry, index) => ({
        affinities: (entry.affinityStacks ?? entry.affinities).map(({ kind: of, expression, stacks, intensity }) => ({ kind: of, expression, stacks, intensity })),
        vitals: entry.vitals, cost: quotes[index].cost,
      })) };
  }

  /** Every recipe, optionally only one kind (config | strategy | tactic) or only config recipes with a slot of `role`. */
  function list({ kind, role } = {}) {
    if (kind !== undefined && !RECIPE_LISTING_KINDS.includes(kind)) {
      throw new Error(`recipes --kind must be one of ${RECIPE_LISTING_KINDS.join(", ")}, got ${JSON.stringify(kind)}.`);
    }
    if (role !== undefined && !RECIPE_LISTING_ROLES.includes(role)) {
      throw new Error(`recipes --role must be one of ${RECIPE_LISTING_ROLES.join(", ")}, got ${JSON.stringify(role)}.`);
    }
    return [
      ...(kind === undefined || kind === "config" ? configRows({ role }) : []),
      ...((kind === undefined || kind === "strategy") && role === undefined ? strategyRows() : []),
      ...((kind === undefined || kind === "tactic") && role === undefined ? tacticRows() : []),
      ...((kind === undefined || kind === "encounter") && role === undefined ? encounterRows() : []),
    ];
  }

  /** One recipe in full: its expansion for `role` and the Allocator's line items. */
  function show(nameOrId, { role = "delver", kind } = {}) {
    const byId = typeof nameOrId === "string" && nameOrId.includes(":") ? parseRecipeId(nameOrId, knownNames()) : null;
    const name = byId ? byId.name : nameOrId;
    if (byId?.kind === "encounter") return showEncounter(name);
    if (!PRICED_ROLES.includes(role)) throw new Error(`recipe --role must be one of ${PRICED_ROLES.join(", ")}, got ${JSON.stringify(role)}.`);
    if (byId && byId.kind !== "config" && byId.kind !== "strategy" && byId.kind !== "tactic") throw new Error(`unknown recipe ${JSON.stringify(nameOrId)}.`);
    if (config.configurationRecipe(name) && (!byId || byId.kind === "config")) {
      const row = config.describeConfigurationRecipes().find((entry) => entry.name === name);
      const { expanded, cost, lineItems, errors } = quote(name, role, kind);
      return { kind: "config", id: recipeId("config", name), ...row, role, expansion: expanded, cost, lineItems, ...(errors.length ? { errors } : {}) };
    }
    const strategy = !byId || byId.kind === "strategy" ? (typeof strategyRecipes?.show === "function" ? strategyRecipes.show(name) : undefined) : undefined;
    if (strategy) return { kind: "strategy", id: recipeId("strategy", name), ...strategy };
    const tactic = !byId || byId.kind === "tactic" ? showTactic(name, kind) : undefined;
    if (tactic) return tactic;
    if (!byId && encounterRows().some((row) => row.name === name)) return showEncounter(name);
    const known = [...config.configurationRecipeNames(), ...(typeof strategyRecipes?.names === "function" ? strategyRecipes.names() : []), ...tacticRows().map((row) => row.name), ...encounterRows().map((row) => row.name)];
    throw new Error(`unknown recipe ${JSON.stringify(name)} (known: ${known.join(", ")}).`);
  }

  // ── #1244: identity, fit and price of a level-building choice ────────────────────────────────

  function knownNames() {
    return {
      config: config.configurationRecipeNames(),
      strategy: typeof strategyRecipes?.names === "function" ? strategyRecipes.names() : [],
      tactic: tacticRows().map((row) => row.name),
      encounter: describeEncounterRecipes().map((row) => row.name),
    };
  }

  // What an encounter adds, priced by the Allocator where a quote exists, and the parts that have none
  // named (`unpriced`), so a listing never shows a part as free.
  function priceParts(parts) {
    const lineItems = [];
    const unpriced = [];
    let cost = 0;
    for (const warden of parts.wardens ?? []) {
      const quoted = quote(warden.recipe, "warden", warden.kind);
      if (quoted.errors.length > 0) { unpriced.push(`warden ${warden.recipe}`); continue; }
      cost += quoted.cost * warden.count;
      lineItems.push({ part: `warden ${warden.recipe}`, count: warden.count, cost: quoted.cost * warden.count });
    }
    for (const resource of parts.resources ?? []) {
      try {
        const priced = calculateObjectCardUnitCost({ card: { type: "resource", id: "quote", permanenceMode: resource.permanenceMode, vitals: [{ key: resource.vital, delta: resource.delta }] } });
        cost += priced.cost;
        lineItems.push({ part: `resource ${resource.vital}`, count: 1, cost: priced.cost });
      } catch { unpriced.push(`resource ${resource.vital}`); }
    }
    for (const entry of parts.tactics ?? []) {
      const row = tacticRows().find((candidate) => candidate.name === entry.tactic);
      const costs = row ? (entry.kind === undefined ? Object.values(row.cost) : [row.cost[entry.kind]]).filter(Number.isFinite) : [];
      if (costs.length === 0) { unpriced.push(`tactic ${entry.tactic}`); continue; }
      // Without a kind the build picks one: the dearest is the quote, so a reserve is never short.
      const worst = Math.max(...costs);
      cost += worst;
      lineItems.push({ part: `tactic ${entry.tactic}`, count: 1, cost: worst });
    }
    return { cost, lineItems, unpriced };
  }

  // An encounter with nothing it must be told is priced whole; one that needs a recipe is priced once chosen.
  function encounterRows() {
    return describeEncounterRecipes().map((row) => {
      const needs = Object.entries(row.params).filter(([, def]) => !def.optional && def.default === undefined).map(([name]) => name);
      const base = { kind: "encounter", id: recipeId("encounter", row.name), ...row, ...(needs.length > 0 ? { needs } : {}) };
      if (needs.length > 0) return base;
      const priced = priceParts(expandRecipeChoice({ id: base.id }, knownNamesForEncounters()).parts);
      return priced.unpriced.length === 0 ? { ...base, cost: priced.cost } : { ...base, unpriced: priced.unpriced };
    });
  }

  // Encounter rows are listed while `knownNames` reads them: a fixed list breaks the loop.
  function knownNamesForEncounters() {
    return { config: config.configurationRecipeNames(), strategy: [], tactic: tacticRows().map((row) => row.name), encounter: describeEncounterRecipes().map((row) => row.name) };
  }

  function showEncounter(name) {
    const row = encounterRows().find((entry) => entry.name === name);
    if (!row) throw new Error(`unknown encounter recipe ${JSON.stringify(name)} (known: ${encounterRows().map((entry) => entry.name).join(", ")}).`);
    return row;
  }

  /**
   * The expansion of one chosen recipe and its price: `{ choice, expansion, cost, lineItems, unpriced }`.
   * `choice` is `{ id, params?, count?, strategy?, layer?, index? }`. The specs are the Configurator's; the
   * cost is the Allocator's quote of them. A choice with a part the Allocator has no quote for says so in
   * `unpriced` and has no `cost`.
   */
  function price(choice) {
    const expansion = expandRecipeChoice(choice, knownNames());
    const priced = priceParts(expansion.parts);
    return { choice: { id: expansion.id, ...(choice.params ? { params: choice.params } : {}), ...(choice.count ? { count: choice.count } : {}),
      ...(choice.strategy ? { strategy: choice.strategy } : {}), ...(choice.layer ? { layer: choice.layer } : {}) },
      expansion, ...(priced.unpriced.length === 0 ? { cost: priced.cost } : {}), lineItems: priced.lineItems, unpriced: priced.unpriced };
  }

  /**
   * Recipes that suit a level layer for a delver, most fitting first (#1244). Every filter is optional:
   * `layer` (entry, threat, reward, final), `kind`, `role`, `delver` (a `--delver` spec or its fields, read
   * by the Configurator into a profile), `remainingTokens` (rows dearer than it are marked
   * `fitsBudget: false`, or left out with `onlyAffordable`), `limit`. Each row carries its `fit`.
   */
  function find({ layer, kind, role, delver, remainingTokens, onlyAffordable = false, limit } = {}) {
    const profile = delver === undefined ? null : profileDelver(delver);
    const rows = list({ kind, role }).filter((row) => layer === undefined || row.kind === "tactic" || row.kind === "strategy" ? true : row.kind === "encounter" ? row.layers.includes(layer) : true);
    const scored = rows.map((row, order) => {
      const fit = delverFit({ kind: row.kind, name: row.name }, profile);
      const cost = row.kind === "config" ? row.cost?.warden : row.kind === "encounter" ? row.cost : undefined;
      const fitsBudget = remainingTokens === undefined || !Number.isFinite(cost) ? null : cost <= remainingTokens;
      return { row: { ...row, fit, ...(fitsBudget === null ? {} : { fitsBudget }) }, score: layerFitScore(row, fit, layer), cost: cost ?? Infinity, order };
    }).filter(({ row }) => !onlyAffordable || row.fitsBudget !== false);
    scored.sort((left, right) => right.score - left.score || left.cost - right.cost || left.order - right.order);
    const ranked = scored.map(({ row }) => row);
    return Number.isInteger(limit) && limit > 0 ? ranked.slice(0, limit) : ranked;
  }

  return { list, show, find, price, knownNames };
}
