// #932 (H2): a harness observes at the knowledge level chosen when its session opens, and the
// engine, not the prompt, holds it there. `designer` sees the whole level (#500), `director` what
// the player has seen plus play signals, `seat:<actor>` one actor's fogged view (#681). Nothing at a
// level reads above it (#497).
import assert from "node:assert/strict";
import { beforeAll, test } from "vitest";

import { authorLevel } from "../../packages/runtime/src/commands/author-level.js";
import { createHarnessSession } from "../../packages/runtime/src/runner/harness-session.js";
import { createPlaySession } from "../../packages/runtime/src/runner/play-session.js";
import { HARNESS_KNOWLEDGE_LEVELS, parseHarnessKnowledgeLevel } from "../../packages/runtime/src/contracts/harness.js";

const CREATED_AT = "2026-12-21T00:00:00.000Z";
const author = async () => ({ ok: false, errors: ["no authoring in these tests"] });

// Three rooms: the player's delver, a dungeon-side warden a seat can take (ai_controlled), and an
// autonomous warden nobody can seat. At seed 1 neither warden is in the player's sight at the start.
let level;
beforeAll(async () => {
  const { buildResult } = await authorLevel([
    "--room", "size=medium;count=3",
    "--delver", "count=1;id=hero;motivation=user_controlled",
    "--warden", "count=1;id=keeper;affinity=decay;motivation=ai_controlled+exploring;affinities=decay:push:2:1",
    "--warden", "count=1;id=guard;affinity=decay;motivation=exploring;affinities=decay:push:2:1",
    "--budget-tokens", "12000", "--seed", "1", "--run-id", "h2", "--created-at", CREATED_AT,
  ]);
  level = { simConfig: buildResult.simConfig, initialState: buildResult.initialState };
});

const play = (options = {}) => createPlaySession({ ...level, fog: true, ...options });
const open = (options) => createHarnessSession({ author, runId: "h2", createdAt: CREATED_AT, ...options });
const mentions = (value, id) => JSON.stringify(value).includes(id);

test("the knowledge levels, and how a level is written", () => {
  assert.deepEqual([...HARNESS_KNOWLEDGE_LEVELS], ["designer", "director", "seat"]);
  assert.deepEqual(parseHarnessKnowledgeLevel("designer"), { level: "designer" });
  assert.deepEqual(parseHarnessKnowledgeLevel("director"), { level: "director" });
  assert.deepEqual(parseHarnessKnowledgeLevel("seat:keeper-1"), { level: "seat", actorId: "keeper-1" });
  for (const bad of ["", "seat", "seat:", "player", "Designer", null, 3]) {
    assert.throws(() => parseHarnessKnowledgeLevel(bad), /knowledge level/);
  }
});

test("without a live game every level but designer is refused, and so is a game without fog", async () => {
  assert.throws(() => open({ knowledgeLevel: "director" }), /live game/);
  assert.throws(() => open({ knowledgeLevel: "seat:keeper-1" }), /live game/);
  const unfogged = await play({ fog: false });
  assert.throws(() => open({ knowledgeLevel: "director", play: unfogged }), /fog/);
  assert.throws(() => open({ knowledgeLevel: "seat:keeper-1", play: unfogged }), /fog/);
  // The designer sees everything anyway, so fog does not matter to it.
  assert.equal(open({ knowledgeLevel: "designer", play: unfogged }).knowledgeLevel, "designer");
});

test("a seat is only an actor the game can seat", async () => {
  const game = await play();
  assert.throws(() => open({ knowledgeLevel: "seat:nobody", play: game }), /not an actor/);
  assert.throws(() => open({ knowledgeLevel: "seat:guard-1", play: game }), /cannot be seated/);
  // A label names the same actor; the level is written with its id.
  const keeperLabel = game.debugView().actors.find((actor) => actor.id === "keeper-1").label;
  assert.equal(open({ knowledgeLevel: `seat:${keeperLabel}`, play: game }).knowledgeLevel, "seat:keeper-1");
});

test("designer sees the whole level: every actor, in full, wherever it is", async () => {
  const game = await play();
  const observation = open({ knowledgeLevel: "designer", play: game }).observe();
  assert.equal(observation.knowledgeLevel, "designer");
  const ids = observation.game.view.actors.map((actor) => actor.id);
  for (const id of ["hero-1", "keeper-1", "guard-1"]) assert.ok(ids.includes(id), `designer sees ${id}`);
  assert.ok(observation.game.view.actors.find((actor) => actor.id === "keeper-1").vitals, "with its vitals");
});

test("director sees what the player has seen and nothing the player has not", async () => {
  const game = await play();
  // The player cannot see either warden yet: the director must not learn of them at all.
  const seen = game.view().actors.map((actor) => actor.id);
  assert.ok(!seen.includes("keeper-1") && !seen.includes("guard-1"), "premise: both wardens are out of the player's sight");
  const observation = open({ knowledgeLevel: "director", play: game }).observe();
  assert.equal(observation.knowledgeLevel, "director");
  assert.equal(observation.game.view.player.id, "hero-1");
  assert.equal(mentions(observation, "keeper-1"), false, "no trace of the unseen dungeon-side warden");
  assert.equal(mentions(observation, "guard-1"), false, "no trace of the unseen warden");
  assert.equal(observation.game.view.aiControlled, undefined);
});

test("director gets the play signals: turns, the player's vital bands, kills, losses, ticks without a step", async () => {
  const game = await play();
  const session = open({ knowledgeLevel: "director", play: game });
  const first = session.observe().game.signals;
  assert.equal(first.turns, 0);
  assert.equal(first.kills, 0);
  assert.equal(first.losses, 0);
  assert.equal(first.vitals.health, "unhurt");
  assert.equal(first.stuckTicks, 0);
  await game.act({ kind: "move", params: { direction: "north" } });
  await game.act({ kind: "wait" });
  await game.act({ kind: "wait" });
  const later = session.observe().game.signals;
  assert.equal(later.turns, 3);
  assert.equal(later.stuckTicks, 2, "two ticks since the player last stepped");
  // Bands are words; the director never gets a number for a vital.
  for (const band of Object.values(later.vitals)) assert.equal(typeof band, "string");
});

test("seat:<actor> sees only that actor's fogged view, never the player's side of the game", async () => {
  const game = await play();
  await game.act({ kind: "move", params: { direction: "north" } });
  const observation = open({ knowledgeLevel: "seat:keeper-1", play: game }).observe();
  const view = observation.game.view;
  assert.equal(view.player.id, "keeper-1");
  // Every actor it is shown stands on a cell it sees right now.
  for (const actor of view.actors) assert.equal(view.sight[actor.position.y][actor.position.x], "v", `${actor.id} is in sight`);
  // The player's party list, rooms notebook, battle log and objectives are the player's, not the seat's.
  for (const key of ["party", "rooms", "battleLog", "departures", "aiControlled", "orderable", "status"]) {
    assert.equal(view[key], undefined, `no ${key}`);
  }
  assert.equal(mentions(observation, "guard-1"), view.actors.some((actor) => actor.id === "guard-1"), "the guard only when in sight");
});

test("observing never moves the player's seat", async () => {
  const game = await play();
  open({ knowledgeLevel: "seat:keeper-1", play: game }).observe();
  assert.equal(game.activeActorId(), "hero-1");
  open({ knowledgeLevel: "director", play: game }).observe();
  assert.equal(game.activeActorId(), "hero-1");
});

test("game events since the last look, each reported once", async () => {
  const game = await play();
  const session = open({ knowledgeLevel: "director", play: game });
  assert.deepEqual(session.observe().game.events, []);
  await game.act({ kind: "move", params: { direction: "north" } });
  const events = session.observe().game.events;
  assert.ok(events.some((event) => event.event === "move" && event.sourceId === "hero-1"), "the player's step");
  assert.deepEqual(session.observe().game.events, []);
});

test("observe reports the budget, and a design-time session has no game", () => {
  const observation = open().observe();
  assert.deepEqual(observation.budget, { granted: null, spent: null, remaining: null });
  assert.equal("game" in observation, false);
});

test("the level is chosen once: written in the save, kept on resume, never changed after", async () => {
  const game = await play();
  const session = open({ knowledgeLevel: "director", play: game });
  session.observe();
  const saved = session.save();
  assert.equal(saved.knowledgeLevel, "director");
  const resumed = createHarnessSession({ author, from: saved, play: game });
  assert.equal(resumed.knowledgeLevel, "director");
  assert.throws(() => createHarnessSession({ author, from: saved, play: game, knowledgeLevel: "designer" }), /chosen when the session opened/);
});
