// #932 (H2): the Annotator shapes what a harness may read at each knowledge level from the play
// view the engine already built for that seat, and summarises play into the director's signals.
import assert from "node:assert/strict";
import { test } from "vitest";

import {
  directorSignals,
  foldDirectorSignals,
  projectDirectorView,
  projectSeatView,
} from "../../../packages/runtime/src/personas/annotator/controller.js";

const playerView = () => ({
  tick: 4,
  rows: ["#.#"],
  sight: ["vvv"],
  legend: {},
  status: { tick: 4, outcome: "playing" },
  player: { id: "hero-1", vitals: [{ key: "health", current: 3, max: 10 }, { key: "mana", current: 10, max: 10 }] },
  actors: [{ id: "imp-1", position: { x: 2, y: 0 } }],
  party: [{ id: "hero-1" }, { id: "ally-1" }],
  aiControlled: [{ id: "keeper-1", position: { x: 9, y: 9 } }],
  orders: [{ id: "ally-1" }, { id: "keeper-1" }],
  orderable: [{ id: "ally-1" }, { id: "keeper-1" }],
  battleLog: [],
  rooms: [],
  wallMasks: [[0]],
});

test("director: the player's view, without the dungeon side it may seat or order", () => {
  const view = projectDirectorView(playerView());
  assert.equal(view.aiControlled, undefined);
  assert.deepEqual(view.orders.map((row) => row.id), ["ally-1"]);
  assert.deepEqual(view.orderable.map((row) => row.id), ["ally-1"]);
  assert.deepEqual(view.party.map((row) => row.id), ["hero-1", "ally-1"]);
  assert.equal(view.wallMasks, undefined, "drawing-only data is left out");
});

test("seat: the seat's own sight only, none of the player's side", () => {
  const view = projectSeatView({ ...playerView(), player: { id: "keeper-1" } });
  assert.equal(view.player.id, "keeper-1");
  assert.deepEqual(view.actors.map((actor) => actor.id), ["imp-1"]);
  for (const key of ["party", "aiControlled", "orders", "orderable", "battleLog", "rooms", "status"]) assert.equal(view[key], undefined, key);
});

test("signals fold from the player's events: kills, losses, and the tick of its last step", () => {
  const party = ["hero-1", "ally-1"];
  let state = foldDirectorSignals(undefined, { events: [], playerId: "hero-1", partyIds: party });
  assert.deepEqual(state, { lastStepTick: 0, kills: 0, losses: 0 });
  state = foldDirectorSignals(state, {
    playerId: "hero-1",
    partyIds: party,
    events: [
      { tick: 1, seq: 1, event: "move", sourceId: "hero-1", to: { x: 1, y: 1 } },
      { tick: 2, seq: 2, event: "move", sourceId: "imp-1", to: { x: 2, y: 2 } },
      { tick: 2, seq: 3, event: "defeat", targetId: "imp-1" },
      { tick: 3, seq: 4, event: "defeat", targetId: "ally-1" },
    ],
  });
  assert.deepEqual(state, { lastStepTick: 1, kills: 1, losses: 1 });
});

test("signals read the player's vitals as condition bands, never numbers", () => {
  const signals = directorSignals({ lastStepTick: 1, kills: 2, losses: 0 }, playerView());
  assert.deepEqual(signals, { turns: 4, vitals: { health: "bloodied", mana: "unhurt" }, kills: 2, losses: 0, stuckTicks: 3 });
});
