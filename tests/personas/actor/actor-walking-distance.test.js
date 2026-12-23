// #361: the walking distances a strategy steps by, checked against a plain reference search.
import assert from "node:assert/strict";
import { test } from "vitest";
import { isDiagonalStepAllowed, isPassable, DEFAULT_DELTAS } from "../../../packages/runtime/src/personas/actor/proposal-helpers.js";
import { distancesTo } from "../../../packages/runtime/src/personas/actor/strategy.js";

const kindsOf = (rows) => rows.map((row) => [...row].map((cell) => (cell === "#" ? 1 : 0)));

/** Every cell's distance to `to`, by relaxing the whole map until nothing changes. */
function reference(to, from, kinds) {
  const counts = (cell) => (cell.x === from.x && cell.y === from.y) || isPassable(cell, kinds, null);
  const distances = new Map([[`${to.x},${to.y}`, 0]]);
  for (let changed = true; changed;) {
    changed = false;
    kinds.forEach((row, y) => row.forEach((_, x) => {
      if (!counts({ x, y })) return;
      for (const { dx, dy } of DEFAULT_DELTAS) {
        const via = distances.get(`${x + dx},${y + dy}`);
        const known = distances.get(`${x},${y}`) ?? Infinity;
        if (via === undefined || via + 1 >= known || !isDiagonalStepAllowed({ x, y }, { x: x + dx, y: y + dy }, kinds, null)) continue;
        distances.set(`${x},${y}`, via + 1);
        changed = true;
      }
    }));
  }
  return (cell) => distances.get(`${cell.x},${cell.y}`);
}

test("the start's distance, and that of every nearer cell, match the reference on random maps", () => {
  let seed = 7;
  const random = (n) => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return Math.floor((seed / 0x80000000) * n);
  };
  let reached = 0;
  for (let round = 0; round < 300; round += 1) {
    const width = 2 + random(8);
    const height = 2 + random(8);
    const kinds = Array.from({ length: height }, () => Array.from({ length: width }, () => (random(10) < 3 ? 1 : 0)));
    const [to, from] = [0, 1].map(() => ({ x: random(width), y: random(height) }));
    const expected = reference(to, from, kinds);
    const actual = distancesTo(to, from, kinds, null);
    const here = expected(from);
    assert.equal(actual(from), here, `start in round ${round}`);
    if (here === undefined) continue;
    reached += 1;
    kinds.forEach((row, y) => row.forEach((_, x) => {
      if (expected({ x, y }) < here) assert.equal(actual({ x, y }), expected({ x, y }), `(${x},${y}) in round ${round}`);
    }));
  }
  assert.ok(reached > 100, "precondition: most rounds have a route");
});

test("a start and a destination that read as blocked still count, and a wall between has no route", () => {
  assert.equal(distancesTo({ x: 3, y: 0 }, { x: 0, y: 0 }, kindsOf(["#..#"]), null)({ x: 0, y: 0 }), 3);
  assert.equal(distancesTo({ x: 3, y: 0 }, { x: 0, y: 0 }, kindsOf([".#.."]), null)({ x: 0, y: 0 }), undefined);
});

test("a place just off the map is neared from its edge, and one further off has no route", () => {
  const kinds = kindsOf(["...", "..."]);
  assert.equal(distancesTo({ x: 3, y: 0 }, { x: 0, y: 0 }, kinds, null)({ x: 0, y: 0 }), 3);
  assert.equal(distancesTo({ x: 9, y: 0 }, { x: 0, y: 0 }, kinds, null)({ x: 0, y: 0 }), undefined);
  assert.equal(distancesTo({ x: 2, y: 0 }, { x: 0, y: 0 }, kinds, null)({ x: -5, y: 0 }), undefined);
});

test("a map given as base tiles alone is read the same", () => {
  assert.equal(distancesTo({ x: 3, y: 0 }, { x: 0, y: 0 }, null, ["....", "####"])({ x: 0, y: 0 }), 3);
  assert.equal(distancesTo({ x: 3, y: 0 }, { x: 0, y: 0 }, null, [".B..", "####"])({ x: 0, y: 0 }), undefined);
});

// ## TODO: Test Permutations
// - start equal to destination is distance 0
