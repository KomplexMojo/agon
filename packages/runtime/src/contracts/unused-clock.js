/**
 * A clock for constructions that exist ONLY to reach a pure function — mostly
 * `createAllocatorPersona().pricing.priceMap()` and friends, where the persona is
 * being used as a namespace and no round is ever run.
 *
 * **This is a marker, not a convenience.** It exists so those sites are greppable
 * rather than hidden behind an inline literal, because they are a smell in their own
 * right: a persona constructed to call a pure function is not a persona, and
 * `budget-fulfillment.js` already says as much in a comment ("only the items matter
 * for the map, so the default's meta/clock is irrelevant"). The proper fix is to
 * expose that pricing surface without constructing a persona; until then this makes
 * the count visible — `rg UNUSED_CLOCK` is the census.
 *
 * Safe by construction: goldens are byte-identical run-to-run *while* personas
 * defaulted to a real wall clock, which proves the persona clock never reaches a
 * persisted artifact. If that ever stops being true, these sites surface as a golden
 * diff rather than drifting silently.
 */
export const UNUSED_CLOCK = () => "1970-01-01T00:00:00.000Z";
