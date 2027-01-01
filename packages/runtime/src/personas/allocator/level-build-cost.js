/**
 * #1249 — what a model-assisted level build cost, as the Allocator states it (tracker #1242).
 *
 * Two costs sit side by side and are never mixed: TOKENS, the game's own currency (the build's receipt
 * against its grade envelope), and MONEY, what the model's use came to. Money has one source: a
 * `modelPricing` the caller gives for the model it used (per million input and output tokens, in a
 * currency it names). Without one, or with a usage the price cannot be applied to, the money is
 * `{ known: false, reason }`: unknown, never zero, and no rate is invented here. A local model the
 * caller prices at 0 is a known zero.
 *
 * The artifact copies the Orchestrator's usage; it does not measure anything. Pure: no IO, no clock.
 */
import { LEVEL_BUILD_COST_SCHEMA } from "../../contracts/artifacts.ts";
import { stampPersona, PERSONA_IDS } from "../_shared/persona-stamp.js";
import { reconcileLevelBuild } from "./level-build-budget.js";

const CURRENCY = /^[A-Z]{3}$/;

function readPricing(modelPricing) {
  if (modelPricing === undefined || modelPricing === null) return { error: "no price was given for this model" };
  const { currency, inputPerMTok, outputPerMTok, source } = modelPricing;
  if (typeof currency !== "string" || !CURRENCY.test(currency)) return { error: "the model price needs a currency code such as USD" };
  for (const [name, value] of [["inputPerMTok", inputPerMTok], ["outputPerMTok", outputPerMTok]]) {
    if (!Number.isFinite(value) || value < 0) return { error: `the model price needs ${name}, a number of ${currency} per million tokens` };
  }
  return { currency, inputPerMTok, outputPerMTok, source: typeof source === "string" && source !== "" ? source : "caller" };
}

/**
 * Money for a usage: `{ known: true, amount, currency, basis }` or `{ known: false, reason }`.
 * The amount is `(input × inputPerMTok + output × outputPerMTok) / 1e6`; a usage whose input/output
 * split is unknown cannot be priced by two rates, so it is unknown rather than guessed.
 */
export function priceModelUsage({ usage, modelPricing } = {}) {
  if (!usage || usage.rounds === 0) return { known: true, amount: 0, currency: readPricing(modelPricing).currency ?? "n/a", basis: "no model was called" };
  const pricing = readPricing(modelPricing);
  if (pricing.error) return { known: false, reason: pricing.error };
  const { input, output } = usage.tokens ?? {};
  if (!Number.isFinite(input) || !Number.isFinite(output)) {
    return { known: false, reason: "the provider reported only a total, so input and output tokens cannot be priced apart" };
  }
  const amount = (input * pricing.inputPerMTok + output * pricing.outputPerMTok) / 1e6;
  return { known: true, amount, currency: pricing.currency, basis: `${input} input and ${output} output tokens at ${pricing.inputPerMTok} and ${pricing.outputPerMTok} ${pricing.currency} per million (${pricing.source})` };
}

/** The LevelBuildCost artifact for one build: the grade envelope and its receipt, the usage, the money. */
export function buildLevelBuildCost({ planId, envelope, receipt, usage, modelPricing, meta } = {}) {
  if (typeof planId !== "string" || planId === "") throw new Error("A level-build cost needs the plan it is for.");
  const spend = reconcileLevelBuild({ envelope, receipt });
  return {
    schema: LEVEL_BUILD_COST_SCHEMA,
    schemaVersion: 1,
    meta: stampPersona({ ...meta }, PERSONA_IDS.allocator),
    planId,
    envelope: { ...envelope },
    spend,
    usage: { provider: usage?.provider ?? null, model: usage?.model ?? null, rounds: usage?.rounds ?? 0,
      tokens: { total: usage?.tokens?.total ?? 0, input: usage?.tokens?.input ?? null, output: usage?.tokens?.output ?? null } },
    money: priceModelUsage({ usage, modelPricing }),
  };
}
