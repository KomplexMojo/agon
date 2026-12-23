// #925: the facts a finished run's outcome is judged from, read off its frames.
import assert from "node:assert/strict";
import { test } from "vitest";
import { runOutcomeFromFrames } from "../../packages/runtime/src/runner/objective-facts.js";

const actor = (id, lifecycle, holdings) => ({ id, lifecycle, ...(holdings ? { holdings } : {}) });
const frame = (tick, actors, acceptedActions = []) => ({ tick, acceptedActions, emittedSnapshot: { view: { registry: { actors } } } });
const objective = (kind, params) => ({ objectives: [{ id: kind, kind, params, required: true }] });
const outcome = (tickFrames, { simConfig = {}, actors = [actor("seat"), actor("foe")] } = {}) => runOutcomeFromFrames({
  simConfig, initialState: { actors }, tickFrames, seatId: "seat", partyIds: ["seat"], roles: { foe: "warden" },
});

test("the seat leaving wins, dated at the tick it left", () => {
  const frames = [frame(1, [actor("seat", "alive")]), frame(2, [actor("seat", "exited")]), frame(3, [actor("seat", "exited")])];
  assert.deepEqual(outcome(frames), { status: "won", tick: 2 });
});

test("the seat's defeat loses", () => {
  assert.deepEqual(outcome([frame(1, [actor("seat", "defeated")]), frame(2, [actor("seat", "defeated")])]), { status: "lost", tick: 1 });
});

test("an undecided run is dated at its last tick, and frames without a snapshot are skipped", () => {
  assert.deepEqual(outcome([{ tick: 0 }, frame(1, [actor("seat", "alive")]), { tick: 1 }, frame(2, [actor("seat", "alive")]), { tick: 2 }]), { status: "playing", tick: 2 });
  assert.deepEqual(outcome([{ tick: 0 }]), { status: "playing", tick: 0 });
});

test("a win the seat then loses its life after stands as the Moderator judges it at the end", () => {
  const frames = [frame(1, [actor("seat", "alive"), actor("foe", "defeated")]), frame(2, [actor("seat", "defeated"), actor("foe", "defeated")])];
  assert.deepEqual(outcome(frames.slice(0, 1), { simConfig: objective("defeat", { role: "warden" }) }), { status: "won", tick: 1 });
  assert.deepEqual(outcome(frames, { simConfig: objective("defeat", { role: "warden" }) }), { status: "lost", tick: 2 });
});

test("only the party's takes count toward collect", () => {
  const take = (actorId) => ({ kind: "take", actorId, params: { targetId: "chest", holdingId: "vital:1" } });
  const actors = [actor("seat", "alive"), actor("foe", "alive"), actor("chest", "alive", [{ id: "vital:1", kind: "vital" }])];
  const simConfig = objective("collect", { count: 1, holdingKind: "vital" });
  assert.equal(outcome([frame(1, actors, [take("foe")])], { simConfig }).status, "playing");
  assert.deepEqual(outcome([frame(1, actors, [take("foe")]), frame(2, actors, [take("seat")])], { simConfig }), { status: "won", tick: 2 });
});

test("an actor already defeated when the level began is not this run's defeat", () => {
  const actors = [actor("seat"), actor("foe", "defeated")];
  const simConfig = objective("defeat", { role: "warden" });
  assert.equal(outcome([frame(1, [actor("seat", "alive"), actor("foe", "defeated")])], { simConfig, actors }).status, "playing");
});

// ## TODO: Test Permutations
// - survive, escort and within are dated at the tick they are decided
// - a level with no seat (no playable actor) stays playing
