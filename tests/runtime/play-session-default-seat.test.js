// #951: a barrier, hazard or resource is never seated as the player.
const assert = require("node:assert/strict");

const load = () => import("../../packages/runtime/src/runner/play-session.js");
const level = (entries) => ({
  actors: entries.map(([id, , motivations = []]) => ({ id, motivations })),
  presentation: Object.fromEntries(entries.map(([id, category]) => [id, { category }])),
});

test("with no delver, the seat goes to a warden, not to a barrier that sorts first", async () => {
  const { defaultPlayerActorId } = await load();
  assert.equal(defaultPlayerActorId(level([["barrier_1", "barrier"], ["hazard_1", "hazard"], ["warden_1", "warden"]])), "warden_1");
});

test("a level holding only furniture has no seat", async () => {
  const { defaultPlayerActorId } = await load();
  assert.equal(defaultPlayerActorId(level([["barrier_1", "barrier"], ["resource_1", "resource"]])), undefined);
});

// ## TODO: Test Permutations
