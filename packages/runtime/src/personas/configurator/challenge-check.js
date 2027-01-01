/**
 * #1250 — "can this level be beaten, with its wardens acting?" (tracker #1242). A separate capability
 * from `winnability.js`, which judges a level only while the delver is alone on it and defers once any
 * other actor acts. This one never claims that search covers them.
 *
 * What it can honestly say, with the real rules and no second combat engine:
 *   1. Take the level with every acting actor idle (motivations and strategies gone; walls, blockers,
 *      fields and loot stay) and ask `checkLevelWinnable` for the delver's route through it.
 *   2. Play that route on the REAL level, with the wardens acting as the game has them act (the host
 *      runs a play session: core, Actor, Moderator). The seed is the level's, so the same level always
 *      plays out the same.
 *
 * The verdict, and what each is a claim about:
 *   `winnable`     — that route, played against the acting wardens, took the delver out. A proof by a play.
 *   `not_winnable` — the delver cannot leave even with every acting actor idle (`scope: "unopposed"`). The
 *                    wardens can only make it no easier in the cases searched; a delver-only `not_winnable`
 *                    is reported as exactly that and no stronger.
 *   `bounded`      — the route was played and did not get out (the delver was defeated, the route no
 *                    longer held once the wardens acted, or the turns ran out). Other routes were NOT
 *                    searched: this is no claim that the level is unwinnable.
 *   `deferred`     — it cannot be judged: no level or delver, an objective beyond the exit, an actor
 *                    driven by a model (not replayable), or the unopposed search itself deferred.
 * Each carries a `reason`. The level under test is never changed: everything works on copies.
 *
 * Pure: no IO, no clock. `prepareChallengeCheck` returns the route to play; `judgeChallengePlay` turns
 * what the host saw into the verdict.
 */
import { checkLevelWinnable } from "./winnability.js";

export const CHALLENGE_STATUSES = Object.freeze(["winnable", "not_winnable", "bounded", "deferred"]);
/** Motivations whose choices come from a model, so a play of them is not replayable. */
const MODEL_DRIVEN = new Set(["ai_controlled"]);

const alive = (actor) => actor.lifecycle === "alive";
const kindsOf = (actor) => (Array.isArray(actor?.motivations) ? actor.motivations : []).map((entry) => (typeof entry === "string" ? entry : entry?.kind)).filter(Boolean);
const deferred = (reason, detail) => ({ status: "deferred", reason, ...(detail ? { detail } : {}) });

/** The actors that would act beside the delver: those with a motivation or a strategy of their own. */
function actingActors(initialState, delverId) {
  return (initialState.actors ?? []).filter((actor) => actor.id !== delverId && (actor.lifecycle ?? "alive") === "alive"
    && (kindsOf(actor).length > 0 || initialState.strategies?.[actor.id]));
}

/** The same level with those actors idle. The input is not changed. */
function idled(initialState, acting) {
  const ids = new Set(acting.map(({ id }) => id));
  return {
    ...initialState,
    actors: initialState.actors.map((actor) => (ids.has(actor.id) ? { ...actor, motivations: [] } : actor)),
    ...(initialState.strategies ? { strategies: Object.fromEntries(Object.entries(initialState.strategies).filter(([id]) => !ids.has(id))) } : {}),
  };
}

/**
 * @returns {{ status: "pending", delverId: string, plan: object[], acting: string[], withinTurns: number }
 *   | { status: "winnable"|"not_winnable"|"deferred", reason?: string, ... }}
 * `pending` says: play `plan` (commands, one a turn) on the real level and hand what happened to
 * `judgeChallengePlay`. Any other status is already the verdict.
 */
export function prepareChallengeCheck({ simConfig, initialState, delverId, withinTurns, maxCoreTurns } = {}) {
  if (!simConfig?.layout?.data || !Array.isArray(initialState?.actors)) return deferred("no_level", "there is no level to judge");
  const playable = initialState.actors.filter((actor) => alive(actor) && kindsOf(actor).includes("user_controlled"));
  const chosen = delverId ?? playable[0]?.id;
  if (chosen === undefined) return deferred("no_delver", "no playable delver to judge the level for");
  const acting = actingActors(initialState, chosen);
  const driven = acting.filter((actor) => kindsOf(actor).some((kind) => MODEL_DRIVEN.has(kind)));
  if (driven.length > 0) return deferred("model_driven_actor", `${driven.map(({ id }) => id).join(", ")} is driven by a model, so its play cannot be replayed`);

  const unopposed = checkLevelWinnable({ simConfig, initialState: idled(initialState, acting), delverId: chosen, withinTurns, ...(maxCoreTurns === undefined ? {} : { maxCoreTurns }), nameLimits: false });
  if (unopposed.status === "deferred") return deferred(`unopposed_${unopposed.reason}`, unopposed.detail);
  if (unopposed.status === "not_winnable") {
    return { status: "not_winnable", reason: "delver_cannot_leave_unopposed", scope: "unopposed", delverId: chosen, withinTurns: unopposed.withinTurns,
      detail: `the delver cannot leave within ${unopposed.withinTurns} turns even with ${acting.length === 0 ? "no other actor" : "every acting actor idle"}${unopposed.anyHorizon ? ", or in any number," : ""} by the moves searched` };
  }
  return { status: "pending", delverId: chosen, plan: unopposed.plan, acting: acting.map(({ id }) => id), withinTurns: unopposed.withinTurns };
}

/**
 * `play` is what the host saw playing the route on the real level:
 * `{ outcome: "exited" | "defeated" | "refused" | "horizon", turn, command?, reason? }`.
 */
export function judgeChallengePlay({ prepared, play } = {}) {
  if (prepared?.status !== "pending") throw new Error("judgeChallengePlay needs the `pending` result of prepareChallengeCheck.");
  const about = { delverId: prepared.delverId, acting: prepared.acting, withinTurns: prepared.withinTurns };
  switch (play?.outcome) {
    case "exited":
      return { status: "winnable", reason: prepared.acting.length === 0 ? "delver_alone_left" : "route_played_against_wardens", ...about, turns: play.turn, plan: prepared.plan };
    case "defeated":
      return { status: "bounded", reason: "route_defeated", ...about, turn: play.turn,
        detail: `the unopposed route was played against ${prepared.acting.join(", ")} and the delver was defeated on turn ${play.turn}; other routes were not searched` };
    case "refused":
      return { status: "bounded", reason: "route_refused", ...about, turn: play.turn,
        detail: `the unopposed route no longer held once ${prepared.acting.join(", ")} acted (turn ${play.turn}: ${play.command?.kind ?? "a command"} was refused${play.reason ? `, ${play.reason}` : ""}); other routes were not searched` };
    case "horizon":
      return { status: "bounded", reason: "route_out_of_turns", ...about, turn: play.turn,
        detail: `the unopposed route, played against ${prepared.acting.join(", ")}, did not reach the exit in ${prepared.plan.length} turns; other routes were not searched` };
    default:
      throw new Error(`judgeChallengePlay: unknown play outcome ${JSON.stringify(play?.outcome)}.`);
  }
}
