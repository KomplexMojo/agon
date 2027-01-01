/**
 * #1247 — assembling a level from recipe choices, deterministically (tracker #1242): the Configurator's
 * half of the build that follows the model's choosing.
 *
 * Given the Director's plan and the catalogue's expansions, it writes the ONE authoring request the
 * existing path builds (`agon create`'s arguments): the player's delver verbatim, the wardens, resources
 * and tactics the choices expand to, the grade, the seed, and the goal of spending the budget (so the
 * Configurator's maximizer, against prices the Allocator published, fills what the design left). It builds
 * nothing itself: the host runs the request through `authorLevel`, and the Allocator's receipt is the
 * approval.
 *
 * When a build is refused (placement, or the receipt), the model is not asked again. `nextBackoff` gives the
 * next smaller request in a fixed order, the same every time, so the same grade, delver, seed and choices
 * always end at the same level or the same refusal. The order keeps the design's spine: extras go first,
 * then counts, then whole layers from the reward up; the final challenge goes last and the delver never.
 *
 * Pure: no IO, no clock.
 */
import { RECIPE_LAYERS } from "./recipe-lookup.js";
import { checkTacticParams } from "./tactic-report.js";

/** The goal text that turns the maximizer on (authoring-specs reads it as `maximize_budget_spend`). */
export const LEVEL_BUILD_GOAL_TEXT = "maximize spend";
/** A build is retried this many times at most, each smaller than the last. */
export const MAX_LEVEL_BUILD_BACKOFFS = 8;

/** Drop order of whole layers once nothing extra is left: the reward first, the final challenge never. */
const LAYER_DROP_ORDER = Object.freeze(["reward", "threat", "entry"]);

/** `"name;key=value;..."` → `{ tactic, params? }`: specs the Configurator wrote itself (recipe expansions). */
function readTacticSpec(text) {
  const [tactic, ...rest] = String(text).split(";");
  const params = {};
  for (const part of rest) {
    const at = part.indexOf("=");
    const value = part.slice(at + 1);
    params[part.slice(0, at)] = value.trim() !== "" && Number.isFinite(Number(value)) ? Number(value) : value;
  }
  return Object.keys(params).length > 0 ? { tactic, params } : { tactic };
}

/**
 * The delver spec the build takes: the player's own, verbatim, playable. A spec that does not say how
 * it is controlled is given `motivation=user_controlled`; one that does is left as typed.
 */
export function playerDelverSpec(spec) {
  const text = String(spec ?? "").trim();
  if (text === "") throw new Error("a level needs the player's delver spec.");
  return /(^|;)\s*motivation\s*=/.test(text) ? text : `${text};motivation=user_controlled`;
}

/**
 * `expansions` is `[{ choice, expansion }]` in plan order (each `expansion` from `expandRecipeChoice`).
 * `maximize: false` leaves the goal text out: the same design, built without the maximizer (the host's step before it gives a choice up).
 * Returns `{ args, argv, counts, maximize, errors }`: `args` the request in the `agon_create` tool's shape, `argv` the
 * same as command-line arguments, `counts` what it holds, `errors` the reasons it cannot be built ([] when
 * it can). Identical tactic specs are named once.
 */
export function assembleLevelBuildRequest({ plan, expansions, maximize = true } = {}) {
  if (!plan?.grade || !plan?.delver?.spec) throw new Error("assembling a level needs the Director's plan.");
  const wardens = expansions.flatMap(({ expansion }) => expansion.wardens);
  const resources = expansions.flatMap(({ expansion }) => expansion.resources);
  const hazards = expansions.flatMap(({ expansion }) => expansion.hazards);
  const tactics = [...new Set(expansions.flatMap(({ expansion }) => expansion.tactics))];
  // What the tactics claim (a leader, guards, loot) is judged where the level is built: two tactics may share
  // one explicit leader, which a plan-level count would refuse. The build's own refusal is what backoff acts on.
  const errors = [];
  for (const spec of tactics) {
    try { checkTacticParams(readTacticSpec(spec)); } catch (error) { errors.push(error.message); }
  }
  const args = {
    grade: plan.grade,
    ...(plan.budgetOverride === undefined ? {} : { budgetTokens: plan.budgetOverride }),
    seed: plan.seed,
    ...(maximize ? { text: LEVEL_BUILD_GOAL_TEXT } : {}),
    delver: playerDelverSpec(plan.delver.spec),
    ...(wardens.length > 0 ? { warden: wardens } : {}),
    ...(resources.length > 0 ? { resource: resources } : {}),
    ...(hazards.length > 0 ? { hazard: hazards } : {}),
    ...(tactics.length > 0 ? { tactics } : {}),
  };
  const argv = ["--grade", args.grade, ...(args.budgetTokens === undefined ? [] : ["--budget-tokens", String(args.budgetTokens)]),
    "--seed", String(args.seed), ...(maximize ? ["--text", args.text] : []), "--delver", args.delver,
    ...wardens.flatMap((spec) => ["--warden", spec]), ...resources.flatMap((spec) => ["--resource", spec]),
    ...hazards.flatMap((spec) => ["--hazard", spec]), ...tactics.flatMap((spec) => ["--tactic", spec])];
  return { args, argv, maximize, counts: { wardens: wardens.length, resources: resources.length, hazards: hazards.length, tactics: tactics.length }, errors };
}

// How soon a layer is given up: the reward first, the final challenge last.
const dropRank = (layer) => ({ reward: 0, threat: 1, entry: 2, final: 3 })[layer] ?? RECIPE_LAYERS.length;

/** What the Allocator is asked to fit: one entry per choice, the first of each layer required. */
export function levelBuildQuoteKeys(choices) {
  const seen = new Set();
  return choices.map((choice, index) => {
    const first = !seen.has(choice.layer);
    seen.add(choice.layer);
    // Later layers of the design keep longer: final, then threat, entry, reward; later choices go first.
    const priority = { final: 4, threat: 3, entry: 2, reward: 1 }[choice.layer] * 100 - index;
    return { key: index, required: first, priority, layer: choice.layer, id: choice.id };
  });
}

/**
 * The next smaller set of choices after a refusal, and what was given up, or null when nothing more can be:
 * `{ choices, step: { action, id, layer, count? } }`. Fixed order: (1) a choice that is not the first of its
 * layer, the reward layer's first and the latest in the list; (2) the largest `count` above one, one fewer;
 * (3) a whole layer's only choice, reward then threat then entry. The final challenge and the last choice
 * are never dropped.
 */
export function nextBackoff(choices) {
  const list = choices.map((choice) => ({ ...choice }));
  const firsts = new Set();
  const extras = [];
  list.forEach((choice, index) => {
    if (firsts.has(choice.layer)) extras.push(index);
    else firsts.add(choice.layer);
  });
  if (extras.length > 0) {
    const pick = extras.reduce((worst, index) => {
      if (dropRank(list[worst].layer) !== dropRank(list[index].layer)) return dropRank(list[index].layer) < dropRank(list[worst].layer) ? index : worst;
      return Math.max(worst, index);
    });
    const [gone] = list.splice(pick, 1);
    return { choices: list, step: { action: "drop", id: gone.id, layer: gone.layer } };
  }
  const counted = list.map((choice, index) => ({ index, count: choice.count ?? 1 })).filter((entry) => entry.count > 1);
  if (counted.length > 0) {
    const pick = counted.reduce((best, entry) => (entry.count > best.count || (entry.count === best.count && dropRank(list[entry.index].layer) < dropRank(list[best.index].layer)) ? entry : best));
    list[pick.index].count = pick.count - 1;
    return { choices: list, step: { action: "reduce_count", id: list[pick.index].id, layer: list[pick.index].layer, count: pick.count - 1 } };
  }
  for (const layer of LAYER_DROP_ORDER) {
    const index = list.findIndex((choice) => choice.layer === layer);
    if (index >= 0 && list.length > 1) {
      const [gone] = list.splice(index, 1);
      return { choices: list, step: { action: "drop", id: gone.id, layer: gone.layer } };
    }
  }
  return null;
}
