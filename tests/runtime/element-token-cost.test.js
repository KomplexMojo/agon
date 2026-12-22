// #976: what was spent on each element reaches the game: receipt -> InitialState presentation ->
// play view -> draw model. A client picks an image by it and never prices anything itself.
import assert from "node:assert/strict";
import { beforeAll, test } from "vitest";

import { authorLevel } from "../../packages/runtime/src/commands/author-level.js";
import { applyActorOverrides } from "../../packages/runtime/src/commands/run-helpers.js";
import { createPlaySession, replayPlaySession } from "../../packages/runtime/src/runner/play-session.js";
import { buildBoardDrawModel } from "../../packages/runtime/src/render/board-draw-model.js";
import { createConfiguratorPersona } from "../../packages/runtime/src/personas/configurator/controller.js";

const CREATED_AT = "2026-12-22T00:00:00.000Z";
let build;
beforeAll(async () => {
  ({ buildResult: build } = await authorLevel([
    "--room", "size=medium;count=2",
    "--delver", "count=1;id=hero;motivation=user_controlled;affinity=fire;affinities=fire:push:2:1;minions=shield+support",
    "--warden", "count=1;id=weak;affinity=decay;motivation=stationary;affinities=decay:push:1:1",
    "--warden", "count=1;id=strong;affinity=water;motivation=stationary;affinities=water:push:3:2;vitals=health:40:1,mana:90:3,stamina:12:2,durability:12:1",
    "--hazard", "affinity=earth;expression=emit;proximityRadius=1",
    "--resource", "permanenceMode=consumable;vital=health;delta=10",
    "--budget-tokens", "12000", "--seed", "1", "--run-id", "cost", "--created-at", CREATED_AT,
  ]));
});

const level = (over = {}) => ({ simConfig: build.simConfig, initialState: structuredClone(build.initialState), ...over });
const receiptTotal = (id) => build.budgetReceipt.lineItems
  .filter((line) => line.subjectRef?.id === id).reduce((sum, line) => sum + line.totalCost, 0);
const rolesOf = (category) => Object.entries(build.initialState.presentation)
  .filter(([, entry]) => entry.category === category).map(([id]) => id);
const everything = (view) => [view.player, ...view.actors, ...view.hazards];

test("the build stamps every priced element with its receipt total, and an unpriced barrier with none", () => {
  for (const category of ["delver", "warden", "hazard", "resource"]) {
    assert.ok(rolesOf(category).length > 0, `the level has a ${category}`);
    for (const id of rolesOf(category)) {
      assert.ok(receiptTotal(id) > 0, `${id} is on the receipt`);
      assert.equal(build.initialState.presentation[id].tokenCost, receiptTotal(id), id);
    }
  }
  for (const id of rolesOf("barrier").filter((barrier) => receiptTotal(barrier) === 0)) {
    assert.equal("tokenCost" in build.initialState.presentation[id], false, `${id} was not paid for`);
  }
  assert.ok(receiptTotal("strong-1") > receiptTotal("weak-1"), "the stronger warden cost more");
});

test("a minion's cost is its own, not its leader's", () => {
  const minions = build.initialState.actors.filter((actor) => actor.minionOf === "hero-1").map((actor) => actor.id);
  assert.equal(minions.length, 2);
  for (const id of minions) assert.equal(build.initialState.presentation[id].tokenCost, receiptTotal(id));
});

test("the play view and the draw model carry the cost for each kind of element", async () => {
  const view = (await createPlaySession(level())).view();
  const entities = buildBoardDrawModel(view).entities;
  const checked = new Set();
  for (const element of everything(view)) {
    assert.equal(element.tokenCost, receiptTotal(element.id), element.id);
    assert.equal(entities.find((entity) => entity.id === element.id).tokenCost, receiptTotal(element.id), element.id);
    checked.add(element.role);
  }
  assert.deepEqual([...checked].sort(), ["delver", "hazard", "resource", "warden"]);
});

test("under fog only elements in sight show a cost", async () => {
  const view = (await createPlaySession(level({ fog: true }))).view();
  const seen = new Set([...everything(view), ...view.lootBodies].map((element) => element.id));
  const hidden = Object.keys(build.initialState.presentation).filter((id) => receiptTotal(id) > 0 && !seen.has(id));
  assert.ok(hidden.length > 0, "something is out of sight");
  const text = JSON.stringify(view);
  for (const id of hidden) assert.equal(text.includes(`"${id}"`), false, `${id} is not named in the view`);
});

test("a level without costs still plays, and says nothing rather than 0", async () => {
  const plain = level();
  for (const entry of Object.values(plain.initialState.presentation)) delete entry.tokenCost;
  const view = (await createPlaySession(plain)).view();
  for (const element of everything(view)) assert.equal("tokenCost" in element, false, element.id);
  for (const entity of buildBoardDrawModel(view).entities) assert.equal("tokenCost" in entity, false, entity.id);
});

test("the loader refuses a cost that is not a whole number of tokens, 0 or more", async () => {
  for (const tokenCost of [-1, 1.5, "139", null]) {
    const bad = level();
    bad.initialState.presentation["weak-1"].tokenCost = tokenCost;
    await assert.rejects(createPlaySession(bad), /tokenCost/);
  }
});

test("the cost does not change during play", async () => {
  const game = await createPlaySession(level());
  const before = Object.fromEntries(everything(game.view()).map((element) => [element.id, element.tokenCost]));
  await game.act({ kind: "wait" });
  for (const element of everything(game.view())) assert.equal(element.tokenCost, before[element.id], element.id);
});

test("withTokenCosts replaces every cost, so an overridden level never keeps the old price", () => {
  const configurator = createConfiguratorPersona({ clock: () => CREATED_AT });
  const next = configurator.withTokenCosts({ initialState: build.initialState, tokenCosts: { "weak-1": 7, layout: 99 } });
  assert.deepEqual(next.presentation["weak-1"], { category: "warden", tokenCost: 7 });
  assert.equal("tokenCost" in next.presentation["strong-1"], false);
  assert.equal("layout" in next.presentation, false);
  assert.equal(build.initialState.presentation["weak-1"].tokenCost, receiptTotal("weak-1"), "the input is not mutated");
});

test("adding an actor at run time keeps no stale cost before it is priced again", () => {
  const { initialState, simConfig } = structuredClone({ initialState: build.initialState, simConfig: build.simConfig });
  const spot = initialState.actors.find((actor) => actor.id === "hero-1").position;
  applyActorOverrides(initialState, simConfig, { actorSpecs: [`weak-1,${spot.x},${spot.y + 1},warden`] });
  assert.equal("tokenCost" in initialState.presentation["weak-1"], false);
});

test("an element added to a live game brings its cost, and a replay reproduces it", async () => {
  const { width, terrain } = build.simConfig.layout.data;
  const taken = new Set(build.initialState.actors.map((actor) => `${actor.position.x},${actor.position.y}`));
  const cell = terrain.map((kind, index) => ({ kind, x: index % width, y: Math.floor(index / width) }))
    .find((spot) => spot.kind === "floor" && !taken.has(`${spot.x},${spot.y}`));
  const warden = build.initialState.actors.find((actor) => actor.id === "weak-1");
  const game = await createPlaySession(level());
  game.inject({ op: "add", injectionId: "i1", category: "warden", tokenCost: 77,
    actor: { ...structuredClone(warden), id: "imp-9", position: { x: cell.x, y: cell.y } },
    movementStamina: build.simConfig.actionCosts.movementStamina["weak-1"] });
  await game.act({ kind: "wait" });
  assert.equal(game.view().actors.find((actor) => actor.id === "imp-9").tokenCost, 77);
  const again = await replayPlaySession({ ...level(), capturedInput: game.save({ meta: { id: "save-1", runId: "cost", createdAt: CREATED_AT } }).capture });
  assert.equal(again.view().actors.find((actor) => actor.id === "imp-9").tokenCost, 77);
});

// ## TODO: Test Permutations
// - `agon run --vital weak-1:health:40` reprices weak-1 and its view cost changes with the new receipt
// - a raised barrier has no cost
// - a remembered (lastSeen) warden keeps the cost it had when seen
// - a loot body carries no cost: what is drawn is the loot, not the fallen actor
