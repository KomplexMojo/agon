"use strict";

// #1109: the lethal-field rule (#622) looks one turn ahead and the walk to the exit ignored fields. An
// explorer walked through a field with a clean way beside it, and at one it could not cross with the
// health it had left it stepped out, regained a point and stepped back in, for ever.

const assert = require("node:assert/strict");

const { createPlaySession } = require("../../../packages/runtime/src/runner/play-session.js");
const { buildUnifiedLevel, viableVitals } = require("../../fixtures/ui-ascii/unified-level.mjs");

const KEEP = { current: 200, max: 200, regen: 20 };
const trap = (id, x, y, intensity = 2) => ({ category: "hazard", id, position: { x, y }, vitals: { durability: KEEP, mana: KEEP },
  affinities: [{ kind: "decay", expression: "emit", stacks: 1, intensity }], activeAffinityKey: "decay:emit" });

async function walk({ tiles, traps, at, hero = { x: 1, y: 1 }, motivations = ["exploring"], health = { current: 12, max: 12, regen: 1 }, mana = viableVitals().mana, ticks = 60 }) {
  const level = buildUnifiedLevel({ id: "harm", tiles, actors: [
    { category: "delver", id: "hero", position: hero, vitals: viableVitals(), motivations: ["user_controlled"] },
    { category: "delver", id: "it", position: at, motivations,
      vitals: { ...viableVitals(), health, mana, durability: { current: 0, max: 1, regen: 0 } } }, ...traps] });
  const session = await createPlaySession(level, { fog: false });
  const trail = [];
  for (let tick = 0; tick < ticks; tick += 1) {
    await session.advance({ ticks: 1 });
    const it = session.view().actors.find((actor) => actor.id === "it");
    if (!it) return { trail, left: true };
    trail.push({ ...it.position, health: it.vitals.health.current });
    if (it.lifecycle === "defeated") return { trail, left: false };
  }
  return { trail, left: false };
}

// The shortest walk from 1,3 goes along the top row; a trap there leaves the rows below 2 clean.
const ROOM = ["###########", "S.........#", "#.........#", "#.........E", "#.........#", "#.........#", "###########"];

for (const motivations of [["exploring"], ["exploring", "goal_oriented"], ["stealthy"], ["friendly"]]) {
  test(`${motivations.join("+")} walks round a field when that costs only a few steps`, async () => {
    const { trail, left } = await walk({ tiles: ROOM, traps: [trap("t", 5, 1)], at: { x: 1, y: 3 },
      // Out of its sight: a friendly actor stays with an ally it has seen (#1099).
      hero: { x: 9, y: 5 }, motivations });
    assert.ok(left, JSON.stringify(trail));
    assert.ok(trail.every((step) => step.health === 12), JSON.stringify(trail));
  });
}

// One corridor with a field across it three cells deep: there is no way round.
const CORRIDOR = ["##########", "S........E", "##########"];
const corridor = (health, { motivations, also = [] } = {}) => walk({ tiles: CORRIDOR, traps: [trap("t", 6, 1), ...also],
  at: { x: 3, y: 1 }, health, motivations });
const pacing = (trail) => trail.filter((step, i) => i >= 2 && step.x === trail[i - 2].x && step.x !== trail[i - 1].x).length;

test("one that got out of a lethal field rests until it is whole, then crosses", async () => {
  const { trail, left } = await corridor({ current: 6, max: 12, regen: 1 });
  assert.ok(left, JSON.stringify(trail));
  assert.ok(pacing(trail) <= 2, JSON.stringify(trail));
  assert.ok(trail.some((step) => step.health === 12), "it rested to full");
});

for (const cognition of ["goal_oriented", "strategy_focused"]) {
  test(`exploring+${cognition} does not walk its goal's route into a lethal field: it rests, then crosses`, async () => {
    const { trail, left } = await corridor({ current: 6, max: 12, regen: 1 }, { motivations: ["exploring", cognition] });
    assert.ok(left && trail.at(-1).x > 7, JSON.stringify(trail));
    assert.ok(trail.some((step) => step.health === 12), "it rested to full");
  });
}

test("a field that only drains mana does not disturb the rest", async () => {
  // The dark field covers the place it would rest in, so no neighbouring cell looks any better.
  const tiles = [`#${"#".repeat(24)}#`, `S${".".repeat(24)}E`, `#${"#".repeat(24)}#`];
  const deep = { current: 900, max: 900, regen: 90 };
  const dark = { ...trap("d", 9, 1), vitals: { durability: deep, mana: deep }, affinities: [{ kind: "dark", expression: "emit", stacks: 6, intensity: 1 }], activeAffinityKey: "dark:emit" };
  const { trail, left } = await walk({ tiles, traps: [trap("t", 14, 1), dark], at: { x: 11, y: 1 }, health: { current: 6, max: 12, regen: 1 },
    mana: { current: 10, max: 10, regen: 3 } });
  assert.ok(left, JSON.stringify(trail));
  assert.ok(pacing(trail) <= 2, JSON.stringify(trail));
});

test("with no regen there is nothing to rest for: it neither paces nor dies in the field", async () => {
  const { trail, left } = await corridor({ current: 6, max: 12, regen: 0 });
  assert.ok(left || trail.at(-1).health > 0, JSON.stringify(trail));
  assert.ok(pacing(trail) <= 2, JSON.stringify(trail));
});

test("with health to spare it crosses without resting", async () => {
  const { trail, left } = await corridor({ current: 40, max: 40, regen: 0 });
  assert.ok(left, JSON.stringify(trail));
  assert.ok(trail.length <= 10, JSON.stringify(trail));
});

test("a remembered field is not forgotten when it goes out of sight: the way round is walked once", async () => {
  const { trail, left } = await walk({ tiles: ROOM, traps: [trap("t", 5, 3), trap("u", 5, 1)], at: { x: 1, y: 2 } });
  assert.ok(left, JSON.stringify(trail));
  assert.ok(trail.length <= 14, JSON.stringify(trail));
});

// ## TODO: Test Permutations
// - a remembered cell is dropped after 20 turns, or at once when it is beside the actor and harmless
// - an actor pursuing a hostile keeps the lethal-field rule only
// - an ordered or escorting actor is unchanged
