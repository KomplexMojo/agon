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
  // The diagonal past the partner is closed (core refuses a corner cut), so it sidesteps.
  assert.deepEqual(actions.map(({ kind, params }) => ({ kind, params })), [{ kind: "move", params: { target: { x: 2, y: 3 } } }]);
});

test("with no free step that closes in, the delver still proposes something", async () => {
  const actions = await propose({ self: actor("d-1", 1, 2), others: [actor("w-1", 1, 1)], baseTiles, exit: { x: 1, y: 1 } });
  assert.ok(actions.length > 0, "never an empty turn");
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

// ## TODO: Test Permutations
// - the alternative step is diagonal only when both orthogonal neighbours are open
// - every motivation that walks to the exit (exploring, stealthy, friendly) steps round a plugged route
// - a fully boxed-in delver proposes wait
