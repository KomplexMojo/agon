/**
 * #396/#398 — the Configurator's side of the plan's tactics (`directives.tactics`).
 *
 * `compileTactics` turns each tactic it knows into #301 placement constraints over the level's
 * own wardens and resources, so the placement search seats them; every tactic gets a report
 * row saying what was done with it, so an asked-for tactic is never silently dropped.
 *
 * `ambush` (#398): a room (named with `room=`, else picked from the seed) gets `resources=<n>`
 * of the level's resources and `guards=<n>` of its wardens. The guards are seated out of sight
 * of the room's doorways (core's line of sight, doorway-sight.js); with `visible=true` they
 * stand in the open within 2 of the loot instead. A room that cannot hide them all hides as
 * many as fit and seats the rest in the open, and the row says so; the level is never refused
 * for it. Guards are the level's ordinary wardens, priced as such by the Allocator. Which
 * wardens and resources: those no authored `--place` constraint names, in id order.
 *
 * `retinue` (#400): `leader=<warden id>` (else the first free warden) gets `size=<n>` (3)
 * minions composed by role from the affinity table (retinue.js), each within 2 of it. The
 * minions are new wardens returned in `actors`; the Allocator prices them, and `fitRetinues`
 * shrinks a retinue the warden share cannot afford.
 *
 * `minefield` (#418): a room on the spawn-to-exit route (`room=`, else picked from the seed)
 * gets `hazards=<n>` (4) new emit hazards of range `range=<n>` (1) seated in a cluster clear of
 * a safe line through the room, and one of the level's free resources as the reward
 * (minefield.js). The hazards are returned in `hazards`; the Allocator prices them, and
 * `fitTacticHazards` shrinks a minefield the hazard share cannot afford.
 *
 * `shrine` (#486): a room off the spawn-to-exit route (`room=`, else picked from the seed; a
 * route room when there is no other) gets `count=<n>` (1) emit hazards of a restoring kind,
 * range `range=<n>` (1), drawn from the affinity table by the seed (shrine.js). A health shrine is
 * reported as a healing well. Priced from the hazard share like a minefield's hazards.
 *
 * `maze` (#985): halls added while the level is carved (maze.js), so there is more than one way
 * through; it seats nothing, and its row says which rooms can be avoided.
 *
 * `boss_room` (#983): shapes the level too. A room is grown before carving
 * (`planBossRoom`), then its leader, minions, hazards and loot are seated in it (boss-room.js). It
 * claims its leader first, wherever it stands in the list, so an ambush never takes the boss.
 *
 * Every `room=` takes a room id or a role: `entry`, `exit`, `between` (#949) or `centre` (#983). `kind=<affinity>`
 * (#956) holds a tactic to one kind: what a minefield, shrine or retinue adds, and which of the
 * level's own wardens an ambush picks.
 */
import { hiddenRoomCells } from "./doorway-sight.js";
import { composeRetinue, leaderKind, readRetinueParams } from "./retinue.js";
import { readTacticKind, readTacticRoom } from "./tactic-params.js";
import { composeFieldHazard, composeMinefield, pickMinefieldRoom, readMinefieldParams } from "./minefield.js";
import { heldPlacementCells, levelSeats } from "./object-placement.js";
import { fitTacticsToTiles } from "./tactic-fit.js";
import { composeShrines, pickShrineRoom, readShrineParams } from "./shrine.js";
import { composeTorchFixture, composeTorches, readTorchParams } from "./torch.js";
import { leftoverCategory } from "./unified-actors.js";
import { BOSS_ROOM_TACTIC, composeBossRoom, dearestWarden, planBossRoom, readBossRoomParams } from "./boss-room.js";
import { MAZE_TACTIC, mazeRow, readMazeParams } from "./maze.js";

const NOT_APPLIED_NOTE = "recorded but not applied: the Configurator does not compile this tactic yet";
const AMBUSH_PARAMS = Object.freeze({ guards: 2, resources: 1 });
const LOOT_GUARD_DISTANCE = 2;

function withParams(entry) {
  return entry.params && Object.keys(entry.params).length > 0 ? { params: { ...entry.params } } : {};
}

/** A report row per tactic, none applied: the build's answer when no tactic is compiled. */
export function reportTactics(tactics) {
  if (!Array.isArray(tactics)) return [];
  return tactics
    .filter((entry) => entry && typeof entry.tactic === "string")
    .map((entry) => ({ tactic: entry.tactic, ...withParams(entry), applied: false, note: NOT_APPLIED_NOTE }));
}

/** #1097: `{ [guard id]: resource ids }` for the ambushes in a tactic report: the loot each guard was seated to guard. */
export function baitsOf(report) {
  return Object.fromEntries((Array.isArray(report) ? report : [])
    .filter((row) => row?.tactic === "ambush" && row.applied && row.resources.length > 0)
    .flatMap((row) => row.guards.map((id) => [id, [...row.resources]])));
}

function isWarden(actor) {
  const category = leftoverCategory(actor);
  if (category) return category === "warden";
  return actor?.alignment === "dungeon";
}

function isDelver(actor) {
  return leftoverCategory(actor) === "delver";
}

function readCount(params, name) {
  if (params[name] === undefined) return AMBUSH_PARAMS[name];
  const value = Number(params[name]);
  if (!Number.isSafeInteger(value) || value < 0) throw new Error(`tactic ambush: ${name} must be a whole number >= 0.`);
  return value;
}

function readAmbushParams(params = {}) {
  const unknown = Object.keys(params).filter((name) => !["guards", "resources", "room", "visible", "kind"].includes(name));
  if (unknown.length > 0) throw new Error(`tactic ambush: unknown param ${unknown.join(", ")} (guards, resources, room, visible, kind).`);
  const visible = params.visible === undefined ? false : String(params.visible);
  if (![false, "true", "false"].includes(visible)) throw new Error("tactic ambush: visible must be true or false.");
  return {
    guards: readCount(params, "guards"),
    resources: readCount(params, "resources"),
    room: params.room === undefined ? null : String(params.room),
    visible: visible === "true",
    kind: readTacticKind("ambush", params),
  };
}

const PARAM_READERS = Object.freeze({ ambush: readAmbushParams, retinue: readRetinueParams, minefield: readMinefieldParams,
  shrine: readShrineParams, torch: readTorchParams, [BOSS_ROOM_TACTIC]: readBossRoomParams, [MAZE_TACTIC]: readMazeParams });

/**
 * #402 — check a tactic list before the build, for a plan the Configurator didn't author (the
 * LLM's). Each entry's params go through the same readers the compile uses, and the level must
 * have the wardens and resources the plan claims: a guard or a leader each takes a warden of its
 * own, and an ambush's loot takes resources. Returns the reasons it can't be used; [] is valid.
 */
export function validateTactics(tactics, { wardens = 0, resources = 0 } = {}) {
  if (!Array.isArray(tactics) || tactics.length === 0) return ["no tactics"];
  const errors = [];
  let wardensClaimed = 0;
  let resourcesClaimed = 0;
  for (const entry of tactics) {
    const read = PARAM_READERS[entry?.tactic];
    if (!read) {
      errors.push(`unknown tactic "${entry?.tactic}"`);
      continue;
    }
    try {
      const params = read(entry.params || {});
      if (entry.tactic === "ambush") {
        wardensClaimed += params.guards;
        resourcesClaimed += params.resources;
      }
      if (entry.tactic === "retinue") wardensClaimed += 1;
      if (entry.tactic === BOSS_ROOM_TACTIC) {
        wardensClaimed += 1;
        resourcesClaimed += params.resources;
      }
    } catch (error) {
      errors.push(error.message);
    }
  }
  if (tactics.filter((entry) => entry?.tactic === BOSS_ROOM_TACTIC).length > 1) errors.push("a level has one boss_room");
  if (tactics.filter((entry) => entry?.tactic === MAZE_TACTIC).length > 1) errors.push("a level has one maze");
  if (wardensClaimed > wardens) errors.push(`the plan needs ${wardensClaimed} warden(s); the level has ${wardens}`);
  if (resourcesClaimed > resources) errors.push(`the plan needs ${resourcesClaimed} resource(s); the level has ${resources}`);
  return errors;
}

/** #1247: one tactic's own params, read by the reader the compile uses; throws, naming the tactic, when they do not hold. */
export function checkTacticParams({ tactic, params = {} }) {
  const read = PARAM_READERS[tactic];
  if (!read) throw new Error(`unknown tactic "${tactic}"`);
  read(params);
}

function pickRoom(rooms, data, seed, index) {
  const nonEntry = rooms.filter((room) => room.id !== data.entryRoomId);
  const inner = nonEntry.filter((room) => room.id !== data.exitRoomId);
  const pool = inner.length > 0 ? inner : nonEntry.length > 0 ? nonEntry : rooms;
  return pool.length > 0 ? pool[(Math.abs(Math.trunc(seed)) + index) % pool.length] : null;
}

function inRoom(room) {
  return { kind: "room", ref: room.id };
}

/**
 * Compile the tactics into placement constraints. Returns `{ placement, report, actors, hazards, offRings }`:
 * the authored constraints followed by the compiled ones, one report row per tactic in order,
 * the actors the tactics add (retinue minions) and the hazards they add (minefields, shrines), and the ids of
 * the creatures the tactics seat, which the placement search keeps off the pickups' cages (#1186).
 * `hazards` are the level's authored hazards, so new ids and cells stay clear of them. `tokenCosts`
 * are the Allocator's prices by actor id, which pick a boss room's leader; `focal` is the room the
 * layout was shaped around (#983); `maze` is `{ plan, made }`, the halls asked for and carved (#985).
 */
export function compileTactics({ tactics = [], layout, actors = [], resources = [], hazards = [], placement = [], seed = 0,
  tokenCosts = {}, focal = null, maze = null } = {}) {
  if (!Array.isArray(tactics) || tactics.length === 0) return { placement, report: [], actors: [], hazards: [], offRings: [] };
  const data = layout?.data || layout || {};
  const allRooms = (Array.isArray(data.rooms) ? data.rooms : []).filter((room) => typeof room?.id === "string");
  const named = new Set((Array.isArray(placement) ? placement : [])
    .map((constraint) => constraint?.subject)
    .filter((subject) => subject && subject.ref !== "*")
    .map((subject) => `${subject.kind}:${subject.ref}`));
  const free = (kind, ids) => ids.filter((id) => !named.has(`${kind}:${id}`));
  const wardens = free("warden", actors.filter(isWarden).map((actor) => actor.id).filter((id) => typeof id === "string").sort());
  const loot = free("resource", resources.map((resource, index) => (
    typeof resource?.id === "string" && resource.id.trim() ? resource.id.trim() : `resource_${index + 1}`)));
  const claimed = new Set();
  const take = (ids, count) => {
    const picked = ids.filter((id) => !claimed.has(id)).slice(0, count);
    picked.forEach((id) => claimed.add(id));
    return picked;
  };
  const ofKind = (ids, kind) => ids.filter((id) => leaderKind(actors.find((actor) => actor?.id === id)) === kind);
  const compiled = [];
  const added = [];
  const takenIds = new Set(actors.map((actor) => actor?.id).filter((id) => typeof id === "string"));
  const addedHazards = [];
  const hazardIds = new Set([...hazards, ...(Array.isArray(data.hazards) ? data.hazards : [])]
    .map((hazard) => hazard?.id).filter((id) => typeof id === "string"));
  const hazardCells = new Set((Array.isArray(data.hazards) ? data.hazards : [])
    .filter((hazard) => Number.isFinite(hazard?.x) && Number.isFinite(hazard?.y)).map(({ x, y }) => `${x},${y}`));
  const held = heldPlacementCells(layout, { actors, hazards, resources });
  // #983: the boss room takes its leader, loot and room before the rest; the others pick elsewhere.
  const bossIndex = tactics.findIndex((entry) => entry?.tactic === BOSS_ROOM_TACTIC);
  const boss = bossIndex >= 0 ? focal ?? planBossRoom({ tactics, layout, seed }) : null;
  const elsewhere = boss ? allRooms.filter((room) => room.id !== boss.roomId) : [];
  const rooms = elsewhere.length > 0 ? elsewhere : allRooms;
  const compileBossRoom = (entry) => {
    const params = readBossRoomParams(entry.params);
    const room = allRooms.find((candidate) => candidate.id === boss?.roomId);
    if (!room) return { tactic: BOSS_ROOM_TACTIC, ...withParams(entry), applied: false, note: "this level has no rooms for a boss room" };
    const leader = params.leader
      ? actors.find((actor) => actor?.id === params.leader && isWarden(actor))
      : actors.find((actor) => actor?.id === dearestWarden(wardens, tokenCosts));
    if (params.leader && !leader) throw new Error(`tactic boss_room: no warden "${params.leader}" in this level.`);
    if (!leader) return { tactic: BOSS_ROOM_TACTIC, ...withParams(entry), applied: false, note: "this level has no free warden to be its boss" };
    claimed.add(leader.id);
    const made = composeBossRoom({ room, rooms: allRooms, params, leader, loot: take(loot, params.resources), takenIds, hazardIds, focal: boss });
    added.push(...made.minions);
    addedHazards.push(...made.hazards);
    compiled.push(...made.placement);
    return { tactic: BOSS_ROOM_TACTIC, ...withParams(entry), ...made.row };
  };
  const bossRow = bossIndex >= 0 ? compileBossRoom(tactics[bossIndex]) : null;
  const report = tactics.map((entry, index) => {
    if (entry?.tactic === BOSS_ROOM_TACTIC) {
      return index === bossIndex ? bossRow : { tactic: BOSS_ROOM_TACTIC, ...withParams(entry), applied: false, note: "a level has one boss room; the first is used" };
    }
    if (entry?.tactic === MAZE_TACTIC) {
      const first = tactics.findIndex((other) => other?.tactic === MAZE_TACTIC) === index;
      return { tactic: MAZE_TACTIC, ...withParams(entry), ...(first ? mazeRow(maze?.plan, maze?.made) : { applied: false, note: "a level has one maze; the first is used" }) };
    }
    if (entry?.tactic === "minefield") {
      const params = readMinefieldParams(entry.params);
      const room = readTacticRoom("minefield", layout, params.room) ?? pickMinefieldRoom(layout, rooms, seed, index);
      if (!room) return { tactic: "minefield", ...withParams(entry), applied: false, note: "this level has no room with two doorways for a minefield" };
      const reward = take(loot, 1)[0] ?? null;
      const minefield = composeMinefield({ layout, room, params, seed, reward, takenIds: hazardIds, occupied: hazardCells, held });
      if (reward && minefield.row.reward !== reward) claimed.delete(reward);
      addedHazards.push(...(minefield.hazards || []));
      compiled.push(...(minefield.placement || []));
      (minefield.placement || []).forEach((constraint) => constraint.near.target.cells.forEach(({ x, y }) => hazardCells.add(`${x},${y}`)));
      return { tactic: "minefield", ...withParams(entry), ...(minefield.row.applied ? {} : { room: room.id }), ...minefield.row };
    }
    if (entry?.tactic === "torch") {
      // #906: wall and standing light fixtures in a room (`room=`, else picked from the seed).
      const params = readTorchParams(entry.params || {});
      const room = readTacticRoom("torch", layout, params.room) ?? pickRoom(rooms, data, seed, index);
      if (!room) return { tactic: "torch", ...withParams(entry), applied: false, note: "this level has no room for a torch" };
      const torch = composeTorches({ layout, room, params, takenIds: hazardIds, occupied: hazardCells, held });
      addedHazards.push(...(torch.hazards || []));
      compiled.push(...(torch.placement || []));
      (torch.placement || []).forEach((constraint) => constraint.near.target.cells.forEach(({ x, y }) => hazardCells.add(`${x},${y}`)));
      return { tactic: "torch", ...withParams(entry), ...(torch.row.applied ? {} : { room: room.id }), ...torch.row };
    }
    if (entry?.tactic === "shrine") {
      const params = readShrineParams(entry.params);
      const room = readTacticRoom("shrine", layout, params.room) ?? pickShrineRoom(layout, rooms, seed, index);
      if (!room) return { tactic: "shrine", ...withParams(entry), applied: false, note: "this level has no room for a shrine" };
      const shrine = composeShrines({ layout, room, params, seed, takenIds: hazardIds, occupied: hazardCells, held });
      addedHazards.push(...(shrine.hazards || []));
      compiled.push(...(shrine.placement || []));
      (shrine.placement || []).forEach((constraint) => constraint.near.target.cells.forEach(({ x, y }) => hazardCells.add(`${x},${y}`)));
      return { tactic: "shrine", ...withParams(entry), ...(shrine.row.applied ? {} : { room: room.id }), ...shrine.row };
    }
    if (entry?.tactic === "retinue") {
      const params = readRetinueParams(entry.params);
      const open = wardens.filter((id) => !claimed.has(id));
      const leaderId = params.leader ?? (params.kind ? ofKind(open, params.kind)[0] : undefined) ?? open[0];
      // A named leader may be a warden or a delver (the player's own minions); an unnamed one is a free warden.
      const named = params.leader ? actors.find((actor) => actor?.id === params.leader && (isWarden(actor) || isDelver(actor))) : null;
      if (params.leader && !named) {
        throw new Error(`tactic retinue: no warden or delver "${params.leader}" in this level.`);
      }
      if (!leaderId) return { tactic: "retinue", ...withParams(entry), applied: false, note: "this level has no warden to lead a retinue" };
      claimed.add(leaderId);
      const leader = actors.find((actor) => actor?.id === leaderId);
      const retinue = composeRetinue({ leader, size: params.size, roles: params.roles, kind: params.kind, takenIds,
        category: isDelver(leader) ? "delver" : "warden" });
      added.push(...retinue.minions);
      compiled.push(...retinue.placement);
      return {
        tactic: "retinue", ...withParams(entry), applied: true, leader: leaderId, minions: retinue.roles,
        ...(retinue.notes.length > 0 ? { note: retinue.notes.join("; ") } : {}),
      };
    }
    if (entry?.tactic !== "ambush") return reportTactics([entry])[0];
    const params = readAmbushParams(entry.params);
    const room = readTacticRoom("ambush", layout, params.room) ?? pickRoom(rooms, data, seed, index);
    if (!room) return { tactic: "ambush", ...withParams(entry), applied: false, note: "this level has no rooms to set an ambush in" };
    const guards = take(params.kind ? ofKind(wardens, params.kind) : wardens, params.guards);
    const items = take(loot, params.resources);
    const notes = [];
    if (guards.length < params.guards) notes.push(`${guards.length} of ${params.guards} guards: the level has no more free ${params.kind ? `${params.kind} ` : ""}wardens`);
    if (items.length < params.resources) notes.push(`${items.length} of ${params.resources} resources: the level has no more free resources`);
    items.forEach((id) => compiled.push({ label: `ambush ${room.id}: resource:${id} in the room`,
      subject: { kind: "resource", ref: id }, near: { target: inRoom(room), distance: 0 } }));
    let hidden = 0;
    if (params.visible) {
      guards.forEach((id) => {
        compiled.push({ label: `ambush ${room.id}: warden:${id} guards in the open`,
          subject: { kind: "warden", ref: id }, near: { target: inRoom(room), distance: 0 } });
        if (items.length > 0) {
          compiled.push({ label: `ambush ${room.id}: warden:${id} within ${LOOT_GUARD_DISTANCE} of resource:${items[0]}`,
            subject: { kind: "warden", ref: id }, near: { target: { kind: "resource", ref: items[0] }, distance: LOOT_GUARD_DISTANCE } });
        }
      });
    } else {
      // Leave the loot room to sit anywhere: the hidden cells it might take are not counted.
      hidden = Math.min(guards.length, Math.max(0, hiddenRoomCells(layout, room).length - items.length));
      if (hidden < guards.length) notes.push(`${room.id} hides ${hidden} of ${guards.length} guards; the rest stand in the open`);
      guards.forEach((id, guardIndex) => compiled.push({
        label: `ambush ${room.id}: warden:${id} ${guardIndex < hidden ? "hidden from the doorways" : "in the open"}`,
        subject: { kind: "warden", ref: id },
        near: { target: inRoom(room), distance: 0 },
        ...(guardIndex < hidden ? { outOfSight: { target: inRoom(room) } } : {}),
      }));
    }
    return {
      tactic: "ambush", ...withParams(entry), applied: true, room: room.id,
      variant: params.visible ? "visible" : "hidden", guards, resources: items,
      ...(params.visible ? {} : { hidden }),
      ...(notes.length > 0 ? { note: notes.join("; ") } : {}),
    };
  });
  // #1041: a level seats what the author asked for first; the tactics share the tiles left.
  const unplaced = hazards.filter((hazard) => !Number.isFinite(hazard?.x) && !Number.isFinite(hazard?.position?.x));
  const fitted = fitTacticsToTiles({ report, actors: added, hazards: addedHazards, placement: compiled }, (made) => levelSeats({
    layout, resources, hazards: [...unplaced, ...made.hazards], actors: [...actors, ...made.actors], placement: [...placement, ...made.placement],
  }));
  const offRings = [...new Set(fitted.placement.flatMap(({ subject, near }) => [subject, near?.target])
    .filter((ref) => ref?.kind === "warden").map(({ ref }) => ref))];
  return { ...fitted, placement: [...placement, ...fitted.placement], offRings };
}

/** Everyone a tactic row seats: an ambush's guards, a leader and its minions. */
const seatedBy = (row) => (row?.applied
  ? [...(Array.isArray(row.guards) ? row.guards : []), row.leader, ...(Array.isArray(row.minions) ? row.minions.map(({ id }) => id) : [])] : []);

/**
 * #1186: say on a tactic's row which of its creatures had to stand on the ring round a pickup, where they
 * leave its cage open. `onRings` is the placement's `[{ actor, pickup }]`.
 */
export function noteOnRings({ report = [], onRings = [] }) {
  return report.map((row) => {
    const seated = seatedBy(row);
    const byPickup = new Map();
    onRings.filter(({ actor }) => seated.includes(actor))
      .forEach(({ actor, pickup }) => byPickup.set(pickup, [...(byPickup.get(pickup) ?? []), actor]));
    if (byPickup.size === 0) return row;
    const note = [...byPickup].map(([pickup, ids]) => `too little room to keep ${ids.join(", ")} off the ring round ${pickup}`).join("; ");
    return { ...row, note: row.note ? `${row.note}; ${note}` : note };
  });
}

// The sizes a tactic takes when its spec gives none, for quoting what it adds.
const THEMED_ADDITIONS = Object.freeze({
  retinue: { type: "warden", adds: "minion", param: "size" },
  minefield: { type: "hazard", adds: "hazard", param: "hazards" },
  shrine: { type: "hazard", adds: "hazard", param: "count" },
});

/**
 * #956 — what each tactic adds to a level when themed to `kind` at its default size, composed as the
 * build composes it, so the Allocator can quote it before a level exists: `[{ tactic, spec, adds,
 * count, entries }]`. A retinue is led by a defending warden of that kind. `ambush` adds nothing (it
 * seats the level's own wardens), and `boss_room` and `maze` floor alone (their `note`); a tactic that cannot be of `kind` is left out
 * (a torch is only of `light`).
 */
export function themedTacticAdditions(kind) {
  readTacticKind("theme", { kind });
  const rows = [{ tactic: "ambush", type: null, spec: `ambush;kind=${kind}`, adds: null, count: 0, entries: [] }];
  for (const [tactic, { type, adds, param }] of Object.entries(THEMED_ADDITIONS)) {
    let params;
    try { params = PARAM_READERS[tactic]({ kind }); } catch { continue; }
    const count = params[param];
    const entries = tactic === "retinue"
      ? composeRetinue({ leader: { id: "leader", motivations: ["defending"], affinities: [{ kind, expression: "push" }] }, size: count, kind }).minions
      : Array.from({ length: count }, (_, index) => composeFieldHazard(`${tactic}_${index + 1}`, kind, params.range));
    rows.push({ tactic, type, spec: `${tactic};kind=${kind};${param}=${count}`, adds, count, entries });
  }
  // #1188: a torch is always light, and takes no `kind=`, so only that kind quotes one.
  if (kind === "light") {
    const { wall, standing, range, burn, sustain } = readTorchParams();
    const entries = [...Array(wall).fill("wall"), ...Array(standing).fill("standing")]
      .map((role, index) => composeTorchFixture(`torch_${index + 1}`, role, range, { burn, sustain }));
    rows.push({ tactic: "torch", type: "hazard", spec: `torch;wall=${wall};standing=${standing}`, adds: "hazard", count: entries.length, entries });
  }
  // #983: a boss room adds nothing by default but floor, which the level's own size prices.
  rows.push({ tactic: BOSS_ROOM_TACTIC, type: null, spec: `${BOSS_ROOM_TACTIC};kind=${kind}`, adds: null, count: 0, entries: [],
    note: "adds floor to one room, priced from the rooms share when the level is built" });
  // #985: a maze is of no kind, so its spec names none.
  rows.push({ tactic: MAZE_TACTIC, type: null, spec: `${MAZE_TACTIC};loops=2`, adds: null, count: 0, entries: [],
    note: "adds halls between rooms, priced from the rooms share when the level is built" });
  return rows;
}
