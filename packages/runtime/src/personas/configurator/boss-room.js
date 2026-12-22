/**
 * #983 — the `boss_room` tactic, Configurator policy: a room built around one strong warden. It is
 * an ingredient a plan may use, never a rule: a level that asks for none builds as it always did.
 *
 * Unlike the other tactics it shapes the level, so it runs in two parts:
 * - before carving, `planBossRoom` picks the room on a plain build of the same seed (so every
 *   `room=` role means what it means elsewhere) and the layout is generated again with that room
 *   grown `size` steps past the others and, with `bypass=true`, a way to the exit that avoids it;
 * - after carving, `composeBossRoom` seats the leader there with the minions (retinue.js), hazards
 *   (minefield.js) and loot asked for.
 *
 * The leader is the free warden the Allocator prices highest, unless `leader=` names one. The
 * Allocator prices everything added: `fitBossRoom` shrinks the room to what the rooms share affords,
 * and minions and hazards shrink with the retinues and minefields. The `bypass` keeps the room
 * avoidable; it says nothing of how far the boss reaches or whether it gives chase.
 */
import { composeRetinue, leaderKind } from "./retinue.js";
import { composeFieldHazard } from "./minefield.js";
import { readTacticKind, readTacticRoom } from "./tactic-params.js";
import { routeCells, shortestPath } from "./terrain-layout.js";
import { growRoom, insideRoom } from "./boss-room-shape.js";

export const BOSS_ROOM_TACTIC = "boss_room";
const PARAMS = Object.freeze(["leader", "room", "size", "minions", "hazards", "resources", "bypass", "kind"]);
const MAX_SIZE = 4;
const HAZARD_RANGE = 1;

function readWhole(params, name, fallback, min, max = Number.MAX_SAFE_INTEGER) {
  if (params[name] === undefined) return fallback;
  const value = Number(params[name]);
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error(`tactic boss_room: ${name} must be a whole number ${max === Number.MAX_SAFE_INTEGER ? `>= ${min}` : `from ${min} to ${max}`}.`);
  }
  return value;
}

export function readBossRoomParams(params = {}) {
  const unknown = Object.keys(params).filter((name) => !PARAMS.includes(name));
  if (unknown.length > 0) throw new Error(`tactic boss_room: unknown param ${unknown.join(", ")} (${PARAMS.join(", ")}).`);
  const bypass = params.bypass === undefined ? "false" : String(params.bypass);
  if (!["true", "false"].includes(bypass)) throw new Error("tactic boss_room: bypass must be true or false.");
  return {
    leader: params.leader === undefined ? null : String(params.leader),
    room: params.room === undefined ? null : String(params.room),
    size: readWhole(params, "size", 1, 1, MAX_SIZE),
    minions: readWhole(params, "minions", 0, 0),
    hazards: readWhole(params, "hazards", 0, 0),
    resources: readWhole(params, "resources", 0, 0),
    bypass: bypass === "true",
    kind: readTacticKind(BOSS_ROOM_TACTIC, params),
  };
}

const dataOf = (layout) => layout?.data || layout || {};
const roomsOf = (layout) => (Array.isArray(dataOf(layout).rooms) ? dataOf(layout).rooms : []).filter((room) => typeof room?.id === "string");

/**
 * The room the plan's boss room is, and how to shape it, from a plain build of the same seed:
 * `{ roomId, entryRoomId, exitRoomId, size, bypass }`, or null when the plan has no boss room or the
 * level no rooms. An unnamed room is a middle one, the first from the seed with space to grow in
 * full, else the one that grows most.
 */
export function planBossRoom({ tactics, layout, seed = 0 } = {}) {
  const entry = (Array.isArray(tactics) ? tactics : []).find((candidate) => candidate?.tactic === BOSS_ROOM_TACTIC);
  if (!entry) return null;
  const params = readBossRoomParams(entry.params);
  const data = dataOf(layout);
  const rooms = roomsOf(layout);
  if (rooms.length === 0) return null;
  let room = readTacticRoom(BOSS_ROOM_TACTIC, layout, params.room);
  if (!room) {
    const inner = rooms.filter((candidate) => candidate.id !== data.entryRoomId && candidate.id !== data.exitRoomId);
    const beyond = rooms.filter((candidate) => candidate.id !== data.entryRoomId);
    const pool = inner.length > 0 ? inner : beyond.length > 0 ? beyond : rooms;
    const start = Math.abs(Math.trunc(seed)) % pool.length;
    const bounds = { minX: 1, minY: 1, maxX: data.width - 2, maxY: data.height - 2 };
    const tries = [...pool.slice(start), ...pool.slice(0, start)].map((candidate) => {
      const grown = growRoom({ rooms, index: rooms.indexOf(candidate), size: params.size, bounds });
      return { candidate, full: grown.full, area: grown.room.width * grown.room.height };
    });
    room = (tries.find((attempt) => attempt.full) || tries.reduce((best, attempt) => (attempt.area > best.area ? attempt : best))).candidate;
  }
  return { roomId: room.id, entryRoomId: data.entryRoomId, exitRoomId: data.exitRoomId, size: params.size, bypass: params.bypass };
}

/**
 * Shrink the room a step at a time until the Allocator approves the rooms share.
 * `affordable(focal)` prices the level carved that way. `wanted` records a size that was cut.
 */
export function fitBossRoom({ focal, affordable }) {
  if (!focal) return focal;
  let size = focal.size;
  while (size > 0 && !affordable({ ...focal, size })) size -= 1;
  return size === focal.size ? { ...focal } : { ...focal, size, wanted: focal.size };
}

/** The shortest spawn-to-exit route over the level's floor that stays out of `roomId`, or null. */
export function routeAvoidingRoom(layout, roomId, blocked = new Set()) {
  const data = dataOf(layout);
  const room = roomsOf(layout).find((entry) => entry.id === roomId);
  const { floor } = routeCells(layout);
  const { spawnApproach: from, exitApproach: to } = data;
  if (!room || !from || !to) return null;
  const allowed = new Set(floor.filter(({ x, y }) => !insideRoom(room, x, y) && !blocked.has(`${x},${y}`)).map(({ x, y }) => `${x},${y}`));
  return shortestPath(allowed, from, (cell) => cell.x === to.x && cell.y === to.y);
}

/** The cells furniture must leave open for a `bypass=true` boss room; [] when there is none. */
export function bossRoomBypassCells(layout, focal) {
  return focal?.bypass ? routeAvoidingRoom(layout, focal.roomId) ?? [] : [];
}

/** The free warden the Allocator prices highest; ties go to the first by id. */
export function dearestWarden(ids, tokenCosts = {}) {
  return ids.reduce((best, id) => (best === undefined || (tokenCosts[id] ?? 0) > (tokenCosts[best] ?? 0) ? id : best), undefined);
}

/**
 * Seat the leader in `room` with what the plan asks for. Returns `{ minions, hazards, placement,
 * row }`: the new wardens and hazards, a constraint seating each one, and the report row fields.
 */
export function composeBossRoom({ room, rooms, params, leader, loot = [], takenIds = new Set(), hazardIds = new Set(), focal = null }) {
  const inRoom = (kind, id) => ({ label: `boss_room ${room.id}: ${kind}:${id} in the room`,
    subject: { kind, ref: id }, near: { target: { kind: "room", ref: room.id }, distance: 0 } });
  const placement = [inRoom("warden", leader.id)];
  const notes = [];
  const area = (entry) => entry.width * entry.height;
  if (focal?.uncarved) notes.push("the level's floor budget is too small to shape it");
  else if (focal?.wanted) notes.push(`the rooms share affords size ${focal.size} of ${focal.wanted}`);
  else if (rooms.some((other) => other.id !== room.id && area(other) >= area(room))) {
    notes.push(`the level has no space to make ${room.id} larger than its other rooms`);
  }
  const retinue = params.minions > 0
    ? composeRetinue({ leader, size: params.minions, kind: params.kind, takenIds })
    : { minions: [], roles: [], placement: [], notes: [] };
  placement.push(...retinue.placement, ...retinue.minions.map(({ id }) => inRoom("warden", id)));
  notes.push(...retinue.notes);
  const kind = params.kind ?? leaderKind(leader);
  const hazards = [];
  if (params.hazards > 0 && !kind) notes.push(`${leader.id} has no affinity kind for its hazards; name one with kind=`);
  for (let index = 0; kind && index < params.hazards; index += 1) {
    let id;
    let ordinal = index;
    do { ordinal += 1; id = `boss_room_${room.id}_${ordinal}`; } while (hazardIds.has(id));
    hazardIds.add(id);
    hazards.push(composeFieldHazard(id, kind, HAZARD_RANGE));
    placement.push(inRoom("hazard", id));
  }
  loot.forEach((id) => placement.push(inRoom("resource", id)));
  if (loot.length < params.resources) notes.push(`${loot.length} of ${params.resources} resources: the level has no more free resources`);
  return {
    minions: retinue.minions,
    hazards,
    placement,
    row: {
      applied: true, room: room.id, leader: leader.id, dimensions: { width: room.width, height: room.height },
      ...(retinue.roles.length > 0 ? { minions: retinue.roles } : {}),
      ...(hazards.length > 0 ? { hazards: hazards.map(({ id }) => ({ id, kind })) } : {}),
      ...(loot.length > 0 ? { resources: loot } : {}),
      ...(notes.length > 0 ? { note: notes.join("; ") } : {}),
    },
  };
}

/** The cells of everything that stands in the way for good: dividers, cages, blocking hazards. */
export function standingBarriers(actors) {
  return new Set(actors.filter((actor) => actor?.capabilities?.blocksMovement && actor.capabilities.canMove === false
    && !["warden", "delver"].includes(actor.category) && actor.position).map(({ position }) => `${position.x},${position.y}`));
}

/**
 * Once every barrier stands, say on the boss room's row whether the level can be finished without
 * entering it or breaking anything (`avoidable`). Creatures are not counted: they can move or fall.
 */
export function finishBossRoom({ report = [], layout, actors = [] }) {
  const blocked = standingBarriers(actors);
  return report.map((row) => {
    if (row?.tactic !== BOSS_ROOM_TACTIC || !row.applied) return row;
    const avoidable = routeAvoidingRoom(layout, row.room, blocked) !== null;
    if (avoidable || String(row.params?.bypass) !== "true") return { ...row, avoidable };
    const data = dataOf(layout);
    const note = [data.entryRoomId, data.exitRoomId].includes(row.room)
      ? `${row.room} holds the ${row.room === data.exitRoomId ? "exit" : "spawn"}, so it cannot be bypassed`
      : `no way past ${row.room} was found`;
    return { ...row, avoidable, note: row.note ? `${row.note}; ${note}` : note };
  });
}
