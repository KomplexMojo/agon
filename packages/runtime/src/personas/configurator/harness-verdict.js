/**
 * #931 — the Configurator's judgement of a harness change: would the engine accept it, at what
 * price, and is there a question to put to the person first (`ask`).
 *
 * The judgement is read from the authoring outcome, the same build `agon create --dry-run` runs
 * (Director, Configurator, Allocator), never re-derived: valid is "the build was accepted", the
 * errors are the engine's own words, and every number is the Allocator's (its receipt, or the
 * host's estimate of one). Nothing is priced here.
 *
 * Pure: no IO, no clock.
 */
import { HARNESS_VERDICT_SCHEMA } from "../../contracts/harness.js";
import { stampPersona, PERSONA_IDS } from "../_shared/persona-stamp.js";

/** The arguments that author something; `text` alone authors nothing (agon_create's own rule). */
const AUTHORED_KEYS = Object.freeze(["room", "floorTile", "hazard", "resource", "delver", "warden", "tactics", "actors"]);

// Budget refusals name their reason in brackets, e.g. "create infeasible (insufficient_budget): ...".
const BUDGET_REFUSAL = /\(([a-z_]*budget[a-z_]*)\)|over budget|exceeds the budget/i;

const finite = (value) => (Number.isFinite(value) ? value : null);

function numbersFrom({ budgetReceipt, estimate } = {}) {
  if (budgetReceipt && Number.isFinite(budgetReceipt.totalCost)) {
    const remaining = finite(budgetReceipt.remaining);
    return {
      price: budgetReceipt.totalCost,
      granted: remaining === null ? null : budgetReceipt.totalCost + remaining,
      remainingAfter: remaining,
    };
  }
  if (estimate) {
    return { price: finite(estimate.price), granted: finite(estimate.granted), remainingAfter: finite(estimate.remaining) };
  }
  return { price: null, granted: null, remainingAfter: null };
}

function asks(args, outcome, errors) {
  const authorsSomething = AUTHORED_KEYS.some((key) => {
    const value = args[key];
    return Array.isArray(value) ? value.length > 0 : value !== undefined && value !== null && value !== "";
  });
  if (!authorsSomething) {
    return ["What should the level contain? Name at least one room, hazard, resource, delver or warden."];
  }
  if (!outcome.ok) {
    const budgetError = errors.find((line) => BUDGET_REFUSAL.test(line));
    if (budgetError) {
      const budget = Number.isFinite(args.budgetTokens) ? `${args.budgetTokens} tokens` : "the budget";
      return [`This costs more than ${budget} allows (${budgetError.slice(0, 200)}). Raise the budget, or remove or shrink something?`];
    }
  }
  return [];
}

/** `request` is the whole request the change makes of the level (#953: with what it is added to). */
export function buildHarnessVerdict({ change, request = change?.args, stateId, outcome = {}, meta } = {}) {
  const errors = outcome.ok
    ? []
    : (Array.isArray(outcome.errors) && outcome.errors.length > 0
      ? outcome.errors.map(String)
      : ["the engine refused the change without a reason"]);
  const { price, granted, remainingAfter } = outcome.ok ? numbersFrom(outcome) : { price: null, granted: null, remainingAfter: null };
  return {
    schema: HARNESS_VERDICT_SCHEMA,
    schemaVersion: 1,
    meta: stampPersona({ ...meta }, PERSONA_IDS.configurator),
    changeId: change?.changeId,
    stateId,
    valid: Boolean(outcome.ok),
    errors,
    warnings: Array.isArray(outcome.warnings) ? outcome.warnings.map(String) : [],
    ask: asks(request || {}, outcome, errors),
    price,
    budget: { granted, remainingAfter },
    fairness: [],
  };
}
