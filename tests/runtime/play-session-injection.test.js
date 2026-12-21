// #933 (H3): a harness's injection reaches a live game at the next tick boundary, where the
// Moderator applies it and core admits an ordinary actor. The player hears that something arrived,
// sees what only when it is in sight, and a save or replay reproduces it.
import assert from "node:assert/strict";
import { beforeAll, test } from "vitest";

import { authorLevel } from "../../packages/runtime/src/commands/author-level.js";
import { createPlaySession, replayPlaySession } from "../../packages/runtime/src/runner/play-session.js";

const CREATED_AT = "2026-12-21T00:00:00.000Z";
let level;
let keeper;
let freeCell;
beforeAll(async () => {
  const { buildResult } = await authorLevel([
    "--room", "size=medium;count=3",
    "--delver", "count=1;id=hero;motivation=user_controlled",
    "--warden", "count=1;id=keeper;affinity=decay;motivation=stationary;affinities=decay:push:2:1",
    "--budget-tokens", "12000", "--seed", "1", "--run-id", "h3", "--created-at", CREATED_AT,
  ]);
  level = { simConfig: buildResult.simConfig, initialState: buildResult.initialState };
  keeper = level.initialState.actors.find((actor) => actor.id === "keeper-1");
  // A floor cell nobody stands on, far from the player's start.
  const { width, terrain } = level.simConfig.layout.data;
  const taken = new Set(level.initialState.actors.map((actor) => `${actor.position.x},${actor.position.y}`));
  const cells = terrain.map((kind, index) => ({ kind, x: index % width, y: Math.floor(index / width) }))
    .filter((cell) => cell.kind === "floor" && !taken.has(`${cell.x},${cell.y}`));
  freeCell = cells.sort((a, b) => (b.x - b.y) - (a.x - a.y))[0];
});

const play = () => createPlaySession({ ...level, fog: true });
const arrival = (id, position = freeCell) => ({
  op: "add", injectionId: `inj-${id}`, category: "warden",
  actor: { ...structuredClone(keeper), id, position: { x: position.x, y: position.y } },
  movementStamina: level.simConfig.actionCosts.movementStamina["keeper-1"],
});

test("queued between ticks, applied at the next tick boundary as an ordinary actor", async () => {
  const game = await play();
  assert.deepEqual(game.inject(arrival("imp-9")), { tick: 0, queued: true });
  assert.equal(game.debugView().actors.some((actor) => actor.id === "imp-9"), false, "nothing lands before the tick");
  await game.act({ kind: "wait" });
  const imp = game.debugView().actors.find((actor) => actor.id === "imp-9");
  assert.ok(imp, "it arrived");
  assert.equal(imp.role, "warden");
  assert.match(imp.label, /^W\d+$/);
  assert.notEqual(imp.label, game.debugView().actors.find((actor) => actor.id === "keeper-1").label, "a label of its own");
  assert.deepEqual(game.injections(), [{ injectionId: "inj-imp-9", op: "add", actorId: "imp-9", appliedAtTick: 1, status: "applied", category: "warden", position: { x: freeCell.x, y: freeCell.y } }]);
});

test("the player hears an unseen arrival, but not what or where", async () => {
  const game = await play();
  game.inject(arrival("imp-9"));
  await game.act({ kind: "wait" });
  const heard = game.eventsSince(0).filter((event) => event.event === "arrive");
  assert.deepEqual(heard, [{ tick: 1, seq: heard[0].seq, event: "arrive" }]);
  const line = game.view().battleLog.find((row) => row.event === "arrive");
  assert.equal(line.text, "Something stirred somewhere in the dungeon.");
  assert.equal(JSON.stringify(game.view()).includes("imp-9"), false, "no trace of it in the player's view");
});

test("an arrival core refuses changes nothing and says why", async () => {
  const game = await play();
  const hero = level.initialState.actors.find((actor) => actor.id === "hero-1");
  game.inject(arrival("imp-9", hero.position));
  await game.act({ kind: "wait" });
  assert.equal(game.debugView().actors.some((actor) => actor.id === "imp-9"), false);
  assert.equal(game.injections()[0].status, "refused");
  assert.equal(game.injections()[0].reason, "refused_by_core");
});

test("an injected actor can be withdrawn; the level's own cannot", async () => {
  const game = await play();
  game.inject(arrival("imp-9"));
  await game.act({ kind: "wait" });
  game.inject({ op: "remove", actorId: "imp-9", injectionId: "out-1" });
  game.inject({ op: "remove", actorId: "keeper-1", injectionId: "out-2" });
  await game.act({ kind: "wait" });
  const outcomes = game.injections().slice(1);
  assert.deepEqual(outcomes.map((entry) => [entry.actorId, entry.status, entry.reason ?? null]),
    [["imp-9", "applied", null], ["keeper-1", "refused", "not_injected"]]);
  assert.equal(game.debugView().actors.find((actor) => actor.id === "imp-9").exited, true);
  assert.equal(game.debugView().actors.find((actor) => actor.id === "keeper-1").lifecycle, "alive");
});

test("a save replays the injection at the same point, to the same state", async () => {
  const game = await play();
  await game.act({ kind: "wait" });
  game.inject(arrival("imp-9"));
  await game.act({ kind: "wait" });
  await game.act({ kind: "wait" });
  const save = game.save({ meta: { id: "save-1", runId: "h3", createdAt: CREATED_AT } });
  const replayed = await replayPlaySession({ ...level, fog: true, capturedInput: save.capture });
  assert.equal(replayed.stateDigest(), game.stateDigest());
  assert.deepEqual(replayed.injections(), game.injections());
});
