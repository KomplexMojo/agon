/**
 * #985 — the geometry of a maze, Configurator policy: winding halls added to a level that is already
 * carved, so there is more than one way through it. Pure functions over rectangles and cells;
 * `level-layout.js` carves what they return.
 */
import { insideRoom } from "./boss-room-shape.js";

const SIDES = Object.freeze([[0, -1], [-1, 0], [1, 0], [0, 1]]);
const AROUND = Object.freeze([-1, 0, 1].flatMap((dy) => [-1, 0, 1].map((dx) => [dx, dy])).filter(([dx, dy]) => dx || dy));

// What a hall pays per cell. New floor is dear beside other floor, so halls stay apart; walking an
// existing corridor costs more than fresh wall, so a hall is a way of its own; WANDER makes it wind.
const NEW_FLOOR = 4;
const WANDER = 7;
const BESIDE_FLOOR = 6;
const OLD_CORRIDOR = 8;
const TOO_CLOSE = 24;
// A shortcut must save a walk this much longer than the gap it crosses.
const WORTH_WALK = 6;
const DEAD_END_LENGTH = Object.freeze([3, 6]);
const DEAD_END_TRIES = 40;

const keyOf = (x, y) => `${x},${y}`;
const gapBetween = (a, b) => Math.max(0, b.x - (a.x + a.width), a.x - (b.x + b.width)) + Math.max(0, b.y - (a.y + a.height), a.y - (b.y + b.height));

/** Steps from `from` to every floor cell outside `closed` (a room, or null), as a Map by "x,y". */
function walk(isFloor, from, closed = null) {
  const steps = new Map();
  if (!isFloor(from.x, from.y) || (closed && insideRoom(closed, from.x, from.y))) return steps;
  steps.set(keyOf(from.x, from.y), 0);
  const queue = [from];
  for (const at of queue) {
    const next = steps.get(keyOf(at.x, at.y)) + 1;
    for (const [dx, dy] of SIDES) {
      const x = at.x + dx;
      const y = at.y + dy;
      if (!isFloor(x, y) || steps.has(keyOf(x, y)) || (closed && insideRoom(closed, x, y))) continue;
      steps.set(keyOf(x, y), next);
      queue.push({ x, y });
    }
  }
  return steps;
}

function floorOf(room, isFloor) {
  const cells = [];
  for (let y = room.y; y < room.y + room.height; y += 1) {
    for (let x = room.x; x < room.x + room.width; x += 1) if (isFloor(x, y)) cells.push({ x, y });
  }
  return cells;
}

/** The cheapest winding hall from any `sources` cell to a `goals` cell, `closed` rooms shut; or null. */
function windingHall({ width, height, isFloor, canCarve, noise, sources, goals, closed }) {
  const cost = new Map();
  const parent = new Map();
  const buckets = [];
  const reach = (x, y, price, from) => {
    const key = keyOf(x, y);
    if (cost.has(key) && cost.get(key) <= price) return;
    cost.set(key, price);
    parent.set(key, from);
    (buckets[price] ??= []).push({ x, y });
  };
  sources.forEach(({ x, y }) => reach(x, y, 0, null));
  for (let price = 0; price < buckets.length; price += 1) {
    const bucket = buckets[price] ?? [];
    for (const at of bucket) {
      const atKey = keyOf(at.x, at.y);
      if (cost.get(atKey) !== price) continue;
      if (goals.has(atKey)) {
        const path = [];
        for (let step = at; step; step = parent.get(keyOf(step.x, step.y))) path.unshift(step);
        return path;
      }
      for (const [dx, dy] of SIDES) {
        const x = at.x + dx;
        const y = at.y + dy;
        if (x < 1 || y < 1 || x >= width - 1 || y >= height - 1 || closed.some((room) => insideRoom(room, x, y))) continue;
        let step;
        if (goals.has(keyOf(x, y))) step = 0;
        else if (isFloor(x, y)) step = OLD_CORRIDOR;
        else if (canCarve(x, y)) {
          step = NEW_FLOOR + noise(x, y) + (AROUND.some(([ox, oy]) => isFloor(x + ox, y + oy)) ? BESIDE_FLOOR : 0)
            + (closed.some((room) => x >= room.x - 1 && y >= room.y - 1 && x <= room.x + room.width && y <= room.y + room.height) ? TOO_CLOSE : 0);
        } else continue;
        reach(x, y, price + step, at);
      }
    }
  }
  return null;
}

/**
 * Add up to `loops` halls and `deadEnds` blind ones to the floor `isFloor` describes. Each hall goes
 * around a room every spawn-to-exit route must pass, taken in route order; once there is none left
 * that can be helped, it links the two rooms whose walk is longest for the gap between them. A hall
 * enters no room but the two it joins. Returns `{ halls: [{ from, to, path, cells }], deadEnds: [cells] }`,
 * `path` being the whole way and `cells` its new floor; `open(x, y)` is called for each as it is chosen.
 */
export function composeMaze({ width, height, rooms, from, to, isFloor, canCarve, open, loops = 0, deadEnds = 0, random }) {
  const wander = new Map();
  const noise = (x, y) => {
    const key = keyOf(x, y);
    if (!wander.has(key)) wander.set(key, Math.floor(random() * WANDER));
    return wander.get(key);
  };
  const halls = [];
  const linked = new Set();
  const pairKey = (a, b) => [a.id, b.id].sort().join("|");
  const roomAt = ({ x, y }) => rooms.find((room) => insideRoom(room, x, y));
  const dig = (path) => {
    const cells = path.filter(({ x, y }) => !isFloor(x, y));
    cells.forEach(({ x, y }) => open(x, y));
    return cells;
  };
  const join = (sources, goals, closed) => {
    if (sources.length === 0 || goals.length === 0) return false;
    const path = windingHall({ width, height, isFloor, canCarve, noise, sources, closed, goals: new Set(goals.map(({ x, y }) => keyOf(x, y))) });
    const first = path && roomAt(path[0]);
    const last = path && roomAt(path.at(-1));
    if (!first || !last || first === last || path.every(({ x, y }) => isFloor(x, y))) return false;
    linked.add(pairKey(first, last));
    halls.push({ from: first.id, to: last.id, path, cells: dig(path) });
    return true;
  };

  const around = () => {
    const goal = keyOf(to.x, to.y);
    const order = walk(isFloor, from);
    const nearest = (room) => Math.min(Infinity, ...floorOf(room, isFloor).map(({ x, y }) => order.get(keyOf(x, y)) ?? Infinity));
    const blocking = rooms.filter((room) => !insideRoom(room, from.x, from.y) && !insideRoom(room, to.x, to.y) && !walk(isFloor, from, room).has(goal))
      .map((room) => ({ room, at: nearest(room) })).sort((a, b) => a.at - b.at);
    return blocking.some(({ room }) => {
      const near = walk(isFloor, from, room);
      const far = walk(isFloor, to, room);
      const side = (steps) => rooms.filter((other) => other !== room).flatMap((other) => floorOf(other, isFloor).filter(({ x, y }) => steps.has(keyOf(x, y))));
      const sources = side(near);
      const goals = side(far);
      const joined = new Set([...sources, ...goals].map(roomAt));
      return join(sources, goals, rooms.filter((other) => !joined.has(other)));
    });
  };

  const shortcut = () => {
    const pairs = [];
    rooms.forEach((a, index) => {
      const start = floorOf(a, isFloor)[0];
      if (!start) return;
      const steps = walk(isFloor, start);
      rooms.slice(index + 1).filter((b) => !linked.has(pairKey(a, b))).forEach((b) => {
        const far = Math.min(Infinity, ...floorOf(b, isFloor).map(({ x, y }) => steps.get(keyOf(x, y)) ?? Infinity));
        const gap = gapBetween(a, b);
        if (Number.isFinite(far) && far >= gap + WORTH_WALK) pairs.push({ a, b, worth: far / (gap + 2) });
      });
    });
    return pairs.sort((left, right) => right.worth - left.worth)
      .some(({ a, b }) => join(floorOf(a, isFloor), floorOf(b, isFloor), rooms.filter((room) => room !== a && room !== b)));
  };

  while (halls.length < loops && (around() || shortcut())) { /* each pass digs one hall */ }

  const blind = [];
  for (let tries = 0; blind.length < deadEnds && tries < deadEnds * DEAD_END_TRIES; tries += 1) {
    const corridor = [];
    for (let y = 1; y < height - 1; y += 1) for (let x = 1; x < width - 1; x += 1) if (isFloor(x, y) && !roomAt({ x, y })) corridor.push({ x, y });
    if (corridor.length === 0) break;
    const start = corridor[Math.floor(random() * corridor.length)];
    const [shortest, longest] = DEAD_END_LENGTH;
    const length = shortest + Math.floor(random() * (longest - shortest + 1));
    const cells = [];
    // A new cell may touch only the two cells before it: the first, only what surrounds its mouth.
    const touches = (x, y) => AROUND.every(([dx, dy]) => {
      const [nx, ny] = [x + dx, y + dy];
      if (cells.some((cell) => cell.x === nx && cell.y === ny)) return cells.slice(-2).some((cell) => cell.x === nx && cell.y === ny);
      if (!isFloor(nx, ny)) return true;
      return cells.length === 0 && Math.abs(nx - start.x) <= 1 && Math.abs(ny - start.y) <= 1;
    });
    let at = start;
    while (cells.length < length) {
      const options = SIDES.map(([dx, dy]) => ({ x: at.x + dx, y: at.y + dy }))
        .filter(({ x, y }) => x >= 1 && y >= 1 && x < width - 1 && y < height - 1 && !isFloor(x, y) && canCarve(x, y)
          && !roomAt({ x, y }) && !cells.some((cell) => cell.x === x && cell.y === y) && touches(x, y));
      if (options.length === 0) break;
      at = options[Math.floor(random() * options.length)];
      cells.push(at);
    }
    if (cells.length < shortest) continue;
    blind.push(dig(cells));
  }
  return { halls, deadEnds: blind };
}
