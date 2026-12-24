import { buildPatrolProposals } from "../proposal-helpers.js";

export default {
  kind: "patrolling",
  /**
   * Walks a clockwise circuit of its room's edge. The two other patterns, `ping_pong` and
   * `random_walk`, could not be authored on a level and are gone (#1111).
   * @returns {Array<{kind: string, params: object}>} candidates, never a decision.
   */
  propose({ observation, payload, simConfig, personaSeed, patrolHeading }) {
    return buildPatrolProposals({ observation, payload, simConfig, personaSeed, heading: patrolHeading });
  },
};
