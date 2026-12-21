/**
 * #934 (H4) — the Configurator's judgement of the two live harness changes that build nothing:
 *
 *   order  a seat gives its OWN actor a standing order (the `agon_play_order` strategy). The seat is
 *          the one the session opened at (`seat:<actor>`); the director and the designer have none.
 *   lore   a beat of the story, drawn from a passage the session holds, told to the player only once
 *          they have seen what it is about. The harness never writes the words: it picks a passage,
 *          so a model cannot invent lore or leak what the player has not found.
 *
 * Both are free (the Allocator prices them at 0, no budget is drawn), so the fairness is all here:
 *   order: the actor is the seat's own, alive and in the level, and its strategy is one the Actor knows;
 *   lore:  the director's level, a passage the session holds, told once, about something the player's
 *          own view shows now (or showed: last-seen), at most `maxBeats` beats and `minTicksBetween`
 *          ticks apart so the story never crowds the game.
 *
 * Pure: no IO, no clock.
 */

/** Defaults a session may override when it opens (`lore: { maxBeats, minTicksBetween }`). */
export const DEFAULT_LORE_FAIRNESS = Object.freeze({ maxBeats: 5, minTicksBetween: 10 });

/** What a passage may be about: a role the player has met, or an affinity their view shows. */
export const LORE_SUBJECT_KINDS = Object.freeze(["role", "affinity"]);

const affinityOf = (key) => (typeof key === "string" && key ? key.split(":")[0] : null);

/**
 * What the player has seen, from the director's own view (never from raw state): the roles of every
 * actor, hazard and resource in sight or remembered, and the affinities the view shows (the party's
 * own, and a seen actor's once it is revealed).
 */
export function seenSubjects(view) {
  const roles = new Set();
  const affinities = new Set();
  const note = (entry) => {
    if (typeof entry?.role === "string") roles.add(entry.role);
    const active = affinityOf(entry?.activeAffinityKey);
    if (active) affinities.add(active);
    for (const pair of Array.isArray(entry?.affinities) ? entry.affinities : []) {
      if (typeof pair?.kind === "string") affinities.add(pair.kind);
    }
  };
  for (const entry of [...(view?.actors ?? []), ...(view?.hazards ?? []), ...(view?.loot ?? []), ...(view?.lastSeen ?? [])]) note(entry);
  for (const member of view?.party ?? []) note(member);
  if (view?.player) {
    note(view.player);
    roles.add("delver");
  }
  return { roles, affinities };
}

/** The verdict pieces for an `order`: `{ errors, fairness }`. `strategyError` is the Actor's own refusal, or null. */
export function judgeOrder({ args, seat, strategyError = null } = {}) {
  const errors = [];
  const fairness = [];
  if (!seat) {
    return { errors: ["an order needs a seat: open the session at seat:<actor>; the director and the designer give none"], fairness };
  }
  if (args?.actor !== seat.id && args?.actor !== seat.label) {
    errors.push(`a seat orders only its own actor (${seat.id}); ${args?.actor} is not it`);
  } else {
    fairness.push(`the order is for the seat's own actor, ${seat.id}`);
  }
  if (seat.lifecycle !== "alive" || seat.exited) errors.push(`${seat.id} is no longer in the game to take an order`);
  if (strategyError) errors.push(String(strategyError));
  else if (errors.length === 0) fairness.push("the Actor accepts this strategy");
  return { errors, fairness };
}

/**
 * The verdict pieces for a `lore` beat: `{ errors, fairness, passage }`. `passages` are the session's
 * (`{ id, about: { kind, ref }, text }`), `told` what it has already told (`{ passageId, tick }`).
 */
export function judgeLoreBeat({ args, level, passages = [], told = [], seen, tick, limits = DEFAULT_LORE_FAIRNESS } = {}) {
  const errors = [];
  const fairness = [];
  if (level !== "director") {
    return { errors: ["lore is told from the director's view of what the player has seen: open the session at the director level"], fairness, passage: null };
  }
  const passage = passages.find((candidate) => candidate.id === args?.passage) ?? null;
  if (!passage) return { errors: [`the session holds no passage ${JSON.stringify(args?.passage)}`], fairness, passage: null };
  if (told.some((beat) => beat.passageId === passage.id)) errors.push(`${passage.id} was already told`);
  const { kind, ref } = passage.about ?? {};
  const known = kind === "role" ? seen?.roles?.has(ref) : kind === "affinity" ? seen?.affinities?.has(ref) : false;
  if (!known) errors.push(`the player has not seen the ${ref} (${kind}) this passage is about`);
  else fairness.push(`the player has seen the ${ref} (${kind}) it is about`);
  if (told.length >= limits.maxBeats) errors.push(`the story has told its ${limits.maxBeats} beats for this game`);
  const last = told.reduce((latest, beat) => Math.max(latest, beat.tick), -Infinity);
  if (Number.isFinite(last) && tick - last < limits.minTicksBetween) {
    errors.push(`a beat was told ${tick - last} ticks ago; wait ${limits.minTicksBetween - (tick - last)} more`);
  }
  if (errors.length === 0) fairness.push(`beat ${told.length + 1} of at most ${limits.maxBeats}`);
  return { errors, fairness, passage };
}
