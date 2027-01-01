/**
 * #1248 — the Allocator's side of building a level from recipes (tracker #1242): the grade budget as
 * a versioned envelope, what a set of recipe choices may spend inside it, and what a finished build
 * spent against it.
 *
 * Three decisions, all pricing policy and so the Allocator's alone:
 *   `resolveBuildEnvelope` — a grade (H to S) and an optional override → the budget the build has. The
 *     override is reported as one (`budgetOverride`), never folded into the grade.
 *   `planBuildSpend`       — quotes of the chosen recipes (each the Allocator's own, from the price
 *     list) → which fit the dungeon share and which are backed off, in a fixed order, each by a named
 *     reason. An unpriced choice is refused by name, never priced at a fallback.
 *   `reconcileLevelBuild`  — the receipt the build was issued → spent against the envelope.
 * The Configurator assembles the level and runs the maximizer against prices this persona publishes;
 * it keeps no price list of its own. Pure: no clock, no IO.
 */
import { resolveLevelGrade } from "./level-grades.js";

export const LEVEL_BUILD_ENVELOPE_SCHEMA_VERSION = 1;

export const BUILD_SPEND_REFUSALS = Object.freeze({
  UNPRICED: "unpriced",
  OVER_BUDGET: "over_budget",
  BACKED_OFF: "backed_off",
});

/**
 * `{ schemaVersion, grade, gradeBudgetTokens, budgetTokens, budgetOverride?, dungeonPercent, delverPercent, dungeonTokens }`.
 * An override must be a positive whole number of tokens; a build with one says so in the result.
 */
export function resolveBuildEnvelope({ grade, budgetOverride } = {}) {
  const resolved = resolveLevelGrade(grade);
  if (budgetOverride !== undefined && budgetOverride !== null && (!Number.isSafeInteger(budgetOverride) || budgetOverride < 1)) {
    throw new Error(`build budget override must be a positive whole number of tokens, got ${JSON.stringify(budgetOverride)}.`);
  }
  const overridden = Number.isSafeInteger(budgetOverride) && budgetOverride !== resolved.budgetTokens;
  const budgetTokens = overridden ? budgetOverride : resolved.budgetTokens;
  return Object.freeze({
    schemaVersion: LEVEL_BUILD_ENVELOPE_SCHEMA_VERSION,
    grade: resolved.grade,
    gradeBudgetTokens: resolved.budgetTokens,
    budgetTokens,
    ...(overridden ? { budgetOverride } : {}),
    dungeonPercent: resolved.dungeonPercent,
    delverPercent: resolved.delverPercent,
    dungeonTokens: Math.floor((budgetTokens * resolved.dungeonPercent) / 100),
  });
}

/**
 * Which quoted choices the dungeon share can hold. `quotes` is `[{ key, cost, priority, required? }]`:
 * `cost` the Allocator's quote in tokens (absent or not a number = unpriced), `priority` the
 * caller's design preference (higher stays longer). When the total is over the share, choices are
 * backed off one at a time: lowest priority first, then the dearest, then the latest in the list;
 * a `required` choice is never backed off. Returns
 * `{ ok, approved: [key], committedTokens, remainingTokens, refused: [{ key, code, message }] }`.
 * `ok` is false when something is unpriced, or a required choice alone is over the share.
 */
export function planBuildSpend({ envelope, quotes = [] } = {}) {
  if (!envelope || !Number.isSafeInteger(envelope.dungeonTokens)) throw new Error("planBuildSpend needs the build envelope (resolveBuildEnvelope).");
  const refused = [];
  const priced = [];
  quotes.forEach((quote, index) => {
    if (!Number.isFinite(quote?.cost) || quote.cost < 0) {
      refused.push({ key: quote?.key ?? `#${index + 1}`, code: BUILD_SPEND_REFUSALS.UNPRICED,
        message: `${quote?.key ?? `choice ${index + 1}`} has no Allocator price; it is refused, not priced at a guess.` });
      return;
    }
    priced.push({ key: quote.key, cost: quote.cost, priority: Number.isFinite(quote.priority) ? quote.priority : 0, required: quote.required === true, index });
  });
  let kept = [...priced];
  const total = () => kept.reduce((sum, entry) => sum + entry.cost, 0);
  while (total() > envelope.dungeonTokens) {
    const droppable = kept.filter((entry) => !entry.required);
    if (droppable.length === 0) {
      refused.push({ key: kept.map((entry) => entry.key).join(", "), code: BUILD_SPEND_REFUSALS.OVER_BUDGET,
        message: `the required choices cost ${total()} tokens, over the ${envelope.dungeonTokens} the dungeon share of grade ${envelope.grade} holds.` });
      break;
    }
    const drop = droppable.reduce((worst, entry) => {
      if (entry.priority !== worst.priority) return entry.priority < worst.priority ? entry : worst;
      if (entry.cost !== worst.cost) return entry.cost > worst.cost ? entry : worst;
      return entry.index > worst.index ? entry : worst;
    });
    kept = kept.filter((entry) => entry !== drop);
    refused.push({ key: drop.key, code: BUILD_SPEND_REFUSALS.BACKED_OFF,
      message: `${drop.key} (${drop.cost} tokens) was backed off to fit the ${envelope.dungeonTokens} tokens of the dungeon share.` });
  }
  const committed = total();
  const blocking = refused.some((entry) => entry.code !== BUILD_SPEND_REFUSALS.BACKED_OFF);
  return { ok: !blocking, approved: kept.map((entry) => entry.key), committedTokens: committed, remainingTokens: envelope.dungeonTokens - committed, refused };
}

/**
 * A finished build against its envelope: `{ status, budgetTokens, spentTokens, remainingTokens, withinBudget, budgetOverride? }`.
 * The receipt's own numbers are read as they are; a receipt with no total is `unreconciled`, not clean.
 */
export function reconcileLevelBuild({ envelope, receipt } = {}) {
  if (!envelope || !Number.isSafeInteger(envelope.budgetTokens)) throw new Error("reconcileLevelBuild needs the build envelope (resolveBuildEnvelope).");
  const spent = receipt?.totalCost;
  if (!Number.isFinite(spent)) {
    return { status: "unreconciled", budgetTokens: envelope.budgetTokens, spentTokens: null, remainingTokens: null, withinBudget: false,
      ...(envelope.budgetOverride === undefined ? {} : { budgetOverride: envelope.budgetOverride }) };
  }
  return {
    status: receipt.status ?? "unknown",
    budgetTokens: envelope.budgetTokens,
    spentTokens: spent,
    remainingTokens: envelope.budgetTokens - spent,
    withinBudget: spent <= envelope.budgetTokens,
    ...(envelope.budgetOverride === undefined ? {} : { budgetOverride: envelope.budgetOverride }),
  };
}
