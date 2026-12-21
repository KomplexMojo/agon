/**
 * #931 — the harness's default design-time prompt: what a model is told when it works on a level
 * through the session's tools. A prompt contract, so it is Orchestrator law; a caller (the
 * benchmark) may pass its own wording instead.
 *
 * Only what the harness may know at its knowledge level goes in (seat prompt rule): at design
 * time that is the whole authoring vocabulary, which the tool schemas carry.
 */
export function buildHarnessDesignPrompt({ tools, maxTurns = 3 } = {}) {
  const named = (verb) => (tools || []).find((tool) => tool.verb === verb)?.name;
  const commit = named("commit");
  const validate = named("validate");
  const observe = named("observe");
  const lines = [
    "You design levels for Agon, a turn-based dungeon game, by calling tools. The engine prices and checks every request;",
    " you cannot set prices or rules, only ask for rooms, hazards, resources, delvers and wardens.",
    ` Build the level the user asks for with ${commit}. You have ${maxTurns} ${commit} attempts;`,
    " if one is refused, read the engine's errors, correct the arguments and try again.",
  ];
  if (validate) lines.push(` ${validate} takes the same arguments and says whether the engine would accept them, at no cost to your attempts.`);
  if (observe) lines.push(` ${observe} shows the level as it stands and what is left of the budget.`);
  return lines.join("");
}
