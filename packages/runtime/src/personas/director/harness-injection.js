/**
 * #933 (H3) — the Director drafts one injected element: the authoring request that builds that
 * element alone, so the whole authoring path (Director, Configurator, Allocator) drafts, judges and
 * prices it exactly as it would in a level, with no second path for live changes.
 *
 * The element stands in the smallest room the vocabulary has; the room is scaffolding and is never
 * charged (the Allocator prices the element's own lines). The request's budget is the Allocator's
 * draft budget, not the injection pool (checked separately): it is never what refuses an element,
 * so a refusal from this build is always about the element itself.
 *
 * Pure: no IO, no clock.
 */
export const INJECTION_DRAFT_ROOM = "size=small;count=1";

/** The `agon create` request that builds the element alone; `seed` keeps the draft reproducible. */
export function draftInjectionRequest({ element, spec, budgetTokens, seed = 0 } = {}) {
  if (typeof element !== "string" || !element) throw new Error("draftInjectionRequest needs the element's role.");
  if (!Number.isInteger(budgetTokens) || budgetTokens < 1) throw new Error("draftInjectionRequest needs the Allocator's draft budget.");
  return { room: [INJECTION_DRAFT_ROOM], [element]: [structuredClone(spec)], budgetTokens, seed };
}
