import { buildMoveProposal, holdsForHeldRoute } from "../proposal-helpers.js";

export default {
  kind: "exploring",
  /**
   * A warden, which cannot leave, roams its room instead (#1098, `roam`).
   * @returns {Array<{kind: string, params: object}>} candidates, never a decision.
   * A way held by another actor is waited out or detoured on a seeded coin rather than
   * stepped back from every tick (#645).
   */
  propose({ observation, payload, simConfig, personaSeed, roam, kinds = [], rememberedAlly = null }) {
    if (roam) return roam;
    // #1157: a friendly explorer looking for the ally it lost has one walk, back to it, not two that undo each other.
    if (kinds.includes("friendly") && rememberedAlly?.lost) return [];
    const proposals = buildMoveProposal({ observation, payload, simConfig });
    if (proposals.length === 1 && holdsForHeldRoute({ observation, payload, simConfig, step: proposals[0], personaSeed })) {
      return [{ kind: "wait" }];
    }
    return proposals;
  },
};
