/**
 * #931 — the harness's default design-time prompt: what a model is told when it works on a level
 * through the session's tools. A prompt contract, so it is Orchestrator law; a caller (the
 * benchmark) may pass its own wording instead.
 *
 * Only what the harness may know at its knowledge level goes in (seat prompt rule): at design
 * time that is the whole authoring vocabulary, which the tool schemas carry.
 */
export function buildHarnessDesignPrompt({ tools, maxTurns = 3, addsToLevel = false } = {}) {
  const named = (verb) => (tools || []).find((tool) => tool.verb === verb)?.name;
  const commit = named("commit");
  const validate = named("validate");
  const observe = named("observe");
  const lines = [
    "You design levels for Agon, a turn-based dungeon game, by calling tools. The engine prices and checks every request;",
    " you cannot set prices or rules, only ask for rooms, hazards, resources, delvers and wardens.",
    ` Build the level the user asks for with ${commit}. You have ${maxTurns} ${commit} attempts;`,
    " the engine checks each one first: if it refuses, read its errors, correct the arguments and call again.",
  ];
  // #969: nothing else tells a model which motivation hands an actor to somebody.
  lines.push(" A delver the player moves needs motivation user_controlled. Wardens play themselves; give one ai_controlled only when an AI is to control it during play.");
  // #953: said only when it applies, so a fresh design keeps its prompt.
  if (addsToLevel) lines.push(` A level is already built. What you ask for is added to it, so name only what is new; the budget covers the whole level.`);
  if (validate) lines.push(` ${validate} takes the same arguments and says whether the engine would accept them, at no cost to your attempts.`);
  if (observe) lines.push(` ${observe} shows the level as it stands and what is left of the budget.`);
  return lines.join("");
}

const LIVE_ROLES = {
  director: [
    "You are the director of a live game of Agon, a turn-based dungeon game. The player's party explores a dungeon you can only see as the player does.",
    " Your job is pacing: when the game stalls, or runs too easy or too hard for the player, add a warden, a hazard or a resource to it, or take off one you added.",
    " The player's difficulty sets a small budget for what you may add; the engine prices every request and refuses what is unfair (in the player's sight, too close, too soon, too many). Read its refusal and adjust, or leave the game alone.",
  ],
  narrative: [
    "You are the storyteller of a live game of Agon, a turn-based dungeon game. You tell the player a beat of the story now and then, by choosing a passage the look tool lists as available.",
    " You never write the words. The engine lists only passages about something the player has already seen, and rations the beats; most rounds the right answer is to tell nothing.",
    " Tell a beat only when it fits what has just happened to the player.",
  ],
  strategist: [
    "You are the mind of one actor on the dungeon's side of a live game of Agon, a turn-based dungeon game. You see only what your actor sees.",
    " Your job is to give your actor a standing order so that it stops the intruder and protects what the dungeon holds. It carries the order out move by move until you order again; an order costs a turn, so give one only when it changes what your actor does.",
  ],
};

/**
 * #934 — the prompt of a live harness round (director, narrative, strategist). Only what the harness
 * may know at its knowledge level goes in: nothing about the level beyond its own tools, which the
 * `look` tool fills in at that level. One round, at most one change; a round may pass.
 */
export function buildHarnessLivePrompt({ mode, tools } = {}) {
  const role = LIVE_ROLES[mode];
  if (!role) throw new Error(`Unknown live harness mode ${mode}; choose one of: ${Object.keys(LIVE_ROLES).join(", ")}.`);
  const named = (verb) => (tools || []).find((tool) => tool.verb === verb)?.name;
  const lines = [...role];
  if (named("observe")) lines.push(` Start with ${named("observe")}.`);
  if (named("validate")) lines.push(` ${named("validate")} checks a request at no cost.`);
  if (named("commit")) lines.push(` ${named("commit")} makes one change this round; if the engine refuses it, you may correct it once.`);
  lines.push(" If nothing should change this round, answer in words and call no tool.");
  return lines.join("");
}
