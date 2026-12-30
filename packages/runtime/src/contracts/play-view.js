/**
 * #822: the play view contract. `session.view()` is what every client draws from; this says which
 * of its fields are public, which are always there, and which come and go. Pinned against a live
 * view by `tests/contracts/play-view-contract.test.js`, so a field cannot be added, removed or made
 * optional without this file (and the changelog) changing with it.
 *
 * Additive changes (a new field) are a minor engine version; a removed or renamed field is a
 * breaking change named in `CHANGELOG.md`. `PLAY_VIEW_VERSION` bumps only on a breaking change.
 * Values inside these fields (an actor's `vitals`, a `field` cell) keep their own shape; this lists
 * names, not nested value types.
 */
export const PLAY_VIEW_VERSION = 1;

/**
 * Top level of `view()`: `required` fields are always present (possibly empty), the rest only when
 * the thing they describe exists.
 */
export const PLAY_VIEW_FIELDS = Object.freeze({
  required: Object.freeze([
    "tick", "rows", "sight", "wallMasks", "wallBlobMasks", "floorVariants", "floorDecor", "field", "drawField",
    "legend", "status", "hazards", "player", "loot", "actors", "lootBodies", "party", "rooms", "inspections",
    "lastSeen", "ownBarriers", "spentBlockers", "casts", "vitalChanges", "departures", "defeatMarks", "orders", "orderable", "battleLog",
  ]),
  optional: Object.freeze(["aiControlled"]),
});

/** `view().player` when a player is on the board (null once they have left). */
export const PLAY_VIEW_PLAYER_FIELDS = Object.freeze({
  required: Object.freeze([
    "id", "role", "position", "vitals", "affinities", "activeAffinityKey", "affinitySlots", "equippedAffinityKeys",
    "exhaustedAffinityKeys", "unpayableAffinities", "equippedAffinityStacks", "equippedAffinityIntensity",
    "castableAffinities", "canMove", "moveStamina", "maxAffinitySlots", "minions", "minionUpkeep",
  ]),
  optional: Object.freeze([
    "label", "facing", "moved", "motivation", "affinity", "expression", "affinityExhausted", "soaked", "leader", "bondLapsed",
    "tokenCost", "minionRole",
  ]),
});

/**
 * Each entry of `view().actors` and `view().hazards`. With fog, `revealed` is how much of it the light
 * shows: at 0 its `vitals`, `affinities` and `motivations` are absent (#416), so read them only when present.
 * `restores` (#989) is on every hazard and on nothing else. `holdsBack` (#1180) is on a fighter that
 * does not cast because its casts do nothing: `{ reason: "casts_take_nothing", targetId, targetLabel }`.
 */
export const PLAY_VIEW_ACTOR_FIELDS = Object.freeze({
  required: Object.freeze(["id", "role", "position", "blocksMovement", "activeAffinityKey"]),
  optional: Object.freeze([
    "vitals", "affinities", "motivations", "revealed", "label", "facing", "moved", "condition", "fixture", "soaked",
    "affinityExhausted", "affinityOff", "affinityUnpayable", "tokenCost", "pickup", "minionRole", "restores", "holdsBack",
  ]),
});

/** `view().status`: the level's state, from the Moderator's verdict. */
export const PLAY_VIEW_STATUS_FIELDS = Object.freeze({
  required: Object.freeze(["tick", "atExit", "exited", "defeated", "outcome", "objectives", "endedBy"]),
  optional: Object.freeze([]),
});
