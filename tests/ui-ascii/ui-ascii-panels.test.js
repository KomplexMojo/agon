// #822: the terminal words an open panel from the shared panel model and adds its own keys. These
// are the exact lines a player reads, so moving the words cannot change them.
import { describe, expect, test } from "vitest";
import { createGame } from "../../packages/ui-ascii/src/game.js";
import { buildUnifiedLevel, viableVitals } from "../fixtures/ui-ascii/unified-level.mjs";

const actor = (id, x, motivations, extra = {}) => ({ category: "delver", id, position: { x, y: 1 }, vitals: viableVitals(), motivations, ...extra });
const game = (actors, options = {}) => createGame({ showHelp: false, ...options,
  levels: [{ name: "panels", ...buildUnifiedLevel({ id: "panels", tiles: ["#########", "#.......#", "#.......E", "#########"], actors }) }] });
const panel = (g) => g.screen({ parts: true }).panel;

describe("terminal panels", () => {
  test("the order lists", async () => {
    const pal = ["stationary", "friendly", "goal_oriented"];
    const g = await game([actor("hero", 1, ["user_controlled"]), actor("pal-a", 3, pal), actor("pal-b", 5, pal)]);
    await g.handle({ type: "order" });
    expect(panel(g)).toEqual(["Order who? (a number picks, Esc closes):", "  1) D2 pal-a", "  2) D3 pal-b"]);
    await g.handle({ type: "select", index: 1 });
    expect(panel(g).slice(0, 3)).toEqual(["Order D3 to (a number gives the order, a turn; Esc closes):", "  1) follow you", "  2) guard you"]);
  });

  test("the loot list", async () => {
    const loot = [
      { targetId: "pot_1", holdingId: "h1", kind: "vital", vitals: [{ key: "health", delta: 5 }], permanenceMode: "consumable" },
      { targetId: "W1", holdingId: "h2", kind: "affinity", affinity: "fire", expression: "push" },
    ];
    const g = await game([actor("hero", 1, ["user_controlled"])], { createSession: async (args) => {
      const { createPlaySession } = await import("../../packages/runtime/src/runner/play-session.js");
      const session = await createPlaySession(args);
      return { ...session, view: () => ({ ...session.view(), loot }) };
    } });
    await g.handle({ type: "take" });
    expect(panel(g)).toEqual(["Take (a number picks, Esc closes):", "  1) HP +5 from pot_1", "  2) fire push from W1"]);
  });
});

// ## TODO: Test Permutations
// - a re-worded title keeps the terminal's key hint after it
