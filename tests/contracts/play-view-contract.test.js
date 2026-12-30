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

const ROOM = ["#########", "S.......#", "#.......#", "#.......#", "#.......E", "#########"];
const LIGHT = { affinities: [{ kind: "light", expression: "emit", stacks: 2, intensity: 1 }], activeAffinityKey: "light:emit" };
const FIRE = { affinities: [{ kind: "fire", expression: "push", stacks: 3, intensity: 1 }], activeAffinityKey: "fire:push" };
const BOOST = { holdings: [{ id: "boost", kind: "vital", permanenceMode: "consumable", vitals: [{ key: "health", delta: 5 }], claimedBy: null }] };
const actor = (category, id, x, y, extra = {}) => ({ category, id, position: { x, y }, vitals: viableVitals(), motivations: ["stationary"], ...extra });

/**
 * Views that between them carry every field an actor, a trap or the player can have (#1031): a priced
 * level with a pickup, a minion, a torch and traps out of mana; the same seen from the minion's seat
 * once its leader cannot pay; and a fogged one with a warden in the dark.
 */
async function variedViews() {
  const { createPlaySession } = require("../../packages/runtime/src/runner/play-session.js");
  const hero = (extra = {}) => actor("delver", "hero", 1, 1, { motivations: ["user_controlled"], ...extra });
  const pal = actor("delver", "pal", 1, 3, { motivations: ["stationary", "friendly"], leader: "hero" });
  const drained = (id, x, y, mana) => actor("hazard", id, x, y, { ...LIGHT, motivations: [], vitals: { ...viableVitals(), mana } });
  const build = (actors, change = () => {}) => {
    const level = buildUnifiedLevel({ id: "varied", tiles: ROOM, actors });
    // What `agon create` and play write on a level: token costs, a minion's role, a running soak, an empty source.
    for (const { id } of level.initialState.actors) level.initialState.presentation[id].tokenCost = 40;
    level.initialState.presentation.pal && (level.initialState.presentation.pal.minionRole = "shield");
    change(Object.fromEntries(level.initialState.actors.map((entry) => [entry.id, entry])));
    return level;
  };

  const priced = build([
    hero({ ...FIRE, vitals: viableVitals({ mana: 200 }) }), pal, actor("warden", "guard", 4, 1), actor("resource", "potion", 3, 3, { ...BOOST, motivations: [] }),
    drained("dry", 6, 2, { current: 0, max: 40, regen: 1 }), drained("dead", 6, 3, { current: 0, max: 1, regen: 0 }),
    { ...drained("torch", 6, 4, { current: 40, max: 40, regen: 40 }), fixture: "standing" },
  ], (actors) => {
    for (const id of ["dry", "dead"]) actors[id].affinityExhausted = true;
    for (const id of ["hero", "guard"]) actors[id].soaked = 5;
  });
  const open = await createPlaySession({ ...priced, playerActorId: "hero" });
  const cast = await open.act({ kind: "cast_affinity", params: { targetId: "guard", affinityKey: "fire:push" } });
  assert.deepEqual(cast.rejected, [], "the cast lands, so the guard has a condition");

  const broke = build([hero({ vitals: { ...viableVitals(), mana: { current: 0, max: 10, regen: 0 } } }),
    { ...pal, ...LIGHT, vitals: { ...viableVitals(), mana: { current: 0, max: 10, regen: 0 } }, motivations: ["user_controlled"] }]);
  const led = await createPlaySession({ ...broke, playerActorId: "pal" });
  await led.advance({ ticks: 2 });

  const fogged = await createPlaySession({ ...build([hero(), actor("warden", "shade", 2, 1), actor("hazard", "trap", 1, 2, { ...LIGHT, motivations: [], affinities: [{ kind: "water", expression: "push", stacks: 1 }], activeAffinityKey: "water:push" })]), playerActorId: "hero", fog: true });

  // #1180: a warden whose only cast the hero's own fire takes the force out of.
  const matched = await createPlaySession({ ...build([hero({ ...FIRE }), actor("warden", "guard", 2, 1, { ...FIRE, motivations: ["defending"] })]), playerActorId: "hero" });
  for (let turn = 0; turn < 3; turn += 1) await matched.act({ kind: "wait" });
  return { open: open.view(), led: led.view(), fogged: fogged.view(), matched: matched.view(), plain: await liveView() };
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

test("every field an actor, a trap or the player can carry is listed, and each listed one is real (#1031)", async () => {
  const contracts = await import("../../packages/runtime/src/contracts/play-view.js");
  const seen = { player: new Set(), actor: new Set() };
  for (const [name, view] of Object.entries(await variedViews())) {
    pin(contracts.PLAY_VIEW_FIELDS, view, `${name} view()`);
    pin(contracts.PLAY_VIEW_PLAYER_FIELDS, view.player, `${name} view().player`);
    Object.keys(view.player).forEach((key) => seen.player.add(key));
    for (const entry of [...view.actors, ...view.hazards]) {
      pin(contracts.PLAY_VIEW_ACTOR_FIELDS, entry, `${name} ${entry.id}`);
      Object.keys(entry).forEach((key) => seen.actor.add(key));
    }
  }
  // Under fog an actor's properties can be unreadable: the fields that hold them are then absent.
  const shade = (await variedViews()).fogged.actors[0];
  assert.equal(shade.revealed, 0);
  for (const key of ["vitals", "affinities", "motivations"]) assert.equal(key in shade, false, key);
  assert.deepEqual(contracts.PLAY_VIEW_ACTOR_FIELDS.optional.filter((key) => !seen.actor.has(key)), [], "optional actor fields no view here shows");
  assert.deepEqual(contracts.PLAY_VIEW_PLAYER_FIELDS.optional.filter((key) => !seen.player.has(key)), [], "optional player fields no view here shows");
});

test("a required field is never also optional", async () => {
  const contracts = await import("../../packages/runtime/src/contracts/play-view.js");
  for (const contract of [contracts.PLAY_VIEW_FIELDS, contracts.PLAY_VIEW_PLAYER_FIELDS, contracts.PLAY_VIEW_ACTOR_FIELDS, contracts.PLAY_VIEW_STATUS_FIELDS]) {
    assert.deepEqual(contract.required.filter((key) => contract.optional.includes(key)), []);
  }
});

// ## TODO: Test Permutations
// - a view after the player has exited (player is null) and a view with fog on
