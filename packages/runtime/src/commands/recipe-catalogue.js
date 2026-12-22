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
import { createAllocatorPersona } from "../personas/allocator/persona.js";
import { createConfiguratorPersona } from "../personas/configurator/persona.js";
import { actorStrategyRecipe, actorStrategyRecipeNames, describeActorStrategyRecipes } from "../personas/actor/persona.js";

// The Actor's strategy recipes (#719): listed as they are, with no price of their own.
const ACTOR_STRATEGY_RECIPES = Object.freeze({
  describe: describeActorStrategyRecipes,
  show: actorStrategyRecipe,
  names: actorStrategyRecipeNames,
});

export const RECIPE_LISTING_KINDS = Object.freeze(["config", "strategy", "tactic"]);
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
        ...row,
        cost: Object.fromEntries(PRICED_ROLES.map((actor) => [actor, quote(row.name, actor).cost])),
      }));
  }

  function strategyRows() {
    return typeof strategyRecipes?.describe === "function" ? strategyRecipes.describe().map((row) => ({ kind: "strategy", ...row })) : [];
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
        const row = rows.get(addition.tactic) ?? { kind: "tactic", name: addition.tactic,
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
    ];
  }

  /** One recipe in full: its expansion for `role` and the Allocator's line items. */
  function show(name, { role = "delver", kind } = {}) {
    if (!PRICED_ROLES.includes(role)) throw new Error(`recipe --role must be one of ${PRICED_ROLES.join(", ")}, got ${JSON.stringify(role)}.`);
    if (config.configurationRecipe(name)) {
      const row = config.describeConfigurationRecipes().find((entry) => entry.name === name);
      const { expanded, cost, lineItems, errors } = quote(name, role, kind);
      return { kind: "config", ...row, role, expansion: expanded, cost, lineItems, ...(errors.length ? { errors } : {}) };
    }
    const strategy = typeof strategyRecipes?.show === "function" ? strategyRecipes.show(name) : undefined;
    if (strategy) return { kind: "strategy", ...strategy };
    const tactic = showTactic(name, kind);
    if (tactic) return tactic;
    const known = [...config.configurationRecipeNames(), ...(typeof strategyRecipes?.names === "function" ? strategyRecipes.names() : []), ...tacticRows().map((row) => row.name)];
    throw new Error(`unknown recipe ${JSON.stringify(name)} (known: ${known.join(", ")}).`);
  }

  return { list, show };
}
