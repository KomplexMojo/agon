/**
 * #680 — one tick that commands several `ai_controlled` actors. An AI driving a dungeon side
 * (wardens, hazards) used to command one, switch, then command the next, advancing the world
 * each time. `actTick({ actorId: command })` runs a single tick; actors left out play their own
 * motivations; anyone not `ai_controlled` is refused (`not_playable`) while the rest still run.
 */
const assert = require("node:assert/strict");
const { PLAY_DIRECTIONS, createPlaySession, replayPlaySession, resumePlaySession } = require("../../packages/runtime/src/runner/play-session.js");
const { buildUnifiedLevel, viableVitals } = require("../fixtures/ui-ascii/unified-level.mjs");

const ROOM = ["###########", "S.........#", "#.........#", "#.........E", "###########"];
const actor = (category, id, position, motivations) => ({ category, id, position, vitals: viableVitals(), motivations });
const level = () => buildUnifiedLevel({ id: "tick_room", tiles: ROOM, actors: [
  actor("delver", "hero", { x: 1, y: 1 }, ["user_controlled"]),
  actor("warden", "guard", { x: 8, y: 1 }, ["ai_controlled"]),
  actor("warden", "sentry", { x: 8, y: 3 }, ["ai_controlled"]),
  actor("warden", "idler", { x: 5, y: 2 }, ["stationary"]),
] });
const where = (session, id) => session.view().actors.find((entry) => entry.id === id)?.position
  ?? session.view().aiControlled.find((entry) => entry.id === id)?.position;

test("two ai_controlled actors act in one tick, by id and by label", async () => {
  const session = await createPlaySession(level());
  const before = session.status().tick;
  const labels = new Map(session.view().aiControlled.map((entry) => [entry.id, entry.label]));
  const result = await session.actTick({ guard: { kind: "move", params: { direction: "west" } }, [labels.get("sentry")]: { kind: "move", params: { direction: "west" } } });
  assert.equal(result.tick, before + 1, "one tick for both");
  assert.deepEqual(result.rejected, []);
  assert.deepEqual(result.accepted.map((entry) => entry.actorId).sort(), ["guard", "sentry"]);
  assert.deepEqual(where(session, "guard"), { x: 7, y: 1 });
  assert.deepEqual(where(session, "sentry"), { x: 7, y: 3 });
});

test("an actor left out plays its own motivations; the seat does not move", async () => {
  const session = await createPlaySession(level());
  await session.actTick({ guard: { kind: "move", params: { direction: "west" } } });
  assert.deepEqual(where(session, "sentry"), { x: 8, y: 3 }, "sentry has no command and does not act");
  assert.deepEqual(session.view().player.position, { x: 1, y: 1 });
});

test("a non-ai_controlled actor is refused with not_playable; the others still run", async () => {
  const session = await createPlaySession(level());
  const before = session.status().tick;
  const result = await session.actTick({
    guard: { kind: "move", params: { direction: "west" } },
    hero: { kind: "move", params: { direction: "east" } },
    idler: { kind: "move", params: { direction: "east" } },
    ghost: { kind: "wait" },
  });
  assert.equal(result.tick, before + 1);
  assert.deepEqual(result.accepted.map((entry) => entry.actorId), ["guard"]);
  const reasons = Object.fromEntries(result.rejected.map((entry) => [entry.actorId, entry.reason]));
  assert.deepEqual(reasons, { hero: "not_playable", idler: "not_playable", ghost: "unknown_actor" });
  assert.deepEqual(session.view().player.position, { x: 1, y: 1 }, "the player's party was not commanded");
});

test("no valid entry runs no tick; commands that need a tick of their own are refused", async () => {
  const session = await createPlaySession(level());
  const before = session.status().tick;
  const result = await session.actTick({ hero: { kind: "wait" }, guard: { kind: "advance" }, sentry: { kind: "inspect", params: { targetId: "hero" } } });
  assert.equal(result.tick, before);
  assert.equal(session.status().tick, before);
  assert.deepEqual(result.rejected.map((entry) => entry.reason).sort(), ["not_playable", "single_actor_only", "single_actor_only"]);
  await assert.rejects(() => session.actTick({}), /at least one entry/);
});

test("the shared tick is logged and replays to the same game", async () => {
  const first = level();
  const session = await createPlaySession(first);
  await session.actTick({ guard: { kind: "move", params: { direction: "west" } }, sentry: { kind: "move", params: { direction: "north" } } });
  await session.act({ kind: "wait" });
  await session.actTick({ guard: { kind: "move", params: { direction: "west" } } });
  const capture = session.captureInput({ meta: { id: "c", runId: "r", createdAt: "2026-11-02T00:00:00.000Z" } });
  assert.ok(capture.payload.commands.some((entry) => entry.actorCommands), "the tick is in the log");
  const replayed = await replayPlaySession({ simConfig: first.simConfig, initialState: first.initialState, capturedInput: capture });
  assert.deepEqual(where(replayed, "guard"), where(session, "guard"));
  assert.deepEqual(where(replayed, "sentry"), where(session, "sentry"));
  assert.equal(replayed.status().tick, session.status().tick);
});

// #1023: the seated actor waits out a shared tick and the rest of the party plays on, so a replay
// that does not know who was seated moves the wrong member.
const META = { id: "c", runId: "r", createdAt: "2026-11-02T00:00:00.000Z" };
const partyLevel = () => buildUnifiedLevel({ id: "tick_party", tiles: ROOM, actors: [
  actor("delver", "hero", { x: 2, y: 1 }, ["user_controlled", "exploring"]),
  actor("delver", "mate", { x: 2, y: 3 }, ["user_controlled", "exploring"]),
  actor("warden", "guard", { x: 8, y: 1 }, ["ai_controlled"]),
] });
const jsonOf = (value) => JSON.parse(JSON.stringify(value));

test("a tick after a seat change replays with the same actor seated", async () => {
  const played = partyLevel();
  const session = await createPlaySession(played);
  session.switchTo("mate");
  for (let turn = 0; turn < 3; turn += 1) {
    await session.actTick({ guard: { kind: "wait" } });
    assert.deepEqual(session.view().player.position, { x: 2, y: 3 }, "the seated actor waits");
  }
  assert.notDeepEqual(session.view().party.find((entry) => entry.id === "hero").position, { x: 2, y: 1 }, "the other member plays on");
  session.switchTo("hero");
  const resumed = await resumePlaySession({ ...played, save: jsonOf(session.save({ meta: META })) });
  assert.equal(resumed.stateDigest(), session.stateDigest());
  assert.equal(resumed.view().player.id, "hero", "the replay ends on the seat the game was saved with");
});

test("a log from before the seat was recorded still replays", async () => {
  const played = partyLevel();
  const session = await createPlaySession(played);
  await session.actTick({ guard: { kind: "wait" } });
  const save = jsonOf(session.save({ meta: META }));
  for (const entry of save.capture.payload.commands) delete entry.seat;
  assert.equal((await resumePlaySession({ ...played, save })).stateDigest(), session.stateDigest());
});

test("any mix of seat changes, acts, orders, advances and shared ticks resumes to the same state", async () => {
  for (let seed = 1; seed <= 6; seed += 1) {
    let state = seed * 7919;
    const pick = (list) => list[(state = (state * 48271) % 2147483647) % list.length];
    const played = partyLevel();
    const session = await createPlaySession(played);
    const did = [];
    for (let turn = 0; turn < 14; turn += 1) {
      const step = pick(["switch", "act", "order", "advance", "tick", "tick"]);
      did.push(step);
      const move = { kind: "move", params: { direction: pick(PLAY_DIRECTIONS) } };
      if (step === "switch") session.switchTo(pick(["hero", "mate"]));
      else if (step === "act") await session.act(move);
      else if (step === "order") await session.order(pick(["hero", "mate"]), { goals: [{ kind: "reach", place: "exit" }] });
      else if (step === "advance") await session.advance({ ticks: 2 });
      else await session.actTick({ guard: move });
    }
    const resumed = await resumePlaySession({ ...played, save: jsonOf(session.save({ meta: META })) });
    assert.equal(resumed.stateDigest(), session.stateDigest(), `seed ${seed}: ${did.join(", ")}`);
  }
});

// ## TODO: Test Permutations
// - a hazard (non-moving role) commanded to cast
// - a defeated or exited ai_controlled actor in the map
// - a cast target given as a label
