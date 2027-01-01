/**
 * #1250 — the host that plays a level's route against its acting wardens and reports the Configurator's
 * verdict (tracker #1242). It sequences and decides nothing: `prepareChallengeCheck` picks the route,
 * a play session (core, Actor, Moderator: the game's own rules) plays it, `judgeChallengePlay` judges.
 * The level is not changed: the session works on its own copy. Nothing here reads a file or the clock.
 */
import { judgeChallengePlay, prepareChallengeCheck } from "../personas/configurator/persona.js";
import { createPlaySession } from "../runner/play-session.js";

/** One level's challenge verdict: `{ status: "winnable" | "not_winnable" | "bounded" | "deferred", reason, ... }`. */
export async function checkLevelChallenge({ simConfig, initialState, delverId, withinTurns, maxCoreTurns } = {}) {
  const prepared = prepareChallengeCheck({ simConfig, initialState, delverId, withinTurns, maxCoreTurns });
  if (prepared.status !== "pending") return prepared;
  let session;
  try {
    session = await createPlaySession({ simConfig, initialState, playerActorId: prepared.delverId, fog: false });
  } catch (error) {
    return { status: "deferred", reason: "level_did_not_load", detail: error?.message || String(error) };
  }
  for (let index = 0; index < prepared.plan.length; index += 1) {
    const command = prepared.plan[index];
    const turn = index + 1;
    const result = await session.act(command);
    if (result.rejected?.length > 0) return judgeChallengePlay({ prepared, play: { outcome: "refused", turn, command, reason: result.rejected[0].reason } });
    const { exited, defeated } = result.status ?? {};
    if (exited) return judgeChallengePlay({ prepared, play: { outcome: "exited", turn } });
    if (defeated) return judgeChallengePlay({ prepared, play: { outcome: "defeated", turn } });
  }
  return judgeChallengePlay({ prepared, play: { outcome: "horizon", turn: prepared.plan.length } });
}
