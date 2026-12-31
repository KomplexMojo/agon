import {
  FRIENDLY_REACH,
  buildExitSteps,
  buildMoveProposal,
  chebyshevDistance,
  findPath,
  resolveActor,
  resolveBaseTiles,
  resolveObservationView,
  resolveTileKinds,
  sideOf,
} from "../proposal-helpers.js";

export default {
  kind: "friendly",
  /**
   * Keeps with its side (#311). With no ally in sight it heads for the exit like
   * exploring, unless it remembers where it last saw one (#1099, `rememberedAlly`): it gives that
   * ally a turn to catch up, then goes back to look. An ally further than FRIENDLY_REACH is gone back to first; otherwise it
   * takes the step toward the exit that stays within reach of that ally, nearest first,
   * and waits when every such step would leave it behind. From an ally that `stays` where it was
   * lost before, it keeps to one tile, which is as far as an actor sees without light. `friendly` is also what makes
   * an actor a companion the player may order (play session).
   * A warden, which cannot leave, takes the next step round its room for the exit step (#1098, `roam`).
   * With `exploring` in the stack (#1157) it has a level to finish: it takes the exit step nearest its ally
   * but neither waits for one in sight nor turns back to it, and looks once for each it loses.
   * With a mobility motivation that places the actor (#1110) it adds no walk of its own.
   * @returns {Array<{kind: string, params: object}>} candidates, never a decision.
   */
  propose({ observation, payload, simConfig, placed, rememberedAlly: remembered = null, roam = null, kinds = [] }) {
    if (placed) return [];
    // Without a position it holds only whom it has looked for (#1157).
    const rememberedAlly = remembered?.position ? remembered : null;
    const explores = !roam && kinds.includes("exploring");
    const view = resolveObservationView(observation);
    const [ally] = sideOf(view, payload?.actorId).allies;
    if (!ally && !rememberedAlly) return roam ?? buildMoveProposal({ observation, payload, simConfig });
    const actor = resolveActor(view, payload?.actorId, observation);
    const baseTiles = resolveBaseTiles(payload, view, simConfig);
    const tileKinds = resolveTileKinds(view, payload);
    if (!ally) {
      const { position, tick } = rememberedAlly;
      if (chebyshevDistance(actor.position, position) <= FRIENDLY_REACH && payload?.tick - tick <= 1) return [{ kind: "wait" }];
      const back = findPath(actor.position, position, tileKinds, baseTiles);
      return back && back.length > 1 ? [{ kind: "move", params: { target: back[1] } }]
        : roam ?? buildMoveProposal({ observation, payload, simConfig });
    }
    const reach = rememberedAlly?.stays ? 1 : FRIENDLY_REACH;
    if (ally.distance > FRIENDLY_REACH && !explores) {
      const path = findPath(actor.position, ally.actor.position, tileKinds, baseTiles);
      return path && path.length > 2 ? [{ kind: "move", params: { target: path[1] } }] : [{ kind: "wait" }];
    }
    const { fallback, steps } = roam
      ? { fallback: roam, steps: roam.filter((step) => step.kind === "move").map((step) => step.params.target) }
      : buildExitSteps({ observation, payload, simConfig });
    if (steps.length === 0) return fallback;
    const byDistance = steps
      .map((cell) => ({ cell, distance: chebyshevDistance(cell, ally.actor.position) }));
    const within = explores ? byDistance : byDistance.filter((entry) => entry.distance <= reach);
    if (within.length === 0) return [{ kind: "wait" }];
    const best = within.reduce((kept, entry) => (entry.distance < kept.distance ? entry : kept));
    return [{ kind: "move", params: { target: best.cell } }];
  },
};
