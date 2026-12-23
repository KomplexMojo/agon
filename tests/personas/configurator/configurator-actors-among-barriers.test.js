// #1041: the build's own barriers give way before a full level is refused for want of a tile.
const assert = require("node:assert/strict");

// One room of 3 x 3 floor tiles: spawn approach at 1,1 and exit approach at 3,3, where no warden is seated.
const layout = () => ({
  width: 5, height: 5,
  terrain: Array.from({ length: 25 }, (_, i) => {
    const [x, y] = [i % 5, Math.floor(i / 5)];
    if (x === 1 && y === 0) return "spawn";
    if (x === 3 && y === 4) return "exit";
    return x === 0 || y === 0 || x === 4 || y === 4 ? "wall" : "floor";
  }),
  spawnApproach: { x: 1, y: 1 }, exitApproach: { x: 3, y: 3 },
  rooms: [{ id: "R1", x: 1, y: 1, width: 3, height: 3 }],
});
const wardens = (count) => Array.from({ length: count }, (_, i) => ({ id: `w${i}`, category: "warden", motivations: ["defending"] }));
const barrier = (x, y) => ({ id: `barrier_${x}_${y}`, category: "hazard", position: { x, y } });

async function seat(count) {
  const { placeActors } = await import("../../../packages/runtime/src/personas/configurator/actor-placement.js");
  return placeActors({ actors: wardens(count), layout: layout(), dividers: [barrier(2, 1)], cages: [barrier(1, 3), barrier(2, 3)] });
}

test("barriers stand when there is room for everyone", async () => {
  const { actors, barriers } = await seat(3);
  assert.equal(actors.length, 3);
  assert.deepEqual(barriers.map(({ id }) => id), ["barrier_2_1", "barrier_1_3", "barrier_2_3"]);
});

test("cages go first, then dividers, and only when an actor would have no tile", async () => {
  const kept = [];
  for (const count of [5, 6, 7, 8]) kept.push((await seat(count).catch(() => ({ barriers: null }))).barriers?.length ?? "refused");
  assert.deepEqual(kept, [3, 1, 1, 0], "eight tiles a warden may take, less the barriers standing");
});

test("a level too small even without barriers is refused with the first reason", async () => {
  await assert.rejects(seat(12), /could not place actors: insufficient room tiles/);
});

// ## TODO: Test Permutations
// - a build whose cages are left out does not price or list them
