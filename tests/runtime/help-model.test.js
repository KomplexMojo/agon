// #822: the help as topics with no key named, so a phone does not strip keys out of HELP_LINES.
import { describe, expect, test } from "vitest";
import { buildHelpModel } from "../../packages/runtime/src/controls/help-model.js";
import { INTENT, WATCH_INTENT } from "../../packages/runtime/src/controls/intents.js";
import { createGameController } from "../../packages/runtime/src/controls/game-controller.js";

const KEY_WORDS = /\b(Esc|Escape|Enter|Tab|Ctrl|Shift|Space|key|keys|press|number|digit|arrows|WASD)\b/i;

describe("help model", () => {
  test("every intent a player can ask for is explained by some topic", () => {
    const covered = (mode) => new Set(buildHelpModel({ mode }).flatMap(({ intents }) => intents));
    expect(Object.values(INTENT).filter((intent) => !covered("play").has(intent))).toEqual([]);
    expect(Object.values(WATCH_INTENT).filter((intent) => !covered("watch").has(intent))).toEqual([]);
  });

  test("a topic whose list is picked from carries the intents that pick", () => {
    const intents = Object.fromEntries(buildHelpModel().map((topic) => [topic.id, topic.intents]));
    for (const id of ["affinities", "take", "order", "cast"]) expect(intents[id], id).toContain(INTENT.SELECT);
    expect(intents.affinities).toContain(INTENT.NEXT_TARGET);
  });

  test("every topic is worded and names no key", () => {
    for (const topic of [...buildHelpModel(), ...buildHelpModel({ mode: "watch" })]) {
      for (const words of [topic.title, topic.text]) {
        expect(words, topic.id).toMatch(/^[A-Z]/);
        expect(words, topic.id).not.toMatch(KEY_WORDS);
      }
    }
  });

  test("the character sheet has its help and rule notes the same way", async () => {
    const { createCharacterSheet, SHEET_INTENT } = await import("../../packages/runtime/src/runner/character-sheet.js");
    const sheet = createCharacterSheet({ messages: { "sheet.note.pack": () => "dans le sac", "help.sheetReset.title": () => "Annuler" } });
    const help = sheet.help();
    expect(Object.values(SHEET_INTENT).filter((intent) => !help.some(({ intents }) => intents.includes(intent)))).toEqual([]);
    expect(help.find(({ id }) => id === "sheetReset").title).toBe("Annuler");
    // The help says "by one or by five": what the two sizes of step really do.
    const regen = () => sheet.view().rows.find(({ id }) => id === "vital-health").fields[1].value;
    const at = sheet.view().rows.findIndex(({ id }) => id === "vital-health");
    sheet.select(at, 1);
    const before = regen();
    sheet.apply(SHEET_INTENT.INC);
    sheet.apply(SHEET_INTENT.INC_BIG);
    expect(regen()).toBe(before + 6);
    const { notes } = sheet.view();
    expect(Object.keys(notes)).toEqual(["motivation", "affinities", "pack", "minions", "mana", "attack", "defence", "support", "prices"]);
    expect(notes).toMatchObject({ pack: "dans le sac", attack: "harms a target", support: "heals whoever it reaches" });
    for (const words of [...Object.values(notes), ...help.flatMap(({ title, text }) => [title, text])]) expect(words).not.toMatch(KEY_WORDS);
  });

  test("a caller cannot change the topics, and an unknown mode is refused", () => {
    buildHelpModel()[0].intents.push("nonsense");
    expect(buildHelpModel()[0]).toEqual({ id: "move", title: "Move", text: "A step goes to any of the eight tiles around you.", intents: [INTENT.MOVE] });
    expect(() => buildHelpModel({ mode: "dance" })).toThrow(/unknown mode "dance"/);
  });

  test("the watch topic states core's upkeep", async () => {
    const { WATCH_MANA_UPKEEP } = await import("../../packages/core-ts/src/rules/actor-turn.ts");
    expect(buildHelpModel().find(({ id }) => id === "watch").text).toContain(`${WATCH_MANA_UPKEEP} mana a turn`);
  });

  test("the controller words it from the game's catalogue", async () => {
    const game = await createGameController({ levels: [{ name: "one" }], createSession: async () => ({ status: () => ({}), view: () => ({}) }),
      messages: { "help.wait.title": () => "Attendre" } });
    const help = game.helpModel();
    expect(help.find(({ id }) => id === "wait")).toEqual({ id: "wait", title: "Attendre", text: "Lets one turn pass.", intents: [INTENT.WAIT] });
  });
});

// ## TODO: Test Permutations
// - a catalogue that words every help id leaves no default words
// - topic ids are unique within a mode
