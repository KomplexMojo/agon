// #893 item 3 (Darren, 2026-12-23): a level won without leaving it is over. `advance` stops there and the
// game controller ends the level, as both already do on an exit or a defeat.
import { describe, expect, test } from "vitest";
import { createPlaySession, replayPlaySession } from "../../packages/runtime/src/runner/play-session.js";
import { createGameController } from "../../packages/runtime/src/controls/game-controller.js";
import { listLegalPlayCommands } from "../../packages/runtime/src/runner/legal-commands.js";
import { createGame } from "../../packages/ui-ascii/src/game.js";
import { realtimeBeat } from "../../packages/ui-ascii/src/realtime.js";
import { buildUnifiedLevel, viableVitals } from "../fixtures/ui-ascii/unified-level.mjs";

const SURVIVE = [{ id: "hold", kind: "survive", params: { ticks: 3 }, required: true }];
const hero = (id, x) => ({ category: "delver", id, position: { x, y: 1 }, vitals: viableVitals(), motivations: ["user_controlled"] });

function level(objectives, actors = [hero("hero", 1)], tiles = ["########", "S......#", "#......E", "########"]) {
  const built = buildUnifiedLevel({ id: "won", tiles, actors });
  return { name: "won", simConfig: { ...built.simConfig, ...(objectives ? { objectives } : {}) }, initialState: built.initialState };
}
const waits = async (game, count) => { for (let i = 0; i < count; i += 1) await game.handle({ type: "wait" }); };

describe("the session", () => {
  test("advance stops on the tick the level is won, and runs no tick after it", async () => {
    const session = await createPlaySession(level(SURVIVE));
    expect(session.status().endedBy).toBeNull();
    expect(await session.advance({ ticks: 10 })).toMatchObject({ ticks: 3, stoppedBy: "won", status: { outcome: "won", exited: false, endedBy: "won" } });
    expect(await session.advance({ ticks: 5 })).toMatchObject({ ticks: 0, stoppedBy: "won", tick: 3 });
  });

  test("a win on the last tick asked for is reported as the reason", async () => {
    expect(await (await createPlaySession(level(SURVIVE))).advance({ ticks: 3 })).toMatchObject({ ticks: 3, stoppedBy: "won" });
  });

  test("a run recorded before this rule, with ticks after the win, still replays", async () => {
    const built = level(SURVIVE);
    const session = await createPlaySession(built);
    await session.advance({ ticks: 3 });
    const capture = session.captureInput({ meta: { id: "old", runId: "old", createdAt: "2026-12-01T00:00:00.000Z" } });
    capture.payload.commands.push({ tick: 4, actorId: "hero", auto: true }, { tick: 5, actorId: "hero", command: { kind: "wait" } });
    expect((await replayPlaySession({ ...built, capturedInput: capture })).status().tick).toBe(5);
  });

  test("a party plays on after the level's player leaves: that win does not end it for the others", async () => {
    const session = await createPlaySession(level(null, [hero("a", 6), hero("b", 1)]));
    await session.act({ kind: "move", params: { direction: "southeast" } });
    for (let i = 0; i < 3 && !session.status().exited; i += 1) await session.act({ kind: "wait" });
    expect(session.status()).toMatchObject({ exited: true, outcome: "won", endedBy: "exited" });
    session.switchTo("b");
    expect(session.status()).toMatchObject({ exited: false, outcome: "won", endedBy: null });
    expect(await session.advance({ ticks: 2 })).toMatchObject({ ticks: 2, stoppedBy: "ticks" });
  });
});

describe("the game controller", () => {
  test("a won level says so, takes no more turns and moves on to the next", async () => {
    const game = await createGameController({ levels: [level(SURVIVE), { ...level(), name: "two" }] });
    await game.handle({ type: "next_level" });
    expect(game.state().levelIndex, "not before it is won").toBe(0);
    await waits(game, 3);
    expect(game.frame().messageData.at(-1)).toEqual({ id: "level.won", params: {} });
    await game.handle({ type: "move", direction: "east" });
    expect(game.state()).toMatchObject({ turns: 3, status: { tick: 3 } });
    expect(listLegalPlayCommands(game.view())).toEqual([]);
    await game.handle({ type: "next_level" });
    expect(game.state()).toMatchObject({ levelIndex: 1, levelName: "two" });
  });

  test("a win on the turn an order or a shared tick takes is announced too", async () => {
    const party = [hero("hero", 1), hero("pal", 3)];
    const ordered = await createGameController({ levels: [level(SURVIVE, party)] });
    await waits(ordered, 2);
    await ordered.command({ kind: "order", actorId: "pal", strategy: { goals: [{ kind: "survive" }] } });
    expect(ordered.frame().messageData.map(({ id }) => id)).toEqual(["order.taken", "level.won"]);

    const warden = { ...hero("guard", 6), category: "warden", motivations: ["ai_controlled"] };
    const ticked = await createGameController({ levels: [level(SURVIVE, [hero("hero", 1), warden])] });
    await waits(ticked, 2);
    await ticked.command({ kind: "tick", actorCommands: { guard: { kind: "wait" } } });
    expect(ticked.frame().messageData.map(({ id }) => id)).toEqual(["level.won"]);
    expect(await ticked.command({ kind: "tick", actorCommands: { guard: { kind: "wait" } } })).toMatchObject({ rejected: [{ actorId: "guard", reason: "won" }], status: { tick: 3 } });
  });

  test("a structured command on a won level is refused with the reason, and runs no turn", async () => {
    const game = await createGameController({ levels: [level(SURVIVE, [hero("hero", 1), hero("pal", 3)])] });
    await game.command({ kind: "advance", ticks: 9 });
    expect((await game.command({ kind: "wait" })).rejected).toEqual([{ kind: "wait", reason: "won" }]);
    expect((await game.command({ kind: "wait", actorId: "pal" })).rejected).toEqual([{ kind: "wait", reason: "won" }]);
    expect(await game.command({ kind: "order", actorId: "pal", strategy: { goals: [{ kind: "survive" }] } })).toMatchObject({ ok: false, reason: "won" });
    expect(game.state().status.tick).toBe(3);
  });

  test("with carry on, the character that won arrives in the next level", async () => {
    const game = await createGameController({ carry: true, levels: [level(SURVIVE), { ...level(), name: "two" }] });
    await waits(game, 3);
    await game.handle({ type: "next_level" });
    expect(game.state().levelIndex).toBe(1);
    expect(game.arrivingCharacter()).toMatchObject({ schema: "agon/CharacterState" });
  });
});

describe("the terminal", () => {
  test("it says the level is won and which key goes on; real time stops", async () => {
    const game = await createGame({ levels: [level(SURVIVE)], showHelp: false });
    await waits(game, 3);
    expect(game.screen()).toMatch(/You won the level! Press Enter for the next level, r to replay, q to quit\./);
    await game.handle({ type: "help" });
    expect(game.screen(), "still there once the message is gone").toMatch(/You won the level! Press Enter/);
    expect(await realtimeBeat(game)).toBe(false);
  });
});

// ## TODO: Test Permutations
// - a level won by defeating every warden says so on the turn the last one falls
// - a win and a defeat on the same tick is a defeat
