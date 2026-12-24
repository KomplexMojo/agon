"use strict";

// #1105: a patrol is a clockwise circuit of the actor's own room. Rooms are furnished (#607), so
// barriers stand on the ring and the way to the next free ring cell leaves it. Judged from the
// current cell alone, a patroller off the ring went back to the nearest ring cell, the one it had
// just left: a two-cell cycle on every generated level. It now keeps the cell it is heading for.

const assert = require("node:assert/strict");

const { createPlaySession } = require("../../../packages/runtime/src/runner/play-session.js");
const { buildUnifiedLevel, viableVitals } = require("../../fixtures/ui-ascii/unified-level.mjs");

const ROOM = { id: "R1", x: 1, y: 1, width: 7, height: 5 };
const RING_CELLS = 20;
const key = ({ x, y }) => `${x},${y}`;
const onRing = ({ x, y }) => x === ROOM.x || x === ROOM.x + ROOM.width - 1 || y === ROOM.y || y === ROOM.y + ROOM.height - 1;

/** Walk one persona through `ticks` turns; core's part is only to move it where it asked. */
async function patrol({ start, blocked = [], ticks, blockedAt = () => blocked, others = [], room = ROOM, seed = 0, reload = false }) {
  const { createActorPersona } = await import("../../../packages/runtime/src/personas/actor/persona.js");
  const { TickPhases } = await import("../../../packages/runtime/src/personas/_shared/tick-state-machine.mts");
  const baseTiles = ["#########", "#.......#", "#.......#", "E.......#", "#.......#", "#.......#", "#########"];
  let persona = createActorPersona({ clock: () => "fixed" });
  let at = { ...start };
  const path = [key(at)];
  for (let tick = 0; tick < ticks; tick += 1) {
    const taken = [at, ...blockedAt(tick), ...others.map((other) => other.position)];
    const self = { id: "w", alignment: "dungeon", position: at, motivations: ["patrolling"] };
    const kinds = baseTiles.map((row, y) => [...row].map((cell, x) =>
      (cell !== "." || taken.some((entry) => entry.x === x && entry.y === y) ? 1 : 0)));
    const payload = { actorId: "w", observation: { tick, actors: [self, ...others], tiles: { kinds } }, baseTiles,
      simConfig: { seed, layout: { kind: "grid", data: { width: 9, height: 7, rooms: [room] } } }, initialState: { actors: [self] } };
    if (reload) persona = createActorPersona({ clock: () => "fixed", from: JSON.parse(JSON.stringify(persona.view())) });
    persona.advance({ phase: TickPhases.OBSERVE, event: "observe", payload, tick });
    persona.advance({ phase: TickPhases.DECIDE, event: "decide", payload, tick });
    const [action] = persona.advance({ phase: TickPhases.DECIDE, event: "propose", payload, tick }).actions;
    persona.advance({ phase: TickPhases.DECIDE, event: "cooldown", payload, tick });
    if (action?.kind === "move") at = action.params.target;
    path.push(key(at));
  }
  return path;
}

test("a patrol goes round furniture on its ring and closes the circuit", async () => {
  // Two barriers deep at the top, so the detour leaves the ring for several steps.
  const blocked = [{ x: 4, y: 1 }, { x: 4, y: 2 }, { x: 7, y: 3 }];
  const path = await patrol({ start: { x: 1, y: 1 }, blocked, ticks: 60 });
  const walked = new Set(path);
  for (let y = 1; y <= 5; y += 1) {
    for (let x = 1; x <= 7; x += 1) {
      if (!onRing({ x, y }) || blocked.some((cell) => cell.x === x && cell.y === y)) continue;
      assert.ok(walked.has(`${x},${y}`), `never reached ${x},${y}: ${path.join(" ")}`);
    }
  }
  const backAndForth = path.filter((cell, index) => index >= 2 && cell === path[index - 2]).length;
  assert.equal(backAndForth, 0, path.join(" "));
});

test("a heading that is taken on the way is passed over, not waited for", async () => {
  const path = await patrol({ start: { x: 1, y: 1 }, ticks: 10, blockedAt: (tick) => (tick >= 2 ? [{ x: 4, y: 1 }] : []) });
  assert.ok(path.includes("5,1"), path.join(" "));
  assert.ok(!path.includes("4,1"), path.join(" "));
});

test("the heading is plain data in the Actor's view: a restored persona walks the same path", async () => {
  const walk = { start: { x: 3, y: 3 }, blocked: [{ x: 4, y: 1 }, { x: 4, y: 2 }], ticks: 40 };
  assert.deepEqual(await patrol({ ...walk, reload: true }), await patrol(walk));
});

test("a way another actor holds for the moment is waited out or gone round, not turned back from every turn", async () => {
  // A corridor-wide ring: past the other actor the only way to the heading is the whole circuit back.
  const room = { id: "R1", x: 1, y: 1, width: 5, height: 3 };
  const other = { id: "o", alignment: "dungeon", position: { x: 4, y: 1 }, motivations: ["patrolling"],
    capabilities: { canMove: true, blocksMovement: true } };
  const pillar = [{ x: 2, y: 2 }, { x: 3, y: 2 }, { x: 4, y: 2 }];
  const firstSteps = new Set();
  for (let seed = 0; seed < 12; seed += 1) {
    const path = await patrol({ start: { x: 3, y: 1 }, blocked: pillar, others: [other], room, seed, ticks: 1 });
    firstSteps.add(path.at(-1) === path.at(-2) ? "wait" : "move");
  }
  assert.deepEqual([...firstSteps].sort(), ["move", "wait"]);
});

test("on a played level a patrolling warden covers its furnished ring", async () => {
  const tiles = ["##########", "S........#", "#........#", "#........#", "#........E", "##########"];
  const level = buildUnifiedLevel({ id: "patrol", tiles, approaches: { rooms: [{ id: "R1", x: 1, y: 1, width: 8, height: 4 }] }, actors: [
    { category: "delver", id: "hero", position: { x: 4, y: 2 }, vitals: viableVitals(), motivations: ["user_controlled"] },
    { category: "warden", id: "guard", position: { x: 1, y: 1 }, vitals: viableVitals(), motivations: ["patrolling"] },
    { category: "barrier", id: "wall", position: { x: 4, y: 1 },
      vitals: { durability: { current: 80, max: 80, regen: 1 } } },
  ] });
  const session = await createPlaySession(level, { fog: false });
  const cells = [];
  for (let tick = 0; tick < 2 * RING_CELLS; tick += 1) {
    await session.advance({ ticks: 1 });
    cells.push(key(session.view().actors.find((actor) => actor.id === "guard").position));
  }
  assert.ok(new Set(cells).size >= RING_CELLS - 1, cells.join(" "));
});

test("a level that names a removed patrol pattern still loads, and its patroller walks the circuit (#1111)", async () => {
  const tiles = ["##########", "S........#", "#........#", "#........#", "#........E", "##########"];
  const level = buildUnifiedLevel({ id: "old-pattern", tiles, approaches: { rooms: [{ id: "R1", x: 1, y: 1, width: 8, height: 4 }] }, actors: [
    { category: "delver", id: "hero", position: { x: 4, y: 2 }, vitals: viableVitals(), motivations: ["user_controlled"] },
    { category: "warden", id: "guard", position: { x: 1, y: 1 }, vitals: viableVitals(), motivation: { kind: "patrolling", pattern: "ping_pong" } }] });
  const session = await createPlaySession(level, { fog: false });
  const cells = new Set();
  for (let tick = 0; tick < RING_CELLS; tick += 1) {
    await session.advance({ ticks: 1 });
    cells.add(key(session.view().actors.find((actor) => actor.id === "guard").position));
  }
  assert.equal(cells.size, RING_CELLS);
});

// ## TODO: Test Permutations
// - a ring cell shut off by barriers on every side is skipped
// - a patroller knocked into another room patrols that room
// - with every ring cell out of reach it waits
