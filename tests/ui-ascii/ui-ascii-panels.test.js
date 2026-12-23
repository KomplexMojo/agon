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

  const push = { affinities: [{ kind: "water", expression: "push", stacks: 3 }], activeAffinityKey: "water:push" };
  const warden = (id, x) => ({ ...actor(id, x, ["defending"]), category: "warden" });

  test("the target, inspect and watch pickers", async () => {
    const g = await game([actor("hero", 1, ["user_controlled"], push), warden("w-near", 2), warden("w-far", 5)], { fog: false });
    await g.handle({ type: "cast" });
    expect(panel(g)).toEqual(["Target: w-near (defending) (1 tile away, reaches 3 tiles)   Tab next, Enter cast, Esc cancel"]);
    await g.handle({ type: "next_target" });
    expect(panel(g)).toEqual(["Target: w-far (defending) (4 tiles away, reaches 3 tiles)   Tab next, Enter cast, Esc cancel"]);
    await g.handle({ type: "quit" });
    await g.handle({ type: "select", index: 0 });
    expect(panel(g)).toEqual(["Target: w-near (defending) with water push (1 tile away, reaches 3 tiles)   Tab next, Enter cast, Esc cancel"]);
    await g.handle({ type: "inspect" });
    expect(panel(g)).toEqual(["Inspect: w-near (defending) (1 tile away)   Tab next, Enter spend a turn looking, Esc cancel"]);
    await g.handle({ type: "watch" });
    expect(panel(g)).toEqual(["Watch: w-near (defending) (1 tile away)   Tab next, Enter to begin, 1 mana a turn, Esc cancel"]);
    await g.handle({ type: "watch" });
    await g.handle({ type: "watch" });
    expect(panel(g)[0]).toMatch(/^Stop watching: w-near \(defending\) \(\d tiles? away\)   Tab next, Enter to stop, Esc cancel$/);
  });

  test("aiming a cast and raising a barrier", async () => {
    const g = await game([actor("hero", 1, ["user_controlled"], push)], { fog: false });
    await g.handle({ type: "cast" });
    expect(panel(g)).toEqual(["Aim: the tile under you with water push (0 tiles away, reaches 3 tiles)",
      "  Move keys aim, Enter casts along the line: it hits the first actor or wall, Tab targets, Esc cancels"]);
    await g.handle({ type: "quit" });
    await g.handle({ type: "raise" });
    await g.handle({ type: "move", direction: "east" });
    expect(panel(g)).toEqual(["Raise: the tile 1 east of you with water push (1 tile away, reaches 3 tiles)",
      "  Move keys aim, Enter raises a barrier line there, Esc cancels"]);
  });

  test("aiming with nothing equipped names no affinity and no reach", async () => {
    const g = await game([actor("hero", 1, ["user_controlled"])], { fog: false });
    await g.handle({ type: "cast" });
    expect(panel(g)[0]).toBe("Aim: the tile under you (0 tiles away)");
  });

  test("the affinity list", async () => {
    const affinities = [{ kind: "water", expression: "push", stacks: 3, intensity: 2 }, { kind: "light", expression: "emit", stacks: 1 }];
    const g = await game([actor("hero", 1, ["user_controlled"], { affinities, activeAffinityKey: "water:push" })]);
    await g.handle({ type: "affinities" });
    const title = "Affinities (a number equips or unequips; Tab picks, + / - range, ] / [ intensity; Esc closes):";
    expect(panel(g)).toEqual([title, "> 1) water push r3 ×2  [slot 1] ATK", "  2) light emit r1 ×1 SUP"]);
    await g.handle({ type: "level_down" });
    await g.handle({ type: "next_target" });
    expect(panel(g)).toEqual([title, "  1) water push r3 ×2  [slot 1, running r2 ×2] ATK", "> 2) light emit r1 ×1 SUP"]);
    expect(g.panelChoices()).toEqual({ type: "affinities", items: ["water push r3 ×2 (equipped)", "light emit r1 ×1"] });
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

describe("terminal messages that name a key (#1001)", () => {
  const say = async (intents, options) => {
    const g = await game([actor("hero", 1, ["user_controlled"], { affinities: [{ kind: "water", expression: "push", stacks: 3 }] })], options);
    for (const type of intents) await g.handle({ type });
    return g.frame().message;
  };

  test("the terminal still names its keys", async () => {
    expect(await say(["affinities", "level_up"])).toBe("Equip it first (press its number).");
    const { TERMINAL_MESSAGES } = await import("../../packages/ui-ascii/src/game.js");
    expect(TERMINAL_MESSAGES["rejection.NoActiveAffinity"]()).toBe("Nothing is equipped. Press i to equip an affinity.");
    expect(TERMINAL_MESSAGES["level.last"]()).toBe("That was the last level. Press r to replay it or q to quit.");
    expect(TERMINAL_MESSAGES["take.stillStanding"]({ targetId: "W1", targetLabel: "Old Warden" })).toBe("Old Warden is still standing: defeat it first, then g takes what it held.");
  });

  test("a game's own words win over the terminal's", async () => {
    expect(await say(["affinities", "level_up"], { messages: { "relevel.equipFirst": () => "Equip it first." } })).toBe("Equip it first.");
  });

  test("a client with no keys passes DEFAULT_MESSAGES and sees none", async () => {
    const { DEFAULT_MESSAGES } = await import("../../packages/runtime/src/controls/message-catalogue.js");
    const messages = DEFAULT_MESSAGES;
    expect(await say(["affinities", "level_up"], { messages })).toBe("Equip it first.");
    expect(await say(["cast", "cast"], { messages })).toBe("Nothing is equipped. Equip an affinity first.");
    expect(await say(["cast", "cast"])).toBe("Nothing is equipped. Press i to equip an affinity.");
  });
});

// ## TODO: Test Permutations
// - a re-worded title keeps the terminal's key hint after it
