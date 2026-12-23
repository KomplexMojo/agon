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
  test("no panel, and a type without a model, have none", () => {
    expect(buildPanelModel()).toBeNull();
    expect(buildPanelModel({ panel: null })).toBeNull();
    expect(buildPanelModel({ panel: { type: "toString" } })).toBeNull();
  });

  test("loot: what can be taken and from whom", () => {
    expect(buildPanelModel({ panel: { type: "loot", items: LOOT } })).toEqual({
      type: "loot", title: "Take", lines: [],
      choices: [{ index: 0, label: "HP +5 from pot_1" }, { index: 1, label: "fire push from W1" }],
      hint: "Taking one costs a turn.",
    });
  });

  test("orders: who, then what", () => {
    const who = buildPanelModel({ panel: { type: "order_actor", items: [{ id: "hero-b", label: "D2" }, { id: "pal" }] } });
    expect(who.title).toBe("Order who?");
    expect(who.choices).toEqual([{ index: 0, label: "D2 hero-b" }, { index: 1, label: "pal" }]);
    const items = orderChoices({ playerId: "me", actor: null, hostile: null }).slice(0, 1);
    expect(buildPanelModel({ panel: { type: "order_goal", target: { id: "pal", label: "D3" }, items } }))
      .toEqual({ type: "order_goal", title: "Order D3 to", lines: [], choices: [{ index: 0, label: "follow you" }], hint: "Giving the order costs a turn." });
    expect(buildPanelModel({ panel: { type: "order_goal", target: { id: "pal" }, items } }).title).toBe("Order pal to");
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
    const params = { targetId: "W1", item: LOOT[1], actorId: "pal", label: "D3" };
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
