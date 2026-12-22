// #977: what a pickup holds and which role a minion plays reach the game, on the play view and beside
// the sprite on the board, for whatever is in sight.
import assert from "node:assert/strict";
import { beforeAll, test } from "vitest";

import { authorLevel } from "../../packages/runtime/src/commands/author-level.js";
import { createPlaySession } from "../../packages/runtime/src/runner/play-session.js";
import { buildBoardDrawModel } from "../../packages/runtime/src/render/board-draw-model.js";
import { elementKeyFor } from "../../packages/runtime/src/render/element-art.js";

const HEALTH = "resource_1";
const MANA = "resource_2";
const WATER = "resource_3";
let build;
beforeAll(async () => {
  ({ buildResult: build } = await authorLevel([
    "--room", "size=medium;count=2",
    "--delver", "count=1;id=hero;motivation=user_controlled;affinity=fire;affinities=fire:push:2:1;minions=shield+support+striker",
    "--resource", "permanenceMode=consumable;vital=health;delta=10",
    "--resource", "permanenceMode=permanent;vital=mana;delta=3",
    "--resource", "affinity=water;expression=emit;stacks=2;mana=50;manaRegen=5",
    "--budget-tokens", "20000", "--seed", "1", "--run-id", "pickups", "--created-at", "2026-12-22T00:00:00.000Z",
  ]));
});

const cell = ({ x, y }) => `${x},${y}`;
/** The built level; with `beside`, no cage barriers stand and the hero is on a free floor cell next to that pickup. */
function level({ beside, ...options } = {}) {
  const initialState = structuredClone(build.initialState);
  if (beside) {
    initialState.actors = initialState.actors.filter((actor) => initialState.presentation[actor.id].category !== "barrier");
    initialState.presentation = Object.fromEntries(Object.entries(initialState.presentation).filter(([, entry]) => entry.category !== "barrier"));
    const { width, terrain } = build.simConfig.layout.data;
    const taken = new Set(initialState.actors.map((actor) => cell(actor.position)));
    const { x, y } = initialState.actors.find((actor) => actor.id === beside).position;
    const spot = [-1, 0, 1].flatMap((dx) => [-1, 0, 1].map((dy) => ({ x: x + dx, y: y + dy })))
      .find((at) => terrain[at.y * width + at.x] === "floor" && !taken.has(cell(at)));
    assert.ok(spot, `a free cell beside ${beside}`);
    initialState.actors.find((actor) => actor.id === "hero-1").position = spot;
  }
  return { simConfig: build.simConfig, initialState, ...options };
}
const viewed = (game, id) => game.view().actors.find((actor) => actor.id === id);
const drawn = (game, id) => buildBoardDrawModel(game.view()).entities.find((entity) => entity.id === id);
const empty = async (game, id) => {
  const loot = game.view().loot.find((entry) => entry.targetId === id);
  await game.act({ kind: "take", params: { targetId: loot.targetId, holdingId: loot.holdingId } });
};

test("a health consumable, a permanent mana pickup and an affinity pickup each say what they hold", async () => {
  const game = await createPlaySession(level());
  const expected = {
    [HEALTH]: { yields: "vital", vital: "health", permanence: "consumable", spent: false },
    [MANA]: { yields: "vital", vital: "mana", permanence: "permanent", spent: false },
    [WATER]: { yields: "affinity", affinity: "water", expression: "emit", spent: false },
  };
  for (const [id, pickup] of Object.entries(expected)) {
    assert.deepEqual(viewed(game, id).pickup, pickup, id);
    assert.deepEqual(drawn(game, id).pickup, pickup, id);
    assert.deepEqual(Object.keys(drawn(game, id).sprite).sort(), ["affinity", "role"], "the sprite keeps its two channels");
  }
  assert.equal("pickup" in viewed(game, "hero-1_minion_1"), false, "an actor on its feet is not a pickup");
});

test("the sprite and the pickup together name the element's art", async () => {
  const game = await createPlaySession(level());
  const key = (id) => elementKeyFor({ ...drawn(game, id).sprite, ...drawn(game, id).pickup });
  assert.deepEqual([HEALTH, MANA, WATER].map(key), ["resource/vital/health", "resource/vital/mana", "resource/affinity/water"]);
});

test("an emptied affinity pickup stays on the board, marked spent", async () => {
  const game = await createPlaySession(level({ beside: WATER }));
  await empty(game, WATER);
  const spent = { yields: "affinity", affinity: "water", expression: "emit", spent: true };
  assert.deepEqual(viewed(game, WATER).pickup, spent);
  assert.deepEqual(drawn(game, WATER).pickup, spent);
});

test("an emptied vital pickup leaves the board, as before", async () => {
  const game = await createPlaySession(level({ beside: HEALTH }));
  await empty(game, HEALTH);
  assert.equal(viewed(game, HEALTH), undefined);
  assert.equal(drawn(game, HEALTH), undefined);
});

test("each minion names its role, on the view and the board; nobody else has one", async () => {
  const game = await createPlaySession(level());
  const roles = { "hero-1_minion_1": "shield", "hero-1_minion_2": "support", "hero-1_minion_3": "striker" };
  for (const [id, minionRole] of Object.entries(roles)) {
    assert.equal(viewed(game, id).minionRole, minionRole, id);
    assert.equal(drawn(game, id).minionRole, minionRole, id);
  }
  assert.equal("minionRole" in game.view().player, false);
  assert.equal("minionRole" in drawn(game, "hero-1"), false);
  assert.equal("minionRole" in viewed(game, HEALTH), false);
});

test("out of sight, nothing about a pickup or a minion is told", async () => {
  const game = await createPlaySession(level({ fog: true }));
  const view = game.view();
  const seen = new Set(view.actors.map((actor) => actor.id));
  const hidden = [HEALTH, MANA, WATER].filter((id) => !seen.has(id));
  assert.ok(hidden.length > 0, "a pickup is out of sight");
  for (const id of hidden) assert.equal(JSON.stringify(view).includes(`"${id}"`), false, id);
  assert.equal(view.actors.concat(view.lastSeen).filter((actor) => actor.pickup).every((actor) => seen.has(actor.id)), true);
});

test("the loader refuses a role that is not one, or on an actor that follows nobody", async () => {
  for (const [id, minionRole] of [["hero-1_minion_1", "bard"], ["hero-1", "shield"]]) {
    const bad = level();
    bad.initialState.presentation[id].minionRole = minionRole;
    await assert.rejects(createPlaySession(bad), /minionRole/);
  }
});

test("a level without roles still plays, and says nothing", async () => {
  const plain = level();
  for (const entry of Object.values(plain.initialState.presentation)) delete entry.minionRole;
  assert.equal("minionRole" in viewed(await createPlaySession(plain), "hero-1_minion_1"), false);
});

// ## TODO: Test Permutations
// - a defeated enemy with a droppable affinity carries `pickup` on its loot body
// - a level-lasting pickup says `permanence: "level"`
// - a retinue the budget shrinks keeps the roles of the minions that stay
// - a pickup emptied by someone else out of sight is still shown as last seen
