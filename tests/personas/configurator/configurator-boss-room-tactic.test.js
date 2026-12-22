/**
 * #983 — the `boss_room` tactic, Configurator policy: one room is enlarged before the level is
 * carved, a chosen warden is seated in it, and `bypass=true` keeps a way past it. A level that
 * asks for no boss room is untouched.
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

const warden = (id, kind = "fire") => ({ id, category: "warden", alignment: "dungeon", motivations: ["stationary"],
  affinities: [{ kind, expression: "push", stacks: 1, intensity: 1 }] });

function floorOf(layout, room) {
  let count = 0;
  for (let y = room.y; y < room.y + room.height; y += 1) {
    for (let x = room.x; x < room.x + room.width; x += 1) if (layout.terrain[y * layout.width + x] === "floor") count += 1;
  }
  return count;
}

// Independent of the code under test: king moves over floor, walls and `blocked` closed.
function reachesExit(layout, room, blocked = new Set()) {
  const { width, height, terrain, spawnApproach: from, exitApproach: to } = layout;
  const inside = (x, y) => x >= room.x && x < room.x + room.width && y >= room.y && y < room.y + room.height;
  const seen = new Set([`${from.x},${from.y}`]);
  const queue = [from];
  for (const at of queue) {
    if (at.x === to.x && at.y === to.y) return true;
    for (let dy = -1; dy <= 1; dy += 1) {
      for (let dx = -1; dx <= 1; dx += 1) {
        const x = at.x + dx;
        const y = at.y + dy;
        const key = `${x},${y}`;
        if (x < 0 || y < 0 || x >= width || y >= height || seen.has(key) || blocked.has(key)) continue;
        if (terrain[y * width + x] !== "floor" || inside(x, y)) continue;
        seen.add(key);
        queue.push({ x, y });
      }
    }
  }
  return false;
}

function shape(configurator, input, params) {
  const tactics = [{ tactic: "boss_room", params }];
  const base = configurator.generateGridLayoutFromInput(input);
  assert.equal(base.ok, true, JSON.stringify(base.errors));
  const focal = configurator.planBossRoom({ tactics, layout: base.value, seed: input.seed });
  const built = configurator.generateGridLayoutFromInput(input, { focal });
  assert.equal(built.ok, true, JSON.stringify(built.errors));
  return { base: base.value, focal, layout: built.value, room: built.value.rooms.find((entry) => entry.id === focal.roomId), tactics };
}

test("no boss_room, no plan: the layout is byte-identical to one that never heard of it", async () => {
  const configurator = await load();
  const base = configurator.generateGridLayoutFromInput(levelGen(7)).value;
  assert.equal(configurator.planBossRoom({ tactics: [{ tactic: "ambush" }], layout: base, seed: 7 }), null);
  assert.equal(configurator.planBossRoom({ tactics: undefined, layout: base, seed: 7 }), null);
  assert.equal(JSON.stringify(configurator.generateGridLayoutFromInput(levelGen(7), { focal: null }).value), JSON.stringify(base));
});

test("the boss room is the largest room, by floor, over 40 seeds; entry and exit rooms do not move", async () => {
  const configurator = await load();
  for (let seed = 1; seed <= 40; seed += 1) {
    const { base, layout, room, focal } = shape(configurator, levelGen(seed), {});
    const others = layout.rooms.filter((entry) => entry.id !== room.id).map((entry) => floorOf(layout, entry));
    assert.ok(floorOf(layout, room) > Math.max(...others), `seed ${seed}: ${floorOf(layout, room)} vs ${others}`);
    assert.deepEqual([layout.entryRoomId, layout.exitRoomId], [base.entryRoomId, base.exitRoomId], `seed ${seed}`);
    assert.ok(![layout.entryRoomId, layout.exitRoomId].includes(focal.roomId), `seed ${seed}: an unnamed room is a middle one`);
  }
});

test("bypass=true always leaves a way to the exit that avoids the room, clear of dividers", async () => {
  const configurator = await load();
  let blockedBefore = 0;
  for (let seed = 1; seed <= 40; seed += 1) {
    const plain = shape(configurator, levelGen(seed), {});
    if (!reachesExit(plain.layout, plain.room)) blockedBefore += 1;
    const { layout, room } = shape(configurator, levelGen(seed), { bypass: "true" });
    const dividers = new Set((layout.interiorBarriers || []).map(({ x, y }) => `${x},${y}`));
    assert.equal(reachesExit(layout, room, dividers), true, `seed ${seed}`);
  }
  assert.ok(blockedBefore > 0, "without bypass some boss rooms cannot be avoided, or this test proves nothing");
});

test("furniture stays off the way past: no divider or pickup cage stands on it", async () => {
  const configurator = await load();
  let nearDividers = 0;
  for (let seed = 1; seed <= 40; seed += 1) {
    const { layout, focal } = shape(configurator, levelGen(seed), { bypass: "true" });
    const cells = configurator.bossRoomBypassCells(layout, focal);
    assert.ok(cells.length > 0, `seed ${seed}`);
    const way = new Set(cells.map(({ x, y }) => `${x},${y}`));
    assert.deepEqual(layout.interiorBarriers.filter(({ x, y }) => way.has(`${x},${y}`)), [], `seed ${seed}`);
    // Without the way reserved, this same level would put a divider on it.
    const plain = shape(configurator, levelGen(seed), {}).layout.interiorBarriers;
    if (plain.some(({ x, y }) => way.has(`${x},${y}`))) nearDividers += 1;
  }
  assert.ok(nearDividers > 0, "some way crosses a divider's cell, or this test proves nothing");

  const terrain = Array.from({ length: 81 }, (_, index) => (index % 9 > 0 && index % 9 < 8 && index > 8 && index < 72 ? "floor" : "wall"));
  const open = { width: 9, height: 9, terrain, spawnApproach: { x: 1, y: 1 }, exitApproach: { x: 7, y: 7 } };
  const gem = [{ id: "gem", position: { x: 4, y: 4 } }];
  assert.ok(configurator.buildResourceEnclosureBarrierActorsForResources(open, gem).length > 0, "a cage stands in the open");
  assert.deepEqual(configurator.buildResourceEnclosureBarrierActorsForResources(open, gem, { keepOpen: [{ x: 3, y: 3 }] }), []);
});

test("an explicit floor budget is kept exactly, and the boss room takes the largest share of it", async () => {
  const configurator = await load();
  for (let seed = 1; seed <= 20; seed += 1) {
    const input = levelGen(seed, { walkableTilesTarget: 260 });
    const { layout, room } = shape(configurator, input, { bypass: "true", size: 2 });
    assert.equal(layout.terrain.filter((cell) => cell === "floor").length, 260, `seed ${seed}`);
    const others = layout.rooms.filter((entry) => entry.id !== room.id).map((entry) => floorOf(layout, entry));
    assert.ok(floorOf(layout, room) > Math.max(...others), `seed ${seed}: ${floorOf(layout, room)} vs ${others}`);
    assert.equal(reachesExit(layout, room), true, `seed ${seed}`);
  }
});

test("room= takes centre, exit, between or an id; an unknown one is refused", async () => {
  const configurator = await load();
  const base = configurator.generateGridLayoutFromInput(levelGen(3)).value;
  const plan = (params) => configurator.planBossRoom({ tactics: [{ tactic: "boss_room", params }], layout: base, seed: 3 });
  assert.equal(plan({ room: "exit" }).roomId, base.exitRoomId);
  assert.equal(plan({ room: "R1" }).roomId, "R1");
  const gap = (room) => Math.abs(room.x + room.width / 2 - 15.5) + Math.abs(room.y + room.height / 2 - 15.5);
  const middle = base.rooms.filter((room) => ![base.entryRoomId, base.exitRoomId].includes(room.id));
  assert.equal(gap(base.rooms.find((room) => room.id === plan({ room: "centre" }).roomId)), Math.min(...middle.map(gap)));
  assert.throws(() => plan({ room: "R99" }), /no room "R99"/);
});

test("the leader is the dearest free warden by the Allocator's price, else by name; it sits in the room", async () => {
  const configurator = await load();
  const { layout, room, tactics, focal } = shape(configurator, levelGen(5), {});
  const actors = [warden("a"), warden("b"), warden("c")];
  const compile = (list, extra = {}) => configurator.compileTactics({ tactics: list, layout, focal, actors, seed: 5,
    tokenCosts: { a: 90, b: 400, c: 120 }, ...extra });
  const { report, placement } = compile(tactics);
  assert.equal(report[0].applied, true);
  assert.equal(report[0].leader, "b");
  assert.equal(report[0].room, room.id);
  assert.ok(placement.some((entry) => entry.subject.ref === "b" && entry.near.target.ref === room.id && entry.near.distance === 0));
  assert.equal(compile([{ tactic: "boss_room", params: { leader: "c" } }]).report[0].leader, "c");
  assert.throws(() => compile([{ tactic: "boss_room", params: { leader: "nobody" } }]), /no warden "nobody"/);
  // An ambush listed first still leaves the boss for the boss room.
  const mixed = compile([{ tactic: "ambush", params: { guards: 2, resources: 0 } }, ...tactics]);
  assert.deepEqual(mixed.report.map((row) => row.tactic), ["ambush", "boss_room"]);
  assert.deepEqual([mixed.report[0].guards, mixed.report[1].leader], [["a", "c"], "b"]);
  // A warden the author placed by hand is not taken.
  const placed = [{ label: "x", subject: { kind: "warden", ref: "b" }, near: { target: { kind: "marker", ref: "exit" }, distance: 1 } }];
  assert.equal(compile(tactics, { placement: placed }).report[0].leader, "c");
});

test("minions, hazards and loot go in the room, of the leader's kind unless kind= says otherwise", async () => {
  const configurator = await load();
  const { layout, room, focal } = shape(configurator, levelGen(9), {});
  const run = (params) => configurator.compileTactics({ layout, focal, actors: [warden("boss", "water")], seed: 9,
    resources: [{ id: "gem" }, { id: "coin" }], tactics: [{ tactic: "boss_room", params }] });
  const { report: [row], actors, hazards, placement } = run({ minions: 2, hazards: 2, resources: 1 });
  assert.equal(row.minions.length, 2);
  assert.equal(actors.length, 2);
  assert.ok(actors.every((actor) => actor.leader === "boss"));
  assert.deepEqual(row.hazards.map(({ kind }) => kind), ["water", "water"]);
  assert.equal(hazards.length, 2);
  assert.deepEqual(row.resources, ["gem"]);
  const inRoom = (ref) => placement.some((entry) => entry.subject.ref === ref && entry.near.target.kind === "room"
    && entry.near.target.ref === room.id && entry.near.distance === 0);
  for (const id of ["boss", "gem", ...row.minions.map((entry) => entry.id), ...row.hazards.map((entry) => entry.id)]) assert.ok(inRoom(id), id);
  assert.deepEqual(run({ hazards: 1, kind: "dark" }).report[0].hazards.map(({ kind }) => kind), ["dark"]);
  assert.match(run({ resources: 3 }).report[0].note, /2 of 3 resources/);
});

test("a level with no free warden, or a second boss room, is reported and never refused", async () => {
  const configurator = await load();
  const { layout, tactics } = shape(configurator, levelGen(2), {});
  const none = configurator.compileTactics({ tactics, layout, actors: [], seed: 2 });
  assert.equal(none.report[0].applied, false);
  assert.match(none.report[0].note, /no free warden/);
  const two = configurator.compileTactics({ tactics: [...tactics, ...tactics], layout, actors: [warden("a"), warden("b")], seed: 2 });
  assert.deepEqual(two.report.map((row) => row.applied), [true, false]);
  assert.match(two.report[1].note, /one boss room/);
});

test("a boss room shrinks step by step until the rooms share affords it, and says so", async () => {
  const configurator = await load();
  const tried = [];
  const fit = (approve) => configurator.fitBossRoom({ focal: { roomId: "R1", size: 3 },
    affordable: (focal) => { tried.push(focal.size); return approve(focal.size); } });
  assert.deepEqual(fit((size) => size <= 1), { roomId: "R1", size: 1, wanted: 3 });
  assert.deepEqual(tried, [3, 2, 1]);
  assert.deepEqual(fit(() => true), { roomId: "R1", size: 3 });
  assert.deepEqual(fit(() => false), { roomId: "R1", size: 0, wanted: 3 });
});

test("the exit room cannot be bypassed, and the finished level says whether the room can be avoided", async () => {
  const configurator = await load();
  const report = (params) => {
    const { layout, tactics, focal } = shape(configurator, levelGen(4), params);
    const compiled = configurator.compileTactics({ tactics, layout, focal, actors: [warden("a")], seed: 4 });
    return configurator.finishBossRoom({ report: compiled.report, layout, actors: [] })[0];
  };
  const exit = report({ room: "exit", bypass: "true" });
  assert.equal(exit.avoidable, false);
  assert.match(exit.note, /cannot be bypassed/);
  assert.equal(report({ bypass: "true" }).avoidable, true);
});

test("params are checked before the build, for a plan the model wrote", async () => {
  const configurator = await load();
  const check = (params, counts = { wardens: 1, resources: 1 }) => configurator.validateTactics([{ tactic: "boss_room", params }], counts).join(";");
  assert.equal(check({ room: "centre", size: 2, minions: 3, hazards: 1, resources: 1, bypass: "true", kind: "fire" }), "");
  assert.match(check({ size: 0 }), /size/);
  assert.match(check({ size: 9 }), /size/);
  assert.match(check({ minions: -1 }), /minions/);
  assert.match(check({ bypass: "maybe" }), /bypass/);
  assert.match(check({ mood: 1 }), /unknown param mood/);
  assert.match(check({}, { wardens: 0, resources: 0 }), /needs 1 warden/);
  assert.match(check({ resources: 2 }), /needs 2 resource/);
  assert.match(configurator.validateTactics([{ tactic: "boss_room" }, { tactic: "boss_room" }], { wardens: 2 }).join(";"), /one boss_room/);
});

// ## TODO: Test Permutations
// - corridorWidth 2 and 3 with bypass; a level with two rooms (the boss room is an end room);
//   room=entry; size 4 on a level with no space; a room-relative authored hazard inside the boss room.
