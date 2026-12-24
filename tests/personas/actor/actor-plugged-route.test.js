"use strict";

// #368: an attacking delver whose shortest walk is plugged by its own partner must not
// fall silent. When the next tile of the shortest terrain route is taken, the Actor takes
// another free first step that still closes in, as #359 does for a plugged corridor.

const assert = require("node:assert/strict");

async function propose({ self, others = [], unseen = [], baseTiles, exit }) {
  const [{ createActorPersona }, { TickPhases }] = await Promise.all([
    import("../../../packages/runtime/src/personas/actor/persona.js"),
    import("../../../packages/runtime/src/personas/_shared/tick-state-machine.mts"),
  ]);
  const persona = createActorPersona({ clock: () => "2026-10-18T00:00:00.000Z" });
  // Tile kinds as the runner observes them: 0 is free floor; walls and every actor's cell are 1.
  const kinds = baseTiles.map((row, y) => [...row].map((cell, x) =>
    cell !== "." || [self, ...others, ...unseen].some((other) => other.position.x === x && other.position.y === y) ? 1 : 0));
  const observation = { actors: [self, ...others], tiles: { baseTiles, kinds }, exit };
  const payload = { actorId: self.id, observation, baseTiles, initialState: { actors: [self, ...others] } };
  persona.advance({ phase: TickPhases.OBSERVE, event: "observe", payload, tick: 1 });
  persona.advance({ phase: TickPhases.DECIDE, event: "decide", payload, tick: 1 });
  return persona.advance({ phase: TickPhases.DECIDE, event: "propose", payload, tick: 1 }).actions;
}

const actor = (id, x, y, overrides = {}) => ({
  id, category: "delver", alignment: "external", lifecycle: "alive", position: { x, y },
  capabilities: { canMove: true, canCast: true, canEquip: true, canTake: true, canExit: true },
  motivations: ["attacking"], affinities: [{ kind: "corrode", expression: "push", stacks: 3 }],
  activeAffinityKey: "corrode:push", vitals: { mana: { current: 30, max: 30, regen: 0 } }, ...overrides,
});

// The two-v-two shape: a wall on the left, the partner straight ahead, and the exit
// approach beyond it held by two wardens the delver cannot see in the dark (their cells
// are still taken). Nothing hostile is in sight, so the walk to the exit is all it has.
const baseTiles = ["#E###", "#...#", "#...#", "#...#", "#####"];

test("a delver whose straight route is plugged by its partner steps round it", async () => {
  const actions = await propose({ self: actor("d-1", 1, 3), others: [actor("d-2", 1, 2)],
    unseen: [actor("w-1", 1, 1, { alignment: "dungeon" }), actor("w-2", 2, 1, { alignment: "dungeon" })],
    baseTiles, exit: { x: 1, y: 1 } });
  // No way round the actors is open, so it squeezes past the partner (#1147), as core allows.
  assert.deepEqual(actions.map(({ kind, params }) => ({ kind, params })), [{ kind: "move", params: { target: { x: 2, y: 2 } } }]);
});

test("with no free step that closes in, the delver still proposes something", async () => {
  const actions = await propose({ self: actor("d-1", 1, 2), others: [actor("w-1", 1, 1)], baseTiles, exit: { x: 1, y: 1 } });
  assert.ok(actions.length > 0, "never an empty turn");
});

// #1147: core lets an actor step diagonally between two others; the Actor keeps clear of a wall's or a raised barrier's corner.
const squeeze = ["##E##", "#...#", "#...#", "#...#", "#####"];
const line = (tiles) => ({ self: actor("d-1", 1, 3, { motivations: ["exploring"] }), baseTiles: tiles, exit: { x: 2, y: 1 },
  unseen: [actor("w-1", 1, 2, { alignment: "dungeon" }), actor("w-2", 2, 3, { alignment: "dungeon" })] });

test("with no other way open, it squeezes between two actors", async () => {
  const actions = await propose(line(squeeze));
  assert.deepEqual(actions.map(({ kind, params }) => [kind, params.target]), [["move", { x: 2, y: 2 }]]);
});

test("it does not squeeze past a wall's corner", async () => {
  const actions = await propose(line(["##E##", "#...#", "##..#", "#...#", "#####"]));
  assert.ok(!actions.some(({ kind, params }) => kind === "move" && params.target.x === 2 && params.target.y === 2), JSON.stringify(actions));
});

for (const motivations of [["stealthy"], ["friendly"], ["exploring"]]) {
  test(`${motivations.join("+")}: a dead end beside a clear way is not taken for a way`, async () => {
    const tiles = ["#E####", "#...##", "#....#", "#..#.#", "######"];
    let at = { x: 4, y: 2 };
    for (let turn = 0; turn < 6; turn += 1) {
      const [action] = await propose({ self: actor("d-1", at.x, at.y, { motivations }),
        others: [actor("ally", 2, 1)], baseTiles: tiles, exit: { x: 1, y: 1 } });
      if (action.kind === "move") at = action.params.target;
    }
    assert.ok(at.x === 1 && at.y <= 1, JSON.stringify(at));
  });
}

test("a raised barrier shuts the corner, and an open way round is kept to", async () => {
  const { findPath } = await import("../../../packages/runtime/src/personas/actor/proposal-helpers.js");
  const kinds = (cells) => squeeze.map((row, y) => [...row].map((cell, x) => cells[`${x},${y}`] ?? (cell === "." ? 0 : 1)));
  const path = (cells) => findPath({ x: 1, y: 3 }, { x: 2, y: 1 }, kinds(cells), squeeze)?.map(({ x, y }) => `${x},${y}`);
  assert.deepEqual(path({ "1,2": 1, "2,3": 1 }), ["1,3", "2,2", "2,1"], "between two actors");
  assert.deepEqual(path({ "1,2": 1 })?.[1], "2,3", "one actor: round it, not past its corner");
  assert.notEqual(path({ "1,2": 2, "2,3": 1 })?.[1], "2,2", "a raised barrier's corner stays shut");
});

// A wide room whose corridor to the exit is held, with a barrier across the straight line to it.
// Walked turn after turn, each step from where the last one ended, as the runner would.
const held = ["#####E###", "#####.###", "#####.###", "#.......#", "#.......#", "#.......#", "#########"];
async function walk(motivations, { from, barriers, holder, turns = 24 }) {
  const wall = barriers.map(([x, y], index) => actor(`barrier-${index}`, x, y, { alignment: "dungeon", motivations: [],
    affinities: [], capabilities: { canMove: false, blocksMovement: true, blocksSight: true } }));
  const holders = holder.map(([x, y], index) => actor(`w-${index}`, x, y, { alignment: "dungeon" }));
  let at = { x: from[0], y: from[1] };
  const steps = [];
  for (let turn = 0; turn < turns; turn += 1) {
    const [action] = await propose({ self: actor("d-1", at.x, at.y, { motivations }), unseen: [...wall, ...holders],
      baseTiles: held, exit: { x: 5, y: 1 } });
    if (action.kind === "move") at = action.params.target;
    steps.push(`${at.x},${at.y}`);
  }
  return steps;
}

for (const motivations of [["exploring"], ["stealthy"], ["friendly"], ["attacking"], ["exploring", "attacking"], ["exploring", "goal_oriented"]]) {
  test(`${motivations.join("+")}: a held corridor is walked up to, not paced in front of`, async () => {
    const steps = await walk(motivations, { from: [5, 5], barriers: [[2, 4], [3, 4], [4, 4], [5, 4], [6, 4], [7, 4]], holder: [[5, 2]] });
    assert.deepEqual([...new Set(steps.slice(-8))], ["5,3"], `ends beside the holder and stays: ${steps.join(" ")}`);
  });

  test(`${motivations.join("+")}: a way sealed by barriers ends in a wait beside them`, async () => {
    const steps = await walk(motivations, { from: [2, 5], barriers: [[4, 3], [4, 4], [5, 4], [6, 4], [6, 3]], holder: [] });
    assert.equal(new Set(steps.slice(-8)).size, 1, `it does not pace: ${steps.join(" ")}`);
  });
}

test("it stops facing the holder, not round a corner where it cannot see it", async () => {
  // The holder stands at (2,2); a barrier at (2,3) closes the diagonal from (3,3) to it.
  const tiles = ["##E####", "##.####", "##...##", "#....##", "#....##", "#######"];
  const holder = actor("w-1", 2, 2, { alignment: "dungeon" });
  const barrier = actor("b-1", 2, 3, { alignment: "dungeon", motivations: [], capabilities: { canMove: false, blocksMovement: true } });
  let at = { x: 3, y: 4 };
  for (let turn = 0; turn < 8; turn += 1) {
    const [action] = await propose({ self: actor("d-1", at.x, at.y), unseen: [holder, barrier], baseTiles: tiles, exit: { x: 2, y: 1 } });
    if (action.kind === "move") at = action.params.target;
  }
  assert.deepEqual(at, { x: 3, y: 2 });
});

// #1106: room furniture beside a plugged way out. Planned on the authored tiles the route ran through
// the barriers, and the sidestep it fell back on swapped between two cells. Here a
// column of barriers with a gap at its lower end stands across the room, and the corridor out is held.
test("a plugged route is planned round furniture that will not move", async () => {
  const tiles = ["##########", "#.....####", "#.....####", "#........E", "#.....####", "#.....####", "##########"];
  const furniture = [[4, 1], [4, 2], [4, 3], [4, 4]].map(([x, y], index) => actor(`b${index}`, x, y, { category: "barrier",
    alignment: "dungeon", motivations: [], affinities: [], capabilities: { canMove: false } }));
  let at = { x: 3, y: 3 };
  const trail = [];
  for (let turn = 0; turn < 8; turn += 1) {
    const [action] = await propose({ self: actor("d-1", at.x, at.y, { motivations: ["exploring"] }), others: furniture,
      unseen: [actor("w-1", 7, 3, { alignment: "dungeon" })], baseTiles: tiles, exit: { x: 8, y: 3 } });
    if (action.kind === "move") at = action.params.target;
    trail.push(`${at.x},${at.y}`);
  }
  assert.equal(trail.at(-1), "6,3", `it closes in on whoever holds the way: ${trail.join(" ")}`);
});

test("a trap with someone standing on it is not furniture", async () => {
  // Two ways to the exit, both held; the short one by a warden on a walkable trap, who will move on.
  const tiles = ["#########", "#.......E", "#.#####.#", "#.......#", "#########"];
  const trap = actor("t-1", 4, 1, { category: "hazard", alignment: "dungeon", motivations: [],
    capabilities: { canMove: false, blocksMovement: false } });
  const [action] = await propose({ self: actor("d-1", 2, 1, { motivations: ["exploring"] }),
    others: [trap, actor("w-1", 4, 1, { alignment: "dungeon" })], unseen: [actor("w-2", 4, 3, { alignment: "dungeon" })],
    baseTiles: tiles, exit: { x: 7, y: 1 } });
  assert.deepEqual(action.params.target, { x: 3, y: 1 });
});

test("a way shut by furniture alone is walked up to, then waited at", async () => {
  const tiles = ["#E#####", "#.....#", "#.....#", "#.....#", "#######"];
  const row = [1, 2, 3, 4, 5].map((x) => actor(`b${x}`, x, 2, { category: "barrier", alignment: "dungeon", motivations: [],
    affinities: [], capabilities: { canMove: false } }));
  let at = { x: 3, y: 3 };
  const trail = [];
  for (let turn = 0; turn < 8; turn += 1) {
    const [action] = await propose({ self: actor("d-1", at.x, at.y, { motivations: ["exploring"] }), others: row,
      baseTiles: tiles, exit: { x: 1, y: 1 } });
    if (action.kind === "move") at = action.params.target;
    trail.push(`${at.x},${at.y}`);
  }
  assert.equal(new Set(trail.slice(-4)).size, 1, trail.join(" "));
});

for (const motivations of [["exploring"], ["friendly"], ["stealthy"], ["attacking"]]) {
  test(`${motivations.join("+")}: an actor still on its start tile walks up to a held way too`, async () => {
    // The start tile is a portal nobody may step onto, so the walk must not ask whether it is open.
    const tiles = ["##########", "#S......E#", "##########"];
    const [action] = await propose({ self: actor("d-1", 1, 1, { motivations }), others: [],
      unseen: [actor("d-2", 4, 1)], baseTiles: tiles, exit: { x: 7, y: 1 } });
    assert.deepEqual(action.params?.target, { x: 2, y: 1 });
  });
}

// ## TODO: Test Permutations
// - the alternative step is diagonal only when both orthogonal neighbours are open
// - every motivation that walks to the exit (exploring, stealthy, friendly) steps round a plugged route
// - a fully boxed-in delver proposes wait
