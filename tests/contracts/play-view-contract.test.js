/**
 * #822 — the play view contract pins `session.view()`: every key a live view carries is listed
 * (public), and every required key is present, for the view, the player, an actor and the status.
 */
"use strict";

const assert = require("node:assert/strict");

const { buildUnifiedLevel, viableVitals } = require("../fixtures/ui-ascii/unified-level.mjs");

async function liveView() {
  const { createPlaySession } = require("../../packages/runtime/src/runner/play-session.js");
  const level = buildUnifiedLevel({
    id: "contract_level",
    tiles: ["#####", "S...#", "#.E.#", "#####"],
    actors: [
      { category: "delver", id: "p", position: { x: 1, y: 1 }, vitals: viableVitals(), motivations: ["user_controlled"] },
      { category: "warden", id: "w", position: { x: 3, y: 1 }, vitals: viableVitals(), motivations: ["defending"] },
      { category: "hazard", id: "h", position: { x: 2, y: 1 }, vitals: { durability: { current: 5, max: 5, regen: 0 } }, motivations: ["stationary"],
        affinities: [{ kind: "growth", expression: "emit", stacks: 1 }] },
    ],
  });
  const session = await createPlaySession({ simConfig: level.simConfig, initialState: level.initialState, playerId: "p" });
  return session.view();
}

function pin(contract, value, where) {
  const listed = new Set([...contract.required, ...contract.optional]);
  const keys = Object.keys(value);
  assert.deepEqual(keys.filter((key) => !listed.has(key)), [], `${where}: keys the contract does not list`);
  assert.deepEqual(contract.required.filter((key) => !keys.includes(key)), [], `${where}: required keys missing`);
}

test("a live view carries exactly the fields the contract lists", async () => {
  const contracts = await import("../../packages/runtime/src/contracts/play-view.js");
  const view = await liveView();
  assert.equal(contracts.PLAY_VIEW_VERSION, 1);
  pin(contracts.PLAY_VIEW_FIELDS, view, "view()");
  pin(contracts.PLAY_VIEW_PLAYER_FIELDS, view.player, "view().player");
  assert.ok(view.actors.length > 0, "the fixture shows a warden");
  for (const actor of view.actors) pin(contracts.PLAY_VIEW_ACTOR_FIELDS, actor, `view().actors[${actor.id}]`);
  assert.ok(view.hazards.length > 0, "the fixture shows a hazard");
  for (const hazard of view.hazards) {
    pin(contracts.PLAY_VIEW_ACTOR_FIELDS, hazard, `view().hazards[${hazard.id}]`);
    assert.equal(typeof hazard.restores, "boolean");
  }
  pin(contracts.PLAY_VIEW_STATUS_FIELDS, view.status, "view().status");
});

test("a required field is never also optional", async () => {
  const contracts = await import("../../packages/runtime/src/contracts/play-view.js");
  for (const contract of [contracts.PLAY_VIEW_FIELDS, contracts.PLAY_VIEW_PLAYER_FIELDS, contracts.PLAY_VIEW_ACTOR_FIELDS, contracts.PLAY_VIEW_STATUS_FIELDS]) {
    assert.deepEqual(contract.required.filter((key) => contract.optional.includes(key)), []);
  }
});

// ## TODO: Test Permutations
// - a view after the player has exited (player is null) and a view with fog on
