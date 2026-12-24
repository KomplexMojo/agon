"use strict";

// #1110: a mobility motivation decides where an actor goes; `stealthy` and `friendly` only rank the
// steps it offers. Both used to add their own walk to the exit, which outranked the mobility: a
// stationary guard walked out of the level and a patroller swung between its circuit and the exit.

const assert = require("node:assert/strict");

const { createPlaySession } = require("../../../packages/runtime/src/runner/play-session.js");
const { buildUnifiedLevel, viableVitals } = require("../../fixtures/ui-ascii/unified-level.mjs");

const TILES = ["##########", "S........#", "#........#", "#........#", "#........E", "##########"];
const EXIT = { x: 9, y: 4 };
const chebyshev = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));

/** Where `it` stands after each of `ticks` turns, on a lit-for-all board with the seated hero parked at `hero`. */
async function trail({ motivations, ticks = 40, at = { x: 3, y: 2 }, hero = { x: 1, y: 4 }, heroSide = "delver", seed = 0 }) {
  const seat = { category: "delver", id: "hero", position: hero, vitals: viableVitals(), motivations: ["user_controlled"] };
  const level = buildUnifiedLevel({ id: "placed", seed, tiles: TILES, approaches: { rooms: [{ id: "R1", x: 1, y: 1, width: 8, height: 4 }] },
    actors: [seat, { category: heroSide === "delver" ? "delver" : "warden", id: "it", position: at, vitals: viableVitals(), motivations }] });
  const session = await createPlaySession(level, { fog: false });
  const cells = [];
  for (let tick = 0; tick < ticks; tick += 1) {
    await session.advance({ ticks: 1 });
    const it = session.view().actors.find((actor) => actor.id === "it");
    if (!it) break;
    cells.push(it.position);
  }
  return cells;
}

for (const posture of ["stealthy", "friendly"]) {
  test(`stationary+${posture} holds its place`, async () => {
    const cells = await trail({ motivations: ["stationary", posture] });
    assert.equal(cells.length, 40);
    assert.ok(cells.every((cell) => cell.x === 3 && cell.y === 2), JSON.stringify(cells));
  });

  test(`patrolling+${posture} walks the same circuit as patrolling alone`, async () => {
    assert.deepEqual(await trail({ motivations: ["patrolling", posture] }), await trail({ motivations: ["patrolling"] }));
  });

  test(`exploring+${posture}, and ${posture} alone, still leave by the exit`, async () => {
    for (const motivations of [["exploring", posture], [posture]]) {
      const cells = await trail({ motivations });
      assert.ok(cells.length < 40 || chebyshev(cells.at(-1), EXIT) <= 1, `${motivations}: ${JSON.stringify(cells)}`);
    }
  });
}

test("random+friendly wanders within reach of an ally it can see", async () => {
  const cells = await trail({ motivations: ["random", "friendly"], at: { x: 2, y: 4 }, ticks: 30 });
  const hero = { x: 1, y: 4 };
  assert.ok(new Set(cells.map(({ x, y }) => `${x},${y}`)).size > 2, "it still wanders");
  // Unlit, it sees its ally only when next to it; next to it, it never steps further than two tiles.
  cells.forEach((cell, index) => {
    if (index > 0 && chebyshev(cells[index - 1], hero) <= 1) assert.ok(chebyshev(cell, hero) <= 2);
  });
});

test("random+stealthy steps away from a hostile it can see", async () => {
  let turnsBeside = 0;
  for (let seed = 0; seed < 8; seed += 1) {
    const cells = await trail({ motivations: ["random", "stealthy"], at: { x: 4, y: 3 }, hero: { x: 3, y: 3 }, heroSide: "warden",
      ticks: 1, seed });
    if (chebyshev(cells[0], { x: 3, y: 3 }) <= 1) turnsBeside += 1;
  }
  assert.equal(turnsBeside, 0);
});

test("a patroller outside any room waits instead of leaving", async () => {
  const level = buildUnifiedLevel({ id: "no-room", tiles: TILES, actors: [
    { category: "delver", id: "hero", position: { x: 1, y: 4 }, vitals: viableVitals(), motivations: ["user_controlled"] },
    { category: "delver", id: "it", position: { x: 3, y: 2 }, vitals: viableVitals(), motivations: ["patrolling"] }] });
  const session = await createPlaySession(level, { fog: false });
  await session.advance({ ticks: 5 });
  assert.deepEqual(session.view().actors.find((actor) => actor.id === "it").position, { x: 3, y: 2 });
});

// ## TODO: Test Permutations
// - random+friendly with two allies ranks by the nearer one
// - escorting+stealthy with no ally holds
