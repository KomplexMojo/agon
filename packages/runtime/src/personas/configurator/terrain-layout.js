/** Queries over the single generated terrain representation; no actor occupancy policy. */
export function terrainPositions(layout, kind) {
  const data = layout?.data || layout;
  if (!data || !Array.isArray(data.terrain)) return [];
  return data.terrain.flatMap((terrain, index) =>
    (kind ? terrain === kind : terrain === 'floor')
      ? [{ x: index % data.width, y: Math.floor(index / data.width) }] : []);
}

export function terrainMarker(layout, kind) {
  return terrainPositions(layout, kind)[0] || null;
}

const key = ({ x, y }) => `${x},${y}`;
const STEPS = [[0, -1], [-1, 0], [1, 0], [0, 1]];

/** Shortest 4-neighbour path over `allowed` from `from` to any cell `isGoal` accepts. */
export function shortestPath(allowed, from, isGoal) {
  if (!from || !allowed.has(key(from))) return null;
  const previous = new Map([[key(from), null]]);
  const queue = [from];
  for (let index = 0; index < queue.length; index += 1) {
    const cell = queue[index];
    if (isGoal(cell)) {
      const path = [];
      for (let at = cell; at; at = previous.get(key(at))) path.unshift(at);
      return path;
    }
    for (const [dx, dy] of STEPS) {
      const next = { x: cell.x + dx, y: cell.y + dy };
      if (allowed.has(key(next)) && !previous.has(key(next))) {
        previous.set(key(next), cell);
        queue.push(next);
      }
    }
  }
  return null;
}

/** The level's floor and the shortest spawn-to-exit route over it (`route` null when there is none). */
export function routeCells(layout) {
  const data = layout?.data || layout || {};
  const floor = terrainPositions(layout);
  const allowed = new Set(floor.map(key));
  const spawn = data.spawnApproach || null;
  const exit = data.exitApproach || null;
  if (!spawn || !exit) return { floor, allowed, route: null };
  return { floor, allowed, route: shortestPath(allowed, spawn, (cell) => cell.x === exit.x && cell.y === exit.y) };
}

/** The cells of the shortest spawn-to-exit route, in order, or null. */
export function layoutRoute(layout) {
  return routeCells(layout).route;
}
