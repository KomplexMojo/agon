/**
 * #933 (H3) — when and in what order a harness's injections reach the level. Decided (Darren,
 * 2026-12-20): the Moderator applies queued injections at the next tick boundary, before turn order
 * is computed, so core sees ordinary actors and every persona the tick runs sees them too.
 *
 * Policy, in one place:
 * - everything queued since the last tick is due at the next one: nothing waits longer, nothing
 *   lands mid-tick;
 * - withdrawals first, then arrivals, each in the order they were committed: a withdrawal frees its
 *   cell for an arrival committed after it, and an earlier commit never loses its cell to a later one.
 *
 * Core admits or refuses each one (`addActor`, `withdrawActor`); the runner applies the plan and
 * reports the outcome. Pure: no IO, no clock.
 */
export const INJECTION_OPS = Object.freeze(["add", "remove"]);

/** The queued injections due at `tick`, in the order they are applied, each stamped with that tick. */
export function planInjectionArrivals({ queued = [], tick } = {}) {
  if (!Number.isInteger(tick) || tick < 0) throw new Error("planInjectionArrivals needs the tick they arrive at.");
  const items = (Array.isArray(queued) ? queued : []).map((entry, order) => ({ entry, order }));
  const rank = (op) => (op === "remove" ? 0 : 1);
  return items
    .filter(({ entry }) => INJECTION_OPS.includes(entry?.op))
    .sort((left, right) => rank(left.entry.op) - rank(right.entry.op) || left.order - right.order)
    .map(({ entry }) => ({ ...structuredClone(entry), appliedAtTick: tick }));
}
