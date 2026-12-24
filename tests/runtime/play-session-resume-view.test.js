// #1008: a resumed game must show what the saved one did. Readings and last-seen markers lived in
// session memory that a replay did not rebuild, and depended on how often the client drew.
import assert from "node:assert/strict";
import { test } from "vitest";
import { createPlaySession, PLAY_DIRECTIONS, replayPlaySession, resumePlaySession } from "../../packages/runtime/src/runner/play-session.js";
import { buildUnifiedLevel, viableVitals } from "../fixtures/ui-ascii/unified-level.mjs";

const TILES = [
  "############",
  "S..........#",
  "#..##..##..#",
  "#..##..##..#",
  "#..........E",
  "#..##..##..#",
  "#..........#",
  "############",
];
const META = { id: "c", runId: "r", createdAt: "2026-11-02T00:00:00.000Z" };
const jsonOf = (value) => JSON.parse(JSON.stringify(value));
const light = { affinities: [{ kind: "light", expression: "emit", stacks: 4, intensity: 1 }] };
const actor = (category, id, x, y, motivations, extra = {}) => ({ category, id, position: { x, y }, motivations,
  vitals: viableVitals({ health: 60, mana: 60, stamina: 30 }), ...extra });
const level = () => buildUnifiedLevel({ id: "resume_view", tiles: TILES, actors: [
  actor("delver", "hero", 1, 4, ["user_controlled"], light),
  actor("delver", "mate", 1, 6, ["user_controlled"]),
  actor("warden", "walker", 5, 4, ["patrolling"]),
  actor("warden", "other", 9, 1, ["patrolling"]),
  actor("hazard", "trap", 5, 6, [], { affinities: [{ kind: "fire", expression: "push", stacks: 1, intensity: 1 }] }),
] });

test("an inspect is kept through a save, with its age", async () => {
  const played = level();
  const session = await createPlaySession({ ...played, fog: true });
  await session.act({ kind: "equip_affinity", params: { affinityKey: "light:emit" } });
  const target = session.view().actors.find((entry) => entry.id === "walker") ?? session.view().hazards[0];
  assert.ok(target, "something is in sight to inspect");
  assert.equal((await session.act({ kind: "inspect", params: { targetId: target.id } })).accepted[0]?.kind, "inspect");
  await session.act({ kind: "wait" });
  const [reading] = session.view().inspections;
  assert.equal(reading.age, 1);
  const save = jsonOf(session.save({ meta: META }));
  assert.deepEqual((await resumePlaySession({ ...played, fog: true, save })).view().inspections, [reading]);

  // Captures made before the change logged the inspect as a wait, and name no seat.
  for (const entry of save.capture.payload.commands) {
    delete entry.seat;
    if (entry.command.kind === "inspect") entry.command = { kind: "wait" };
  }
  const old = await resumePlaySession({ ...played, fog: true, save });
  assert.deepEqual([old.stateDigest(), old.view().inspections], [session.stateDigest(), []]);
});

test("an inspect whose target the replay cannot see still takes its turn", async () => {
  const played = level();
  const session = await createPlaySession({ ...played, fog: false });
  await session.act({ kind: "inspect", params: { targetId: "other" } });
  const capturedInput = jsonOf(session.captureInput({ meta: META }));
  const fogged = await replayPlaySession({ ...played, fog: true, capturedInput });
  assert.deepEqual([fogged.status().tick, fogged.view().inspections], [1, []]);
});

test("a resumed game's view is the saved game's, however often the client drew", async () => {
  let remembered = 0;
  let inspected = 0;
  for (let seed = 1; seed <= 8; seed += 1) {
    let state = seed * 7919;
    const pick = (list) => list[(state = (state * 48271) % 2147483647) % list.length];
    const played = level();
    const session = await createPlaySession({ ...played, fog: true });
    await session.act({ kind: "equip_affinity", params: { affinityKey: "light:emit" } });
    for (let turn = 0; turn < 25; turn += 1) {
      if (pick([true, false])) session.view();
      const step = pick(["move", "move", "move", "wait", "look", "watch", "switch"]);
      if (step === "switch") session.switchTo(pick(["hero", "mate"]));
      else if (step === "move") await session.act({ kind: "move", params: { direction: pick(PLAY_DIRECTIONS) } });
      else if (step === "wait") await session.act({ kind: "wait" });
      else await session.act({ kind: step === "look" ? "inspect" : "watch", params: { targetId: pick(["walker", "other", "trap"]) } });
    }
    const resumed = await resumePlaySession({ ...played, fog: true, save: jsonOf(session.save({ meta: META })) });
    for (const seat of ["hero", "mate"]) {
      session.switchTo(seat);
      resumed.switchTo(seat);
      const view = session.view();
      remembered += view.lastSeen.length;
      inspected += view.inspections.length;
      assert.deepEqual(resumed.view(), view, `seed ${seed}, ${seat}`);
    }
  }
  assert.ok(remembered > 0 && inspected > 0, `the games must cover both (${remembered} last seen, ${inspected} inspected)`);
});

// ## TODO: Test Permutations
// - a game with injected actors
