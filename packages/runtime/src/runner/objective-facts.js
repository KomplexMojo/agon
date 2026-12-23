/**
 * The facts the Moderator judges a level's objectives from (#867), gathered from what each tick
 * applied: when each actor was defeated or left, and what the party took. Facts only; the verdict is
 * `evaluateLevelObjectives`'. A play session gathers them live, a finished run from its frames.
 */
import { evaluateLevelObjectives } from "../personas/moderator/controller.js";

export const createObjectiveFacts = () => ({ defeatedAt: {}, exitedAt: {}, takes: [] });

/**
 * Add one tick's facts. Each is written once, so the facts read the same at any later tick.
 * @param {object} facts   from `createObjectiveFacts`
 * @param {object} args
 * @param {number} args.tick
 * @param {Iterable<[string, string]>} args.before  each actor's id and lifecycle before the tick
 * @param {object[]} args.actors                    the registry's actors after it
 * @param {object[]} [args.acceptedActions]         what core accepted this tick
 * @param {string[]} args.partyIds                  whose takes count
 */
export function recordObjectiveFacts(facts, { tick, before, actors, acceptedActions, partyIds }) {
  const byId = new Map(actors.map((actor) => [actor.id, actor]));
  for (const action of acceptedActions ?? []) {
    if (action?.kind !== "take" || !partyIds.includes(action.actorId)) continue;
    const holding = byId.get(action.params?.targetId)?.holdings?.find((entry) => entry.id === action.params?.holdingId);
    const holdingKind = holding?.kind ?? (String(action.params?.holdingId ?? "").startsWith("affinity:") ? "affinity" : "vital");
    facts.takes.push({ tick, actorId: action.actorId, holdingKind });
  }
  for (const [id, lifecycle] of before) {
    const now = byId.get(id)?.lifecycle;
    if (lifecycle === "alive" && now === "defeated") facts.defeatedAt[id] ??= tick;
    if (lifecycle !== "exited" && now === "exited") facts.exitedAt[id] ??= tick;
  }
}

/**
 * How a finished run ended, by the Moderator's verdict: `status` as it stands at the last tick, and
 * the `tick` since when it has stood (the last tick itself while the run is undecided).
 * @param {object} args
 * @param {object} args.simConfig
 * @param {object} args.initialState
 * @param {object[]} args.tickFrames
 * @param {string} [args.seatId]             the actor the level is about
 * @param {string[]} args.partyIds
 * @param {Record<string, string>} args.roles  actor id -> role
 */
export function runOutcomeFromFrames({ simConfig, initialState, tickFrames, seatId, partyIds, roles }) {
  const facts = createObjectiveFacts();
  let before = (initialState?.actors ?? []).map((actor) => [actor.id, actor.lifecycle ?? "alive"]);
  let outcome = { status: "playing", tick: 0 };
  for (const frame of tickFrames) {
    const actors = frame?.emittedSnapshot?.view?.registry?.actors;
    if (!Array.isArray(actors)) continue;
    const { tick } = frame;
    recordObjectiveFacts(facts, { tick, before, actors, acceptedActions: frame.acceptedActions, partyIds });
    before = actors.map((actor) => [actor.id, actor.lifecycle]);
    const { outcome: status } = evaluateLevelObjectives({ simConfig, tick, seatId, roles, ...facts });
    if (status !== outcome.status || status === "playing") outcome = { status, tick };
  }
  return outcome;
}
