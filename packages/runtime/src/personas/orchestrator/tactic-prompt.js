/**
 * #402 — the Orchestrator's prompt contract for an LLM-authored tactic plan (`--tactic llm`).
 *
 * The model is shown the level summary, the budget and the tactic catalogue's parts, and asked
 * for `{ "tactics": [{ "tactic", "params"? }] }`. This module only builds the prompt and reads
 * the reply into raw entries; the Director checks each tactic exists (`normalizeTactics`) and
 * the Configurator checks its params (`validateTactics`). Any failure falls back to the seeded
 * plan (#401). Pure functions; the model call is the adapter's.
 */
import { extractResponseText, parseJsonLenient } from "./llm-session.js";

const CATALOGUE_LINES = Object.freeze([
  "- ambush: params guards (wardens hidden in a room, needs a warden), resources (loot in that room, needs a resource).",
  "- retinue: params size (minions around a warden leader, needs a warden).",
  "- minefield: params hazards (emit hazards in a room on the route), range (each hazard's reach, >= 1).",
  "- shrine: params count (hazards whose field restores a vital, in a room off the route), range (each one's reach, >= 1).",
  "- torch: params wall, standing (cheap light fixtures in a room), range (>= 1), burn (turns lit per full pool), sustain=1 (stays lit); not part of an auto mix.",
  "- boss_room: makes one room larger than the rest and seats a strong warden in it. Params leader (a warden id; default the dearest), room (centre, exit or between), size (1 to 4, how much larger), minions, hazards, resources (loot from the level), bypass (true adds a way to the exit that avoids the room), kind (an affinity). At most one. Use it when one warden clearly outclasses the others or the goal wants a climax; leave it out of a short or evenly matched level. Set bypass=true when a weak delver should be able to slip past.",
  "- maze: adds winding halls between rooms, so there is more than one way through. Params loops (1 to 6, default 2; each gives a way around a room every route must pass, then shortcuts), dead_ends (0 to 6, short blind halls). At most one. Use it when escape and evasion should be possible or the goal wants exploration; leave it out of a short or straightforward level. Halls cost floor. Not part of an auto mix.",
]);

/** The prompt asking for a tactic plan for this level. */
export function buildTacticPlanPrompt({ wardens = 0, resources = 0, rooms = 0, budgetTokens, goal, roster = [] } = {}) {
  return [
    "You design placement tactics for a dungeon level. Pick a mix that makes the level interesting.",
    `Level: ${wardens} warden(s), ${resources} resource(s), ${rooms} authored room spec(s)${Number.isFinite(budgetTokens) ? `, budget ${budgetTokens} tokens` : ""}.`,
    ...(goal ? [`Goal: ${goal}`] : []),
    // #983: who the wardens are, so the model can tell a boss from a guard.
    ...(roster.length > 0 ? ["Wardens (id, affinity, strength in tokens):",
      ...roster.map(({ id, kind, tokens }) => `- ${id}: ${kind ?? "no affinity"}, ${tokens}`)] : []),
    "Tactics (each optional, params are whole numbers unless named otherwise):",
    ...CATALOGUE_LINES,
    "A warden can lead a retinue, guard an ambush or hold a boss room, only one of them. Rooms are picked by the builder unless you name one.",
    "Reply with JSON only: {\"tactics\":[{\"tactic\":\"<name>\",\"params\":{\"<param>\":<n>}}]}",
  ].join("\n");
}

/**
 * The model's reply (an adapter payload or plain text) → `{ tactics }` raw entries, or
 * `{ errors }` saying why it can't be read.
 */
export function readTacticPlanResponse(payload) {
  const text = typeof payload === "string" ? payload : extractResponseText(payload);
  if (typeof text !== "string" || text.trim() === "") return { errors: ["the model returned no text"] };
  const parsed = parseJsonLenient(text);
  const tactics = parsed?.tactics;
  if (!Array.isArray(tactics)) return { errors: ["the reply has no \"tactics\" list"] };
  if (tactics.length === 0) return { errors: ["the reply's tactic list is empty"] };
  // #983: params are strings and numbers, but a model writes a switch as a JSON boolean.
  return { tactics: tactics.map((entry) => (entry?.params && typeof entry.params === "object" && !Array.isArray(entry.params)
    ? { ...entry, params: Object.fromEntries(Object.entries(entry.params).map(([name, value]) => [name, typeof value === "boolean" ? String(value) : value])) }
    : entry)) };
}
