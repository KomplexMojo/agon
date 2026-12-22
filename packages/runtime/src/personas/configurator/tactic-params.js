/**
 * What the placement tactics share (#949, #956): naming a room by its part in the level, and
 * theming what a tactic adds to one affinity kind. Configurator policy; pure functions, no IO.
 */
import { AFFINITY_TABLE } from "../../../../core-ts/src/state/affinity-table.ts";
import { layoutRoute } from "./terrain-layout.js";

const inRoom = (room, { x, y }) => x >= room.x && y >= room.y && x < room.x + room.width && y < room.y + room.height;

/** Room ids are drawn by the layout, so a room may also be named by its part in it (#949). */
export const ROOM_ROLES = Object.freeze(["entry", "exit", "between", "centre"]);

/**
 * The room `ref` names: a room id, else a role. `entry` and `exit` hold the spawn and the exit;
 * `between` is the middle room of those the spawn-to-exit route crosses on the way; `centre` (#983)
 * is the room nearest the middle of the level, the entry and exit rooms only when there is no other.
 * A role the level has no room for throws saying so; an id it does not have is `null`.
 */
export function resolveRoomRef(layout, ref) {
  const data = layout?.data || layout || {};
  const rooms = (Array.isArray(data.rooms) ? data.rooms : []).filter((room) => typeof room?.id === "string");
  const named = rooms.find((room) => room.id === ref);
  if (named || !ROOM_ROLES.includes(ref)) return named ?? null;
  if (ref === "centre") {
    const inner = rooms.filter((room) => room.id !== data.entryRoomId && room.id !== data.exitRoomId);
    const gap = (room) => Math.abs(2 * room.x + room.width - data.width) + Math.abs(2 * room.y + room.height - data.height);
    return (inner.length > 0 ? inner : rooms).reduce((best, room) => (best && gap(best) <= gap(room) ? best : room), null);
  }
  if (ref !== "between") return rooms.find((room) => room.id === data[`${ref}RoomId`]) ?? null;
  const ends = [data.entryRoomId, data.exitRoomId];
  const crossed = [];
  for (const cell of layoutRoute(layout) || []) {
    const room = rooms.find((candidate) => inRoom(candidate, cell));
    if (room && !ends.includes(room.id) && !crossed.includes(room)) crossed.push(room);
  }
  if (crossed.length === 0) throw new Error("no room lies between the entry and exit rooms in this level.");
  return crossed[Math.floor((crossed.length - 1) / 2)];
}

/** The room a tactic's `room=` names, or null when it names none. Throws when the level has no such room. */
export function readTacticRoom(tactic, layout, ref) {
  if (!ref) return null;
  let room;
  try { room = resolveRoomRef(layout, ref); } catch (error) { throw new Error(`tactic ${tactic}: ${error.message}`); }
  if (!room) throw new Error(`tactic ${tactic}: no room "${ref}" in this level (a room id, or ${ROOM_ROLES.join(", ")}).`);
  return room;
}

const knownKinds = () => AFFINITY_TABLE.map((row) => row.kind);

/** `kind=<affinity>`: the one kind everything the tactic adds (or picks) is of; null when not given. */
export function readTacticKind(tactic, params) {
  if (params.kind === undefined) return null;
  const kind = String(params.kind).trim();
  if (!knownKinds().includes(kind)) throw new Error(`tactic ${tactic}: kind must be one of ${knownKinds().join(", ")} (not ${kind}).`);
  return kind;
}

/** The kinds a hazard tactic names, `kinds=a+b` or `kind=a`; null when the seed draws them. */
export function readTacticKinds(tactic, params) {
  const kind = readTacticKind(tactic, params);
  if (params.kinds === undefined) return kind ? [kind] : null;
  if (kind) throw new Error(`tactic ${tactic}: give kind= or kinds=, not both.`);
  const kinds = String(params.kinds).split("+").map((entry) => entry.trim()).filter(Boolean);
  const known = knownKinds();
  const bad = kinds.filter((entry) => !known.includes(entry));
  if (kinds.length === 0 || bad.length > 0) {
    throw new Error(`tactic ${tactic}: kinds must be <kind>[+<kind>...] from ${known.join(", ")}${bad.length > 0 ? ` (not ${bad.join(", ")})` : ""}.`);
  }
  return kinds;
}
