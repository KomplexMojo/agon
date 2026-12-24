import {
  buildAdjacentMoveProposals,
  buildExitSteps,
  chebyshevDistance,
  isOccupied,
  resolveActor,
  resolveBaseTiles,
  resolveObservationView,
  resolveRooms,
  resolveTileKinds,
  roomContaining,
  sideOf,
  wallsNear,
} from "../proposal-helpers.js";

/** The free steps inside the actor's room that take it further from its nearest hostile; else it waits. */
function stepsAway({ observation, payload, simConfig, hostiles }) {
  const view = resolveObservationView(observation);
  const actor = resolveActor(view, payload?.actorId, observation);
  const room = roomContaining(actor.position, resolveRooms(payload, view, simConfig));
  const nearest = (cell) => Math.min(...hostiles.map((entry) => chebyshevDistance(cell, entry.actor.position)));
  const steps = buildAdjacentMoveProposals({ actor, tileKinds: resolveTileKinds(view, payload), baseTiles: resolveBaseTiles(payload, view, simConfig) })
    .map((step) => step.params.target)
    .filter((cell) => roomContaining(cell, [room]) && !isOccupied(cell, view, payload?.actorId) && nearest(cell) > nearest(actor.position));
  return { steps, fallback: steps.length > 0 ? [{ kind: "move", params: { target: steps[0] } }] : [{ kind: "wait" }] };
}

export default {
  kind: "stealthy",
  /**
   * Heads for the exit like exploring, but of the steps that keep to a shortest route it
   * takes the one furthest from the nearest hostile, then the one closest to the walls
   * (#311).
   * A warden, which cannot leave, walks its room's edge, and in sight of a hostile steps away from it
   * without leaving the room, or waits (#1098, `roam`). For a few turns after it lost sight of one it
   * does not step back beside where it stood (`rememberedContact`).
   * With a mobility motivation that places the actor (#1110) it adds no walk of its own.
   * @returns {Array<{kind: string, params: object}>} candidates, never a decision.
   */
  propose({ observation, payload, simConfig, placed, roam = null, rememberedContact = null }) {
    if (placed) return [];
    const view = resolveObservationView(observation);
    const { hostiles } = sideOf(view, payload?.actorId);
    if (roam && hostiles.length === 0) {
      const near = rememberedContact && roam.some((step) => step.kind === "move"
        && chebyshevDistance(step.params.target, rememberedContact.position) <= 1);
      return near ? [{ kind: "wait" }] : roam;
    }
    const { fallback, steps } = roam ? stepsAway({ observation, payload, simConfig, hostiles }) : buildExitSteps({ observation, payload, simConfig });
    if (steps.length < 2) return fallback;
    const baseTiles = resolveBaseTiles(payload, view, simConfig);
    const tileKinds = resolveTileKinds(view, payload);
    const hostileDistance = (cell) => (hostiles.length === 0 ? 0
      : Math.min(...hostiles.map((entry) => chebyshevDistance(cell, entry.actor.position))));
    const score = (cell) => [hostileDistance(cell), wallsNear(cell, tileKinds, baseTiles)];
    const best = steps.reduce((kept, cell) => {
      const [a, b] = [score(cell), score(kept)];
      return a[0] > b[0] || (a[0] === b[0] && a[1] > b[1]) ? cell : kept;
    });
    return [{ kind: "move", params: { target: best } }];
  },
};
