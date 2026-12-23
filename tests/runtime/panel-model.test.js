// #822: an open panel as fields (`title`, `lines`, `choices`, `hint`), with no key named, so a
// phone or a graphical client never has to take terminal wording apart.
import { describe, expect, test } from "vitest";
import { buildPanelModel } from "../../packages/runtime/src/controls/panel-model.js";
import { orderChoices } from "../../packages/runtime/src/controls/messages.js";
import { DEFAULT_MESSAGES } from "../../packages/runtime/src/controls/message-catalogue.js";
import { createGameController } from "../../packages/runtime/src/controls/game-controller.js";

// A key's name, or the ways the terminal points at one ("a number picks", "press its number").
const KEY_WORDS = /\b(Esc|Escape|Enter|Tab|Ctrl|Shift|Space|key|keys|press|number|digit)\b|\d\)/i;
const LOOT = [
  { targetId: "pot_1", holdingId: "h1", kind: "vital", vitals: [{ key: "health", delta: 5 }], permanenceMode: "consumable" },
  { targetId: "W1", holdingId: "h2", kind: "affinity", affinity: "fire", expression: "push" },
];

describe("panel model", () => {
  test("no panel, or a type the controller never opens, has none", () => {
    expect(buildPanelModel()).toBeNull();
    expect(buildPanelModel({ panel: null })).toBeNull();
    expect(buildPanelModel({ panel: { type: "toString" } })).toBeNull();
  });

  test("loot: what can be taken and from whom", () => {
    expect(buildPanelModel({ panel: { type: "loot", items: LOOT } })).toEqual({
      type: "loot", title: "Take", lines: [],
      choices: [{ index: 0, label: "HP +5 from pot_1" }, { index: 1, label: "fire push from W1" }],
      selected: null, hint: "Taking one costs a turn.",
    });
  });

  test("orders: who, then what", () => {
    const who = buildPanelModel({ panel: { type: "order_actor", items: [{ id: "hero-b", label: "D2" }, { id: "pal" }] } });
    expect(who.title).toBe("Order who?");
    expect(who.choices).toEqual([{ index: 0, label: "D2 hero-b" }, { index: 1, label: "pal" }]);
    const items = orderChoices({ playerId: "me", actor: null, hostile: null }).slice(0, 1);
    expect(buildPanelModel({ panel: { type: "order_goal", target: { id: "pal", label: "D3" }, items } }))
      .toEqual({ type: "order_goal", title: "Order D3 to", lines: [], choices: [{ index: 0, label: "follow you" }], selected: null, hint: "Giving the order costs a turn." });
    expect(buildPanelModel({ panel: { type: "order_goal", target: { id: "pal" }, items } }).title).toBe("Order pal to");
  });

  const player = { position: { x: 1, y: 1 }, equippedAffinityKeys: ["light:emit", "fire:push"], castableAffinities: { "fire:push": { range: 3 } } };
  const near = { id: "W1", distance: 1, motivations: ["defending"], vitals: { health: { current: 3, max: 10 } } };
  const dark = { id: "W2", distance: 4, motivations: [], revealed: 0 };

  test("a target picker: who, how far, and which is highlighted", () => {
    const model = buildPanelModel({ panel: { type: "target", items: [near, dark], index: 1 }, view: { player } });
    expect(model).toEqual({
      type: "target", action: "cast", title: "Target", lines: ["W2 (?) (4 tiles away, reaches 3 tiles)"],
      choices: [{ index: 0, label: "W1 (defending)" }, { index: 1, label: "W2 (?)" }], selected: 1, hint: "Casting costs a turn.",
    });
    expect(buildPanelModel({ panel: { type: "target", items: [near], index: 0, affinityKey: "fire:push" }, view: { player } }).lines)
      .toEqual(["W1 (defending) with fire push (1 tile away, reaches 3 tiles)"]);
  });

  test("looking and watching name no reach, and a watched target offers to stop", () => {
    const model = (extra, item = near) => buildPanelModel({ panel: { type: "target", items: [item], index: 0, ...extra }, view: { player } });
    expect(model({ inspect: true })).toMatchObject({ action: "inspect", title: "Inspect", lines: ["W1 (defending) (1 tile away)"], hint: "Looking costs a turn." });
    expect(model({ watch: true })).toMatchObject({ action: "watch", title: "Watch", lines: ["W1 (defending) (1 tile away)"] });
    expect(model({ watch: true }, { ...near, watched: true })).toMatchObject({ action: "unwatch", title: "Stop watching", hint: "Stopping costs a turn." });
  });

  test("aiming and raising: where, with what, how far", () => {
    const cursor = { x: 3, y: 0 };
    expect(buildPanelModel({ panel: { type: "aim", cursor }, view: { player } })).toMatchObject({
      type: "aim", action: "cast", title: "Aim", lines: ["the tile 2 east, 1 north of you with fire push (2 tiles away, reaches 3 tiles)"], choices: [], selected: null });
    expect(buildPanelModel({ panel: { type: "aim", cursor, raise: true, affinityKey: "fire:push" }, view: { player } })).toMatchObject({ action: "raise", title: "Raise" });
    expect(buildPanelModel({ panel: { type: "aim", cursor }, view: { player: null } }).lines).toEqual(["the tile under you (0 tiles away)"]);
  });

  test("the affinity list: what is held, where it is equipped and what it runs at", () => {
    const items = [{ kind: "fire", expression: "push", stacks: 3, intensity: 2 }, { kind: "light", expression: "emit", stacks: 1 }];
    const model = buildPanelModel({ panel: { type: "affinities", items, index: 1 }, view: { player: { equippedAffinityKeys: ["fire:push"] } } });
    expect(model).toMatchObject({ title: "Affinities", lines: [], selected: 1 });
    expect(model.choices).toEqual([
      { index: 0, label: "fire push r3 ×2", slot: 1, note: "slot 1", role: "attack" },
      { index: 1, label: "light emit r1 ×1", slot: null, note: "", role: "support" },
    ]);
    const lowered = { equippedAffinityKeys: ["fire:push"], equippedAffinityStacks: { "fire:push": 1 } };
    expect(buildPanelModel({ panel: { type: "affinities", items, index: 0 }, view: { player: lowered } }).choices[0].note).toBe("slot 1, running r1 ×2");
    const reworded = buildPanelModel({ panel: { type: "affinities", items, index: 0 }, view: {}, catalogue: { "panel.affinities.choice": ({ affinityKey, stacks }) => `${affinityKey}/${stacks}` } });
    expect(reworded.choices.map(({ label }) => label)).toEqual(["fire:push/3", "light:emit/1"]);
  });

  test("the notebook: a drawing by cell, what its marks mean, and the room you are in", () => {
    const room = { id: "R1", x: 0, y: 0, width: 4, height: 4, seen: 4, done: 2, explored: false, start: true };
    const view = { rows: ["....", "....", "....", "...."], legend: { wall: "#", fog: "~" }, rooms: [room], player: { position: { x: 1, y: 1 } } };
    const model = buildPanelModel({ panel: { type: "map" }, view });
    expect(model).toMatchObject({ title: "Notebook", lines: ["You are in a room 1/2 cleared"], choices: [], selected: null });
    expect(model.map.rows).toEqual([[{ glyph: "@", mark: null }, { glyph: "S", mark: "start" }]]);
    expect(model.map.legend.map(({ label }) => label)).toEqual(["none", "1/4", "1/2", "3/4", "cleared"]);
    expect(buildPanelModel({ panel: { type: "map" }, view: { rows: [], rooms: [], player: null } })).toMatchObject({ lines: ["nothing noted yet"], map: { rows: [] } });
  });

  test("the watch hint states core's upkeep", async () => {
    const { WATCH_MANA_UPKEEP } = await import("../../packages/core-ts/src/rules/actor-turn.ts");
    expect(DEFAULT_MESSAGES["panel.watch.hint"]({})).toContain(`${WATCH_MANA_UPKEEP} mana a turn`);
  });

  test("every order can be re-worded, and its default words are unchanged", () => {
    const items = orderChoices({ playerId: "me", actor: { position: { x: 1, y: 1 } }, hostile: { id: "W1", label: "Old Warden" } });
    const labels = ["follow you", "guard you", "lead you to the exit", "go to the exit", "defeat Old Warden", "hold where it stands for 10 turns", "keep away from hostiles"];
    const panel = { type: "order_goal", target: { id: "pal" }, items };
    expect(items.map(({ label }) => label)).toEqual(labels);
    expect(buildPanelModel({ panel }).choices.map(({ label }) => label)).toEqual(labels);
    const catalogue = Object.fromEntries(items.map(({ message }) => [message.id, () => `<${message.id}>`]));
    expect(buildPanelModel({ panel, catalogue }).choices.map(({ label }) => label)).toEqual(items.map(({ message }) => `<${message.id}>`));
  });

  test("a catalogue re-words a panel, and the rest keeps its default", () => {
    const model = buildPanelModel({ panel: { type: "loot", items: LOOT }, catalogue: { "panel.loot.title": () => "Prendre" } });
    expect(model.title).toBe("Prendre");
    expect(model.hint).toBe("Taking one costs a turn.");
  });

  test("no panel message names a key", () => {
    const params = { targetId: "W1", item: LOOT[1], actorId: "pal", label: "D3", from: { x: 0, y: 0 }, to: { x: 1, y: 0 }, distance: 1, reach: 2, quarters: 2, affinityKey: "fire:push", slot: 1, stacks: 2, intensity: 1, motivations: ["defending"] };
    const ids = Object.keys(DEFAULT_MESSAGES).filter((id) => id.startsWith("panel."));
    expect(ids.length).toBeGreaterThan(0);
    for (const id of ids) expect(DEFAULT_MESSAGES[id](params), id).not.toMatch(KEY_WORDS);
  });
});

describe("the controller's panel model", () => {
  const session = (view) => ({ status: () => ({}), view: () => view });
  const open = async (view, intent, options = {}) => {
    const game = await createGameController({ levels: [{ name: "one" }], createSession: async () => session(view), ...options });
    expect(game.panelModel()).toBeNull();
    await game.handle({ type: intent });
    return game;
  };

  test("it follows the open panel, and panelChoices keeps the same labels", async () => {
    const game = await open({ loot: LOOT }, "take");
    expect(game.panelModel().choices.map(({ label }) => label)).toEqual(["HP +5 from pot_1", "fire push from W1"]);
    expect(game.panelChoices()).toEqual({ type: "loot", items: ["HP +5 from pot_1", "fire push from W1"] });
    await game.handle({ type: "quit" });
    expect(game.panelModel()).toBeNull();
  });

  test("the game's own catalogue words it", async () => {
    const game = await open({ orderable: [{ id: "a", label: "D2" }, { id: "b", label: "D3" }] }, "order", { messages: { "panel.orderActor.title": () => "Qui ?" } });
    expect(game.panelModel().title).toBe("Qui ?");
    expect(game.panelChoices()).toEqual({ type: "order_actor", items: ["D2 a", "D3 b"] });
  });
});

// ## TODO: Test Permutations
// - a loot item with two vital grants words both, a lasting one as "max"
// - a loot item with neither affinity nor vitals reads "a vital boost"
// - an order target without a label falls back to its id in the terminal heading too
