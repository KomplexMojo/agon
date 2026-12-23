/**
 * #985 — the `maze` tactic, Configurator policy: winding halls are added to a carved level so there
 * is more than one way through it. A level that asks for no maze is untouched.
 */
const assert = require("node:assert/strict");

const load = async () => {
  const { createConfiguratorPersona } = await import("../../../packages/runtime/src/personas/configurator/controller.js");
  return createConfiguratorPersona({ clock: () => "2026-12-22T00:00:00.000Z" });
};

const levelGen = (seed, extra = {}) => ({
  width: 31, height: 31, seed, spawn: {}, exit: {}, connectivity: { requirePath: true },
  shape: { roomCount: 6, roomMinSize: 5, roomMaxSize: 8, corridorWidth: 1 }, ...extra,
});

const inside = (room, x, y) => x >= room.x && x < room.x + room.width && y >= room.y && y < room.y + room.height;

// Independent of the code under test: side steps over floor, `room` and `blocked` closed.
function reachesExit(layout, room, blocked = new Set()) {
  const { width, terrain, spawnApproach: from, exitApproach: to } = layout;
  const seen = new Set([`${from.x},${from.y}`]);
  const queue = [from];
  for (const at of queue) {
    if (at.x === to.x && at.y === to.y) return true;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const [x, y] = [at.x + dx, at.y + dy];
      const key = `${x},${y}`;
      if (seen.has(key) || blocked.has(key) || terrain[y * width + x] !== "floor" || (room && inside(room, x, y))) continue;
      seen.add(key);
      queue.push({ x, y });
    }
  }
  return false;
}

const innerRooms = (layout) => layout.rooms.filter((room) => room.id !== layout.entryRoomId && room.id !== layout.exitRoomId);
const mustPass = (layout, blocked) => innerRooms(layout).filter((room) => !reachesExit(layout, room, blocked)).map((room) => room.id);
const floorCount = (layout) => layout.terrain.filter((kind) => kind === "floor").length;

function build(configurator, input, params = {}) {
  const maze = configurator.planMaze({ tactics: [{ tactic: "maze", params }] });
  const result = configurator.generateGridLayoutFromInput(input, { maze });
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  return { layout: result.value, made: result.maze };
}

test("without the tactic nothing is planned and the level is the same", async () => {
  const configurator = await load();
  assert.equal(configurator.planMaze({ tactics: [{ tactic: "ambush" }] }), null);
  for (let seed = 1; seed <= 10; seed += 1) {
    assert.equal(JSON.stringify(configurator.generateGridLayoutFromInput(levelGen(seed), { maze: null }).value),
      JSON.stringify(configurator.generateGridLayoutFromInput(levelGen(seed)).value));
  }
});

test("its halls go around rooms every route had to pass, and only add floor", async () => {
  const configurator = await load();
  let before = 0;
  let after = 0;
  for (let seed = 1; seed <= 40; seed += 1) {
    const plain = configurator.generateGridLayoutFromInput(levelGen(seed)).value;
    const { layout, made } = build(configurator, levelGen(seed), { loops: 3 });
    assert.deepEqual(layout.rooms, plain.rooms, `seed ${seed}: the rooms stay`);
    assert.deepEqual([layout.spawnApproach, layout.exitApproach], [plain.spawnApproach, plain.exitApproach]);
    plain.terrain.forEach((kind, index) => { if (kind !== "wall") assert.equal(layout.terrain[index], kind, `seed ${seed} cell ${index}`); });
    assert.ok(floorCount(layout) > floorCount(plain), `seed ${seed}: some hall is carved`);
    assert.ok(made.halls.length >= 1 && made.halls.length <= 3);
    before += mustPass(plain).length;
    after += mustPass(layout).length;
  }
  assert.ok(before >= 40, `the plain levels have rooms no route avoids (${before})`);
  assert.ok(after * 10 <= before, `nearly every one can be avoided: ${before} -> ${after}`);
});

test("the same seed carves the same maze, and more loops add more halls", async () => {
  const configurator = await load();
  let more = 0;
  for (let seed = 1; seed <= 10; seed += 1) {
    const one = build(configurator, levelGen(seed), { loops: 1 });
    assert.deepEqual(build(configurator, levelGen(seed), { loops: 1 }).layout.terrain, one.layout.terrain);
    assert.equal(one.made.halls.length, 1);
    if (build(configurator, levelGen(seed), { loops: 4 }).made.halls.length > 1) more += 1;
  }
  assert.equal(more, 10);
});

test("a hall joins two different rooms and enters no third", async () => {
  const configurator = await load();
  for (let seed = 1; seed <= 20; seed += 1) {
    const { made, layout } = build(configurator, levelGen(seed), { loops: 4 });
    for (const { from, to, path } of made.halls) {
      assert.notEqual(from, to);
      const others = layout.rooms.filter((room) => room.id !== from && room.id !== to);
      assert.ok(path.every(({ x, y }) => others.every((room) => !inside(room, x, y))), `seed ${seed} ${from}-${to}`);
      assert.ok(path.every(({ x, y }) => layout.terrain[y * layout.width + x] === "floor"));
    }
  }
});

test("a hall takes the long way around a tall room, though cutting through it is shorter", async () => {
  const { composeMaze } = await import("../../../packages/runtime/src/personas/configurator/maze-shape.js");
  const rooms = [{ id: "A", x: 2, y: 9, width: 3, height: 3 }, { id: "M", x: 8, y: 4, width: 3, height: 13 }, { id: "B", x: 14, y: 9, width: 3, height: 3 }];
  const floor = new Set();
  for (const room of rooms) for (let y = room.y; y < room.y + room.height; y += 1) for (let x = room.x; x < room.x + room.width; x += 1) floor.add(`${x},${y}`);
  for (const x of [5, 6, 7, 11, 12, 13]) floor.add(`${x},10`);
  let state = 1;
  const { halls } = composeMaze({ width: 19, height: 21, rooms, from: { x: 2, y: 10 }, to: { x: 16, y: 10 }, loops: 1,
    isFloor: (x, y) => floor.has(`${x},${y}`), canCarve: () => true, open: (x, y) => floor.add(`${x},${y}`),
    random: () => { state = (state * 16807) % 2147483647; return state / 2147483647; } });
  assert.deepEqual(halls.map(({ from, to }) => [from, to]), [["A", "B"]]);
  assert.ok(halls[0].path.every(({ x, y }) => !inside(rooms[1], x, y)));
});

test("dead ends are blind: each adds floor that leads nowhere", async () => {
  const configurator = await load();
  let made = 0;
  for (let seed = 1; seed <= 10; seed += 1) {
    const without = build(configurator, levelGen(seed), { loops: 1 });
    const withEnds = build(configurator, levelGen(seed), { loops: 1, dead_ends: 3 });
    made += withEnds.made.deadEnds.length;
    const { width, terrain } = withEnds.layout;
    for (const cells of withEnds.made.deadEnds) {
      const tip = cells.at(-1);
      let floor = 0;
      for (let dy = -1; dy <= 1; dy += 1) for (let dx = -1; dx <= 1; dx += 1) if ((dx || dy) && terrain[(tip.y + dy) * width + tip.x + dx] === "floor") floor += 1;
      assert.ok(floor <= 2, `seed ${seed}: the tip opens on nothing but its own hall`);
    }
    assert.deepEqual(mustPass(withEnds.layout), mustPass(without.layout));
  }
  assert.ok(made >= 20, `${made} of 30`);
});

test("no divider stands on the ways around", async () => {
  const configurator = await load();
  let inTheWay = 0;
  for (let seed = 1; seed <= 40; seed += 1) {
    const { layout } = build(configurator, levelGen(seed), { loops: 3 });
    const ways = new Set(configurator.mazeOpenCells(layout, {}).map(({ x, y }) => `${x},${y}`));
    const onWays = (dividers) => dividers.filter(({ x, y }) => ways.has(`${x},${y}`));
    assert.deepEqual(onWays(layout.interiorBarriers), [], `seed ${seed}`);
    if (onWays(configurator.generateGridLayoutFromInput(levelGen(seed)).value.interiorBarriers).length > 0) inTheWay += 1;
  }
  assert.ok(inTheWay > 0, "some plain level has a divider there, or this test proves nothing");
});

test("nothing opens beside a portal but its approach", async () => {
  const configurator = await load();
  for (let seed = 1; seed <= 40; seed += 1) {
    const { layout } = build(configurator, levelGen(seed), { loops: 6, dead_ends: 6 });
    const plain = configurator.generateGridLayoutFromInput(levelGen(seed)).value;
    const doors = ({ terrain, width }) => ["spawn", "exit"].map((kind) => terrain.indexOf(kind))
      .map((at) => [at - width, at - 1, at + 1, at + width].filter((next) => terrain[next] === "floor").length);
    assert.deepEqual(doors(layout), doors(plain), `seed ${seed}`);
  }
});

test("the report counts a standing barrier: a room whose way around is walled off must be passed", async () => {
  const configurator = await load();
  // Spawn room A, middle room B, exit room C in a row, and a hall along the top from A to C.
  const rows = ["###########", "#.........#", "#.#######.#", "#.........#", "###########"];
  const layout = { width: 11, height: 5, terrain: rows.join("").split("").map((cell) => (cell === "." ? "floor" : "wall")),
    spawnApproach: { x: 1, y: 3 }, exitApproach: { x: 9, y: 3 }, entryRoomId: "A", exitRoomId: "C",
    rooms: [{ id: "A", x: 1, y: 3, width: 2, height: 1 }, { id: "B", x: 4, y: 3, width: 3, height: 1 }, { id: "C", x: 8, y: 3, width: 2, height: 1 }] };
  const report = [{ tactic: "shrine", applied: true }, { tactic: "maze", applied: true, halls: [] }];
  const barrier = { category: "barrier", position: { x: 5, y: 1 }, capabilities: { blocksMovement: true, canMove: false } };
  const row = (actors) => configurator.finishMaze({ report, layout, actors })[1];
  assert.deepEqual([row([]).avoidable, row([]).mustPass], [["B"], []]);
  assert.deepEqual([row([barrier]).avoidable, row([barrier]).mustPass], [[], ["B"]]);
  assert.deepEqual(row([{ ...barrier, category: "warden" }]).avoidable, ["B"], "a creature can move or fall");
});

test("a floor budget leaves no floor to add, so the level stays as budgeted", async () => {
  const configurator = await load();
  const input = levelGen(3, { walkableTilesTarget: 180 });
  const plain = configurator.generateGridLayoutFromInput(input);
  assert.equal(plain.ok, true, JSON.stringify(plain.errors));
  const { layout, made } = build(configurator, input, { loops: 3 });
  assert.deepEqual(layout.terrain, plain.value.terrain);
  assert.equal(made.halls.length, 0);
});

test("fitMaze drops dead ends, then halls, until the Allocator approves", async () => {
  const configurator = await load();
  const plan = configurator.planMaze({ tactics: [{ tactic: "maze", params: { loops: 3, dead_ends: 2 } }] });
  assert.deepEqual(plan, { loops: 3, deadEnds: 2 });
  assert.deepEqual(configurator.fitMaze({ maze: plan, affordable: () => true }), { loops: 3, deadEnds: 2 });
  assert.deepEqual(configurator.fitMaze({ maze: plan, affordable: ({ loops, deadEnds }) => loops + deadEnds <= 2 }),
    { loops: 2, deadEnds: 0, wanted: { loops: 3, deadEnds: 2 } });
  assert.deepEqual(configurator.fitMaze({ maze: plan, affordable: () => false }), { loops: 0, deadEnds: 0, wanted: { loops: 3, deadEnds: 2 } });
  assert.equal(configurator.fitMaze({ maze: null, affordable: () => true }), null);
});

test("bad params are refused, one maze a level", async () => {
  const configurator = await load();
  for (const [params, pattern] of [[{ loops: 0 }, /loops/], [{ loops: 7 }, /loops/], [{ dead_ends: 7 }, /dead_ends/], [{ rooms: 2 }, /unknown param rooms/], [{ loops: 1.5 }, /loops/]]) {
    assert.throws(() => configurator.planMaze({ tactics: [{ tactic: "maze", params }] }), pattern);
    assert.match(configurator.validateTactics([{ tactic: "maze", params }], {}).join(), pattern);
  }
  assert.deepEqual(configurator.validateTactics([{ tactic: "maze" }], {}), []);
  assert.match(configurator.validateTactics([{ tactic: "maze" }, { tactic: "maze" }], {}).join(), /one maze/);
});

// ## TODO: Test Permutations
// - corridorWidth 2; two rooms only (no inner room); a room wedged in a corner; blocking hazards beside a hall; large rooms.
