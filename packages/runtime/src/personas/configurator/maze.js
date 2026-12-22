/**
 * #985 — the `maze` tactic, Configurator policy: more than one way through a level, so a delver can
 * go around what it cannot beat. Like the boss room it is an ingredient a plan may use, never a rule.
 *
 * It shapes the level: `planMaze` reads what the plan asks for, the layout is generated with the halls
 * carved last (maze-shape.js), `fitMaze` drops what the Allocator's rooms share cannot pay for, and
 * `finishMaze` reports, once every barrier stands, which rooms can be avoided. It says nothing of
 * whether a creature gives chase.
 */
import { routeAvoidingRoom, standingBarriers } from "./boss-room.js";

export const MAZE_TACTIC = "maze";
const LIMITS = Object.freeze({ loops: Object.freeze({ fallback: 2, min: 1, max: 6 }), dead_ends: Object.freeze({ fallback: 0, min: 0, max: 6 }) });

export function readMazeParams(params = {}) {
  const names = Object.keys(LIMITS);
  const unknown = Object.keys(params).filter((name) => !names.includes(name));
  if (unknown.length > 0) throw new Error(`tactic maze: unknown param ${unknown.join(", ")} (${names.join(", ")}).`);
  const [loops, deadEnds] = names.map((name) => {
    const { fallback, min, max } = LIMITS[name];
    const value = params[name] === undefined ? fallback : Number(params[name]);
    if (!Number.isSafeInteger(value) || value < min || value > max) throw new Error(`tactic maze: ${name} must be a whole number from ${min} to ${max}.`);
    return value;
  });
  return { loops, deadEnds };
}

/** `{ loops, deadEnds }` the plan asks for, or null when it has no maze. The first maze counts. */
export function planMaze({ tactics } = {}) {
  const entry = (Array.isArray(tactics) ? tactics : []).find((candidate) => candidate?.tactic === MAZE_TACTIC);
  return entry ? readMazeParams(entry.params) : null;
}

/**
 * Drop dead ends, then halls, until `affordable(maze)` holds. `wanted` records what was asked for when
 * something was dropped.
 */
export function fitMaze({ maze, affordable }) {
  if (!maze) return null;
  let { loops, deadEnds } = maze;
  while (loops + deadEnds > 0 && !affordable({ loops, deadEnds })) {
    if (deadEnds > 0) deadEnds -= 1;
    else loops -= 1;
  }
  return loops === maze.loops && deadEnds === maze.deadEnds ? { ...maze } : { loops, deadEnds, wanted: { ...maze } };
}

const dataOf = (layout) => layout?.data || layout || {};
const innerRooms = (layout) => {
  const data = dataOf(layout);
  return (Array.isArray(data.rooms) ? data.rooms : []).filter((room) => typeof room?.id === "string" && room.id !== data.entryRoomId && room.id !== data.exitRoomId);
};

/** The cells furniture must leave open so each room that can be avoided still can be. */
export function mazeOpenCells(layout, maze) {
  if (!maze) return [];
  const cells = new Map();
  innerRooms(layout).forEach((room) => (routeAvoidingRoom(layout, room.id) ?? []).forEach((cell) => cells.set(`${cell.x},${cell.y}`, cell)));
  return [...cells.values()];
}

/** The report row for a maze: `maze` is what was planned and fitted, `made` what the carve did. */
export function mazeRow(maze, made) {
  if (!maze || !made) return { applied: false, note: "the level was not carved for a maze" };
  const { halls, deadEnds } = made;
  const notes = [];
  if (made.budgeted) notes.push("the level's floor budget leaves no floor for halls");
  else {
    if (maze.wanted) notes.push(`the rooms share affords ${maze.loops} of ${maze.wanted.loops} loops and ${maze.deadEnds} of ${maze.wanted.deadEnds} dead ends`);
    if (halls.length < maze.loops) notes.push(`${halls.length} of ${maze.loops} loops: no other hall is worth its floor`);
    if (deadEnds.length < maze.deadEnds) notes.push(`${deadEnds.length} of ${maze.deadEnds} dead ends: no space for more`);
  }
  return { applied: halls.length + deadEnds.length > 0, halls: halls.map(({ from, to }) => ({ from, to })), deadEnds: deadEnds.length,
    ...(notes.length > 0 ? { note: notes.join("; ") } : {}) };
}

/**
 * Once every barrier stands, list on the maze's row the rooms between entry and exit a delver can stay
 * out of without breaking anything (`avoidable`), and those it cannot (`mustPass`).
 */
export function finishMaze({ report = [], layout, actors = [] }) {
  const blocked = standingBarriers(actors);
  return report.map((row) => {
    if (row?.tactic !== MAZE_TACTIC || !row.applied) return row;
    const { note, ...rest } = row;
    const free = new Set(innerRooms(layout).filter((room) => routeAvoidingRoom(layout, room.id, blocked) !== null).map((room) => room.id));
    const ids = innerRooms(layout).map((room) => room.id);
    return { ...rest, avoidable: ids.filter((id) => free.has(id)), mustPass: ids.filter((id) => !free.has(id)), ...(note ? { note } : {}) };
  });
}
