// #1176: everything the engine tells a player is also `{ id, params }`: the situation (`frame().notices`),
// an open panel (`panelMessages()`) and the battle log (`message` on each row).
import { describe, expect, test } from "vitest";
import { buildNotices } from "../../packages/runtime/src/controls/notices.js";
import { DEFAULT_MESSAGES, MESSAGE_IDS, formatMessage } from "../../packages/runtime/src/controls/message-catalogue.js";
import { createGameController } from "../../packages/runtime/src/controls/game-controller.js";
import { INTENT } from "../../packages/runtime/src/controls/intents.js";
import { battleLogLine, battleLogMessage } from "../../packages/runtime/src/render/battle-log-lines.js";
import { loadBundledLevels } from "../../packages/ui-ascii/src/levels.js";
import { buildUnifiedLevel, viableVitals } from "../fixtures/ui-ascii/unified-level.mjs";

const player = (extra = {}) => ({ id: "hero", label: "D1", position: { x: 1, y: 1 }, equippedAffinityKeys: [], affinities: [], ...extra });
const warden = (id, x, extra = {}) => ({ id, label: id.toUpperCase(), role: "warden", position: { x, y: 1 }, motivations: ["defending"], ...extra });
const ids = (notices) => notices.map(({ id }) => id);
const find = (notices, id) => notices.find((notice) => notice.id === id)?.params;
/** Every sentence in the params: a string with a space in it. */
const sentences = (value) => (typeof value === "string" ? (value.includes(" ") ? [value] : [])
  : value && typeof value === "object" ? Object.values(value).flatMap(sentences) : []);

const duel = (heroExtra = {}, wardenExtra = {}) => ({ name: "duel", ...buildUnifiedLevel({
  id: "duel", tiles: ["#######", "#.....#", "#....E#", "#######"],
  actors: [
    { category: "delver", id: "hero", position: { x: 1, y: 1 }, motivations: ["user_controlled"], vitals: viableVitals({ health: 40, mana: 200 }),
      affinities: [{ kind: "fire", expression: "push", stacks: 3, intensity: 1 }], ...heroExtra },
    { category: "warden", id: "guard", position: { x: 3, y: 1 }, motivations: ["stationary"], vitals: viableVitals({ health: 40 }), ...wardenExtra },
  ],
}) });

describe("notices: the situation as messages", () => {
  test("no view has none, and an empty floor says only to find the exit", () => {
    expect(buildNotices(null)).toEqual([]);
    expect(buildNotices({ player: player(), status: {} })).toEqual([{ id: "notice.findExit", params: {} }]);
  });

  test("the nearest hostile comes first, as someone rather than a sentence", () => {
    const notices = buildNotices({ player: player(), status: {}, actors: [warden("w1", 6), warden("w2", 3, { activeAffinityKey: "dark:emit" })] });
    expect(notices[0]).toEqual({ id: "notice.hostileNear", params: { distance: 2,
      actor: { id: "w2", label: "W2", role: "warden", position: { x: 3, y: 1 }, activeAffinityKey: "dark:emit" } } });
    expect(formatMessage(notices[0])).toBe("Now: deal with W2 (2 away).");
  });

  test("an ally under orders is the immediate goal when no hostile is in sight", () => {
    const orders = [{ id: "pal", label: "D2", status: "active", goal: 0, goals: 2, doing: { kind: "follow", target: "hero" } }];
    const notices = buildNotices({ player: player(), status: {}, orders });
    expect(ids(notices)).toEqual(["notice.allyDoing", "notice.findExit", "notice.order"]);
    expect(notices.map((notice) => formatMessage(notice))).toEqual(["Now: D2 follow hero.", "Find the exit.", "D2 follow hero 1/2"]);
  });

  test("traps name the hazards that harm and leave out a shrine", () => {
    const hazards = [{ id: "h1", label: "H1", role: "hazard", position: { x: 1, y: 4 }, restores: false },
      { id: "h2", label: "H2", role: "hazard", position: { x: 2, y: 2 }, restores: true }];
    expect(find(buildNotices({ player: player(), status: {}, hazards }), "notice.traps").hazards)
      .toEqual([{ id: "h1", label: "H1", role: "hazard", position: { x: 1, y: 4 }, restores: false, distance: 3 }]);
    expect(find(buildNotices({ player: player(), status: {}, hazards: [hazards[1]] }), "notice.traps")).toBeUndefined();
  });

  test("an affinity that is off says whether it can come back", () => {
    const off = player({ equippedAffinityKeys: ["light:emit", "dark:draw"], exhaustedAffinityKeys: ["light:emit"],
      affinities: [{ kind: "light", expression: "emit" }, { kind: "dark", expression: "draw" }], vitals: [{ key: "mana", current: 3, max: 8 }] });
    expect(find(buildNotices({ player: off, status: {} }), "notice.affinityOff"))
      .toEqual({ affinityKey: "light:emit", forGood: false, mana: { current: 3, max: 8 }, otherDrains: true });
    const never = { ...off, unpayableAffinities: [{ key: "light:emit", upkeep: 9, maxMana: 8 }] };
    expect(find(buildNotices({ player: never, status: {} }), "notice.affinityOff")).toEqual({ affinityKey: "light:emit", forGood: true, upkeep: 9, maxMana: 8 });
  });

  test("the exit replaces finding it, and an ended level says only how it ended", () => {
    expect(ids(buildNotices({ player: player(), status: { atExit: true } }))).toEqual(["notice.atExit"]);
    expect(ids(buildNotices({ player: player(), status: { endedBy: "won" }, actors: [warden("w1", 2)] }))).toEqual(["notice.won"]);
    expect(ids(buildNotices({ player: null, status: { exited: true } }))).toEqual(["notice.escaped"]);
  });

  test("a defeat says who, with what, and which vital ran out", () => {
    const source = { id: "guard", label: "W1" };
    const battleLog = [{ seatDefeat: true, defeatVital: "health", message: { id: "log.defeat", params: { source, affinityKey: "fire:push" } } }];
    const [notice] = buildNotices({ player: player(), status: { defeated: true }, battleLog });
    expect(notice).toEqual({ id: "notice.defeated", params: { source, affinityKey: "fire:push", vital: "health" } });
    expect(formatMessage(notice)).toBe("You were defeated by W1 guard's fire push. Your health ran out.");
    expect(formatMessage({ id: "notice.defeated", params: {} })).toBe("You were defeated.");
    expect(formatMessage({ id: "notice.defeated", params: { source: { id: "hero", self: true }, affinityKey: "fire:emit" } })).toBe("You were defeated by your own fire emit.");
  });

  test("an actor the light does not reach gives away nothing", () => {
    const dark = { id: "w1", label: "W1", role: "warden", position: { x: 4, y: 1 }, revealed: 0 };
    expect(find(buildNotices({ player: player(), status: {}, actors: [dark] }), "notice.inSight"))
      .toEqual({ actor: { id: "w1", label: "W1", role: "warden", position: { x: 4, y: 1 } }, distance: 3, revealed: 0, motivations: [] });
  });

  test("the notices are copies: changing one leaves the view alone", () => {
    const view = { player: player(), status: {}, actors: [warden("w1", 3)] };
    find(buildNotices(view), "notice.inSight").actor.position.x = 99;
    expect(view.actors[0].position.x).toBe(3);
  });
});

describe("a live game", () => {
  test("frame() carries the notices of its view; every id is in the catalogue and no param is a sentence", async () => {
    for (const level of loadBundledLevels()) {
      const game = await createGameController({ levels: [level], showHelp: false });
      for (let turn = 0; turn < 12; turn += 1) {
        const { view, notices } = game.frame();
        expect(notices).toEqual(buildNotices(view));
        const said = [...notices, ...view.battleLog.map((row) => row.message)];
        for (const notice of said) {
          expect(MESSAGE_IDS[notice.id]).toBe(notice.id);
          expect(formatMessage(notice)).not.toMatch(/undefined|\[object|NaN/);
          expect(sentences(notice.params)).toEqual([]);
          expect(JSON.parse(JSON.stringify(notice))).toEqual(notice);
        }
        await game.handle(turn % 3 ? { type: INTENT.MOVE, direction: "east" } : { type: INTENT.WAIT });
      }
    }
  });

  test("the battle log gives each line as data, and re-words through the catalogue", async () => {
    const game = await createGameController({ levels: [duel()], showHelp: false });
    await game.command({ kind: "equip_affinity", params: { affinityKey: "fire:push" } });
    await game.command({ kind: "cast_affinity", params: { targetId: "guard" } });
    const rows = game.view().battleLog;
    for (const row of rows) expect(formatMessage(row.message)).toBe(row.text);
    const hit = rows.find((row) => row.event === "cast").message;
    expect(hit).toMatchObject({ id: "log.cast", params: { source: { id: "hero", self: true }, target: { id: "guard" }, affinityKey: "fire:push", struck: true } });
    expect(formatMessage(hit, { "log.cast": ({ target }) => `Touché: ${target.id}` })).toBe("Touché: guard");
  });

  test("panelMessages() has panelModel()'s shape with a message for each text", async () => {
    const game = await createGameController({ levels: [duel()], fog: false, showHelp: false });
    expect(game.panelMessages()).toBeNull();
    const word = (value) => (value?.id && value.params ? formatMessage(value) : Array.isArray(value) ? value.map(word)
      : value && typeof value === "object" ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, word(item)])) : value);
    const seen = [];
    const check = () => {
      expect(word(game.panelMessages())).toEqual(game.panelModel());
      seen.push(game.panelModel().type);
    };
    await game.handle({ type: INTENT.AFFINITIES });
    check();
    await game.handle({ type: INTENT.QUIT });
    await game.command({ kind: "equip_affinity", params: { affinityKey: "fire:push" } });
    for (const type of [INTENT.CAST, INTENT.INSPECT, INTENT.MAP]) {
      await game.handle({ type });
      check();
      await game.handle({ type: INTENT.QUIT });
    }
    expect(seen).toEqual(["affinities", "target", "target", "map"]);
  });
});

describe("battle-log messages", () => {
  const struck = { event: "cast", sourceId: "a", targetId: "b", kind: "fire", expression: "push", struck: true, hit: "solid", reception: "amplified",
    struckVital: "durability", struckCondition: "hurt", condition: "unhurt" };

  test("how a hit landed is told to the caster's side only", () => {
    expect(battleLogMessage(struck).params).toEqual({ source: { id: "a" }, target: { id: "b" }, affinityKey: "fire:push", struck: true });
    expect(battleLogMessage(struck, { showCondition: true }).params).toMatchObject({ hit: "solid", reception: "amplified", condition: "unhurt" });
  });

  test("an event with no words has no message, and an unseen arrival names no one", () => {
    expect(battleLogMessage({ event: "noise" })).toBeNull();
    expect(battleLogLine({ event: "noise" })).toBe("");
    expect(battleLogMessage({ event: "arrive", tick: 3 })).toEqual({ id: "log.arrive", params: {} });
    expect(DEFAULT_MESSAGES["log.arrive"]({})).toBe("Something stirred somewhere in the dungeon.");
  });
});

describe("what a thing looks like after a hit (#1177)", () => {
  const BODY = /unhurt|\bhurt|bloodied|defeat/;

  test("a shrine, a barrier or a pickup is chipped, cracked and about to break; a warden still bleeds", () => {
    const looks = (role, band) => formatMessage({ id: "notice.inSight", params: { actor: { id: "x", label: "X1", role }, motivations: [], condition: { band } } });
    for (const role of ["hazard", "barrier", "resource"]) {
      expect(["unhurt", "hurt", "bloodied", "near_defeat"].map((band) => looks(role, band)))
        .toEqual(["X1 x (looks intact)", "X1 x (looks chipped)", "X1 x (looks cracked)", "X1 x (looks about to break)"]);
    }
    expect(looks("warden", "bloodied")).toBe("X1 x (looks bloodied)");
    expect(looks("warden", "near_defeat")).toBe("X1 x (looks near defeat)");
  });

  test("in play, striking a shrine never uses a body's words, in the log or in sight", async () => {
    const shrine = { category: "hazard", id: "shrine", position: { x: 3, y: 1 }, motivations: ["stationary"],
      vitals: { durability: { current: 20, max: 20, regen: 0 }, mana: { current: 20, max: 20, regen: 0 } }, affinities: [{ kind: "fortify", expression: "emit", stacks: 1, intensity: 1 }] };
    const level = { name: "shrine", ...buildUnifiedLevel({ id: "shrine", tiles: ["#######", "#.....#", "#....E#", "#######"], actors: [
      { category: "delver", id: "hero", position: { x: 1, y: 1 }, motivations: ["user_controlled"], vitals: viableVitals({ health: 40, mana: 400 }),
        affinities: [{ kind: "corrode", expression: "push", stacks: 3, intensity: 1 }] }, shrine] }) };
    const game = await createGameController({ levels: [level], fog: false, showHelp: false });
    await game.command({ kind: "equip_affinity", params: { affinityKey: "corrode:push" } });
    const said = [];
    for (let turn = 0; turn < 8; turn += 1) {
      await game.command({ kind: "cast_affinity", params: { targetId: "shrine" } });
      const { view, notices } = game.frame();
      said.push(...view.battleLog.map((row) => row.text), ...notices.map((notice) => formatMessage(notice)));
    }
    expect(said.some((line) => /struck H1 shrine .*it looks (intact|chipped|cracked|about to break)/.test(line))).toBe(true);
    expect(said.some((line) => /H1 shrine.*\(looks (intact|chipped|cracked|about to break)/.test(line))).toBe(true);
    expect(said.filter((line) => /shrine/.test(line) && BODY.test(line))).toEqual([]);
  });
});

// ## TODO: Test Permutations
// - each departure kind (exited, defeated by a cast, by a field, destroyed) worded and as data
// - an inspection at each reveal level, watched and not
// - a party of three with one defeated and one escaped
// - aim, raise, loot and order panels through panelMessages()
