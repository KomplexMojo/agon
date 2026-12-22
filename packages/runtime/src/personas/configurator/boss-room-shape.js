/**
 * #983 — the geometry of a boss room, Configurator policy: growing one room rectangle past the
 * others before anything is carved, and finding a way from one place to another that stays out of
 * it. Pure functions over rectangles and cells; `level-layout.js` carves what they return.
 */
const STEPS = Object.freeze([[0, -1], [-1, 0], [1, 0], [0, 1]]);

/** Tiles each `size` step adds to a boss room's width and height, over the largest other room. */
export const BOSS_ROOM_STEP = 2;

export const insideRoom = (room, x, y) => x >= room.x && y >= room.y && x < room.x + room.width && y < room.y + room.height;

const area = (room) => room.width * room.height;

/**
 * The largest rectangle that contains `rooms[index]`, fits `bounds`, keeps `padding` wall tiles to
 * every other room, and is no larger than the biggest other room plus `size` steps. Returns
 * `{ room, full }`: the grown room (never smaller than it was) and whether it got the whole size.
 */
export function growRoom({ rooms, index, size, bounds, padding = 1 }) {
  const room = rooms[index];
  if (!(size > 0)) return { room: { ...room }, full: true };
  const others = rooms.filter((_room, other) => other !== index);
  const longest = Math.max(...rooms.map((entry) => Math.max(entry.width, entry.height))) + size * BOSS_ROOM_STEP;
  const shortest = Math.max(...rooms.map((entry) => Math.min(entry.width, entry.height))) + size * BOSS_ROOM_STEP;
  const clear = (candidate) => others.every((other) => candidate.x >= other.x + other.width + padding
    || other.x >= candidate.x + candidate.width + padding
    || candidate.y >= other.y + other.height + padding
    || other.y >= candidate.y + candidate.height + padding);
  let best = { ...room };
  let bestShift = 0;
  for (const [maxWidth, maxHeight] of [[longest, shortest], [shortest, longest]]) {
    for (let width = room.width; width <= maxWidth; width += 1) {
      for (let height = room.height; height <= maxHeight; height += 1) {
        if (width * height < area(best)) continue;
        for (let y = Math.max(bounds.minY, room.y + room.height - height); y <= Math.min(room.y, bounds.maxY - height + 1); y += 1) {
          for (let x = Math.max(bounds.minX, room.x + room.width - width); x <= Math.min(room.x, bounds.maxX - width + 1); x += 1) {
            const shift = Math.abs((2 * x) + width - (2 * room.x) - room.width) + Math.abs((2 * y) + height - (2 * room.y) - room.height);
            if (width * height === area(best) && shift >= bestShift) continue;
            const candidate = { ...room, x, y, width, height };
            if (!clear(candidate)) continue;
            best = candidate;
            bestShift = shift;
          }
        }
      }
    }
  }
  return { room: best, full: area(best) >= longest * shortest };
}

/**
 * The cheapest way from any `sources` cell to one `isGoal` accepts without entering `room`:
 * existing floor is free, a wall costs one tile to carve. New floor keeps one tile off the room, so
 * the way past does not open into it, unless no way exists otherwise. Returns its cells, or null.
 */
export function pathAroundRoom({ width, height, room, sources, isGoal, isFloor, canCarve }) {
  const search = (margin) => {
    const near = { x: room.x - margin, y: room.y - margin, width: room.width + 2 * margin, height: room.height + 2 * margin };
    const cost = new Int32Array(width * height).fill(-1);
    const parent = new Int32Array(width * height).fill(-1);
    // Two layers: cells reached at the current cost, then those one carved tile dearer.
    let layer = [];
    for (const { x, y } of sources) {
      const at = y * width + x;
      if (insideRoom(room, x, y) || cost[at] >= 0) continue;
      cost[at] = 0;
      layer.push(at);
    }
    for (let spent = 0; layer.length > 0; spent += 1) {
      const next = [];
      for (let head = 0; head < layer.length; head += 1) {
        const at = layer[head];
        if (cost[at] !== spent) continue;
        const cx = at % width;
        const cy = (at - cx) / width;
        if (isGoal(cx, cy)) {
          const path = [];
          for (let step = at; step >= 0; step = parent[step]) path.unshift({ x: step % width, y: Math.floor(step / width) });
          return path;
        }
        for (const [dx, dy] of STEPS) {
          const x = cx + dx;
          const y = cy + dy;
          if (x < 0 || y < 0 || x >= width || y >= height || insideRoom(room, x, y)) continue;
          const floor = isFloor(x, y);
          if (!floor && (!canCarve(x, y) || insideRoom(near, x, y))) continue;
          const to = y * width + x;
          const price = spent + (floor ? 0 : 1);
          if (cost[to] >= 0 && cost[to] <= price) continue;
          cost[to] = price;
          parent[to] = at;
          (floor ? layer : next).push(to);
        }
      }
      layer = next;
    }
    return null;
  };
  return search(1) ?? search(0);
}
