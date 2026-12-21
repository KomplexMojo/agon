/**
 * #934 (H4) — the tools a live harness is offered, one set per prototype. Each names the kind of
 * change it proposes (`changeKind`), so the loop's propose step builds the right HarnessChange:
 *
 *   director     inject_element / check_injection   a warden, hazard or resource into the live game
 *   narrative    tell_lore / check_lore             a lore beat drawn from the session's passages
 *   strategist   give_order / check_order           a standing order for the seat's own actor
 *
 * Every set also has `look` (observe): what the harness may see at its knowledge level, and nothing
 * more. A tool never holds a rule or a price: the engine judges, and its refusal names what to fix.
 */
export const LIVE_HARNESS_MODES = Object.freeze(["director", "narrative", "strategist"]);

const WHY = { type: "string", description: "One short reason, for the record." };

const INJECT_PARAMETERS = {
  type: "object",
  properties: {
    op: { type: "string", enum: ["add", "remove"], description: "add one element, or remove one you added earlier." },
    element: { type: "string", enum: ["warden", "hazard", "resource"], description: "What to add (op add)." },
    spec: { type: "string", description: "The element in the authoring spec vocabulary, e.g. count=1;id=imp;affinity=decay;motivation=stationary;affinities=decay:push:2:1 (op add)." },
    at: { type: "object", properties: { x: { type: "integer" }, y: { type: "integer" } }, required: ["x", "y"], description: "The cell it arrives on (op add)." },
    revealOk: { type: "boolean", description: "True to allow it to arrive in the player's sight." },
    actorId: { type: "string", description: "The injected actor to take off (op remove)." },
    why: WHY,
  },
  required: ["op"],
};

const LORE_PARAMETERS = {
  type: "object",
  properties: {
    passage: { type: "string", description: "The id of one passage from the lore list. You choose it; you never write the words." },
    why: WHY,
  },
  required: ["passage"],
};

const ORDER_PARAMETERS = {
  type: "object",
  properties: {
    actor: { type: "string", description: "Your own actor (the seat you were given)." },
    goals: {
      type: "array",
      minItems: 1,
      description: "Standing goals, in order. Kinds: reach, defeat, guard, follow, lead, take, hold, survive.",
      items: {
        type: "object",
        properties: {
          kind: { type: "string", enum: ["reach", "defeat", "guard", "follow", "lead", "take", "hold", "survive"] },
          target: { type: "string", description: "A label, for defeat, follow, guard, lead or take." },
          place: { description: "A cell {x, y}, or \"exit\" for reach." },
          ticks: { type: "integer", minimum: 1, description: "For hold." },
        },
        required: ["kind"],
      },
    },
    why: WHY,
  },
  required: ["actor", "goals"],
};

const LOOK = {
  name: "look",
  verb: "observe",
  description: "Show what you may see now: the game as your seat or your view shows it, what changed, and what budget or beats are left.",
  parameters: { type: "object", properties: {} },
};

const SETS = {
  director: {
    changeKind: "inject",
    commit: ["inject_element", "Add one warden, hazard or resource to the live game, or take one you added off it. The engine prices it against the player's injection budget and checks it is fair; a refusal names what to fix."],
    validate: ["check_injection", "Check inject_element arguments WITHOUT changing the game: whether the engine would accept them and what they cost."],
    parameters: INJECT_PARAMETERS,
  },
  narrative: {
    changeKind: "lore",
    commit: ["tell_lore", "Tell the player one beat of the story by naming a passage. It is free, and the engine allows it only once the player has seen what it is about."],
    validate: ["check_lore", "Check whether tell_lore would be allowed now, WITHOUT telling anything."],
    parameters: LORE_PARAMETERS,
  },
  strategist: {
    changeKind: "order",
    commit: ["give_order", "Give your actor a standing order (the same strategies `agon_play_order` takes). It carries it out move by move; the order costs a turn."],
    validate: ["check_order", "Check whether give_order would be accepted, WITHOUT giving it."],
    parameters: ORDER_PARAMETERS,
  },
};

/** The tools of one live prototype. */
export function liveHarnessTools(mode) {
  const set = SETS[mode];
  if (!set) throw new Error(`Unknown live harness mode ${mode}; choose one of: ${LIVE_HARNESS_MODES.join(", ")}.`);
  const { changeKind, parameters } = set;
  return [
    { name: set.commit[0], verb: "commit", changeKind, description: set.commit[1], parameters },
    { name: set.validate[0], verb: "validate", changeKind, description: set.validate[1], parameters },
    { ...LOOK },
  ];
}
