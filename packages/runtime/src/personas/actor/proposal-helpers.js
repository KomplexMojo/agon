import { EIGHT_WAY_DELTAS } from "../_shared/movement-directions.js";
import { ASCII_TERRAIN_GLYPHS } from "../../render/visualization-snapshot.js";
import { lineOfSightSteps } from "../../../../core-ts/src/state/visibility.ts";
import { RAISED_BARRIER_TILE_KIND } from "../../../../core-ts/src/rules/actor-cast.ts";
import { affinityTableRow } from "../../../../core-ts/src/state/affinity-table.ts";

/**
 * Proposal geometry helpers for Actor motivation modules.
 *
 * Dependency direction (enforced): actor persona → motivations/* → proposal-helpers.js.
 * Nothing in this file may import the actor persona entry or motivations/*.
 */

const DEFAULT_DELTAS = EIGHT_WAY_DELTAS;

const sameCell = (a, b) => a.x === b.x && a.y === b.y;

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function findExitFromTiles(baseTiles) {
  if (!Array.isArray(baseTiles)) {
    return null;
  }
  for (let y = 0; y < baseTiles.length; y += 1) {
    const row = String(baseTiles[y]);
    const x = row.indexOf("E");
    if (x !== -1) {
      return { x, y };
    }
  }
  return null;
}

function terrainToTiles(layoutData) {
  const terrain = layoutData?.terrain;
  const width = layoutData?.width;
  const height = layoutData?.height;
  if (!Array.isArray(terrain) || !Number.isInteger(width) || !Number.isInteger(height)
    || width <= 0 || height <= 0 || terrain.length !== width * height) {
    return null;
  }
  const rows = [];
  for (let y = 0; y < height; y += 1) {
    let row = "";
    for (let x = 0; x < width; x += 1) {
      row += ASCII_TERRAIN_GLYPHS[terrain[y * width + x]] || ASCII_TERRAIN_GLYPHS.floor;
    }
    rows.push(row);
  }
  return rows;
}

export function resolveObservationView(observation) {
  if (!observation || typeof observation !== "object") {
    return null;
  }
  if (observation.view && typeof observation.view === "object") {
    return observation.view;
  }
  return observation;
}

export function resolveBaseTiles(payload, view, simConfig) {
  const fromPayload = payload?.baseTiles || payload?.tiles?.baseTiles;
  if (fromPayload) return fromPayload;
  if (view?.baseTiles) return view.baseTiles;
  if (view?.tiles?.baseTiles) return view.tiles.baseTiles;
  if (view?.tiles?.tiles) return view.tiles.tiles;
  const config = payload?.simConfig || simConfig;
  const fromTerrain = terrainToTiles(config?.layout?.data);
  if (fromTerrain) return fromTerrain;
  return null;
}

export function actorCanExit(actorOrRecord) {
  return actorOrRecord?.capabilities?.canExit !== false;
}

/**
 * Path target for exit-seeking. Prefers an explicit `exitApproach` (floor cell beside a
 * wall portal). Without one, falls back to legacy exit coordinates so older floor-`E`
 * fixtures keep working until they are migrated.
 */
export function resolveExit(payload, view, baseTiles, simConfigInput) {
  const simConfig = payload?.simConfig || simConfigInput;
  const layoutData = simConfig?.layout?.data;
  const approach = payload?.exitApproach
    || view?.exitApproach
    || layoutData?.exitApproach
    || null;
  if (approach && Number.isInteger(approach.x) && Number.isInteger(approach.y)) {
    return { x: approach.x, y: approach.y };
  }
  if (payload?.exit) return payload.exit;
  if (view?.exit) return view.exit;
  if (layoutData?.exit) return layoutData.exit;
  if (baseTiles) return findExitFromTiles(baseTiles);
  return null;
}

export function resolveActor(view, actorId, observation) {
  if (view?.actors && Array.isArray(view.actors)) {
    const matchId = actorId || observation?.actorId;
    const selected = matchId ? view.actors.find((actor) => actor?.id === matchId) : view.actors[0];
    if (selected?.position) {
      return {
        id: selected.id,
        position: selected.position,
        alignment: selected.alignment,
        capabilities: selected.capabilities,
      };
    }
  }
  if (view?.actor) {
    const pos = view.actor.position || (Number.isFinite(view.actor.x) && Number.isFinite(view.actor.y) ? { x: view.actor.x, y: view.actor.y } : null);
    if (pos) {
      return { id: view.actor.id || actorId, position: pos };
    }
  }
  if (view?.position) {
    return { id: actorId || observation?.actorId, position: view.position };
  }
  return null;
}

export function resolveActorRecord(view, actorId, observation) {
  if (view?.actors && Array.isArray(view.actors)) {
    const matchId = actorId || observation?.actorId;
    const selected = matchId ? view.actors.find((actor) => actor?.id === matchId) : view.actors[0];
    if (selected) {
      return selected;
    }
  }
  if (view?.actor) {
    return view.actor;
  }
  return null;
}

export function resolveTileKinds(view, payload) {
  if (Array.isArray(view?.tiles?.kinds)) return view.tiles.kinds;
  if (Array.isArray(view?.kinds)) return view.kinds;
  if (Array.isArray(payload?.tiles?.kinds)) return payload.tiles.kinds;
  return null;
}

export function buildAdjacentMoveProposals({ actor, tileKinds, baseTiles }) {
  if (!actor?.position || actor.capabilities?.canMove === false) {
    return [];
  }
  const proposals = [];
  for (const delta of DEFAULT_DELTAS) {
    const to = {
      x: actor.position.x + delta.dx,
      y: actor.position.y + delta.dy,
    };
    if (!isPassable(to, tileKinds, baseTiles)) {
      continue;
    }
    proposals.push({
      kind: "move",
      params: { target: to },
    });
  }
  return proposals;
}

export function chebyshevDistance(left, right) {
  if (!left || !right) return null;
  return Math.max(Math.abs(right.x - left.x), Math.abs(right.y - left.y));
}

export function isPassable({ x, y }, tileKinds, baseTiles) {
  if (tileKinds) {
    const row = tileKinds[y];
    if (!Array.isArray(row)) return false;
    return row[x] === 0;
  }
  if (baseTiles) {
    if (y < 0 || y >= baseTiles.length) return false;
    const row = String(baseTiles[y]);
    const cell = row[x];
    if (!cell) return false;
    // S/E are wall portals (non-walkable). Path targets use exitApproach.
    return cell !== "#" && cell !== "B" && cell !== "S" && cell !== "E";
  }
  return false;
}

export function isDiagonalStepAllowed(current, next, tileKinds, baseTiles) {
  const dx = next.x - current.x;
  const dy = next.y - current.y;
  if (Math.abs(dx) !== 1 || Math.abs(dy) !== 1) {
    return true;
  }
  return isPassable({ x: current.x + dx, y: current.y }, tileKinds, baseTiles)
    && isPassable({ x: current.x, y: current.y + dy }, tileKinds, baseTiles);
}

/**
 * A diagonal step that may squeeze between two actors (#1147). Core checks no corners; the Actor
 * keeps clear of those of a wall or a raised barrier. The movement grid closes an actor's cell, the
 * terrain does not.
 */
function isSqueezeAllowed(current, next, tileKinds, baseTiles) {
  const leavesRoom = (cell) => isPassable(cell, tileKinds, baseTiles)
    || (isPassable(cell, null, baseTiles) && tileKinds?.[cell.y]?.[cell.x] !== RAISED_BARRIER_TILE_KIND);
  return leavesRoom({ x: next.x, y: current.y }) && leavesRoom({ x: current.x, y: next.y });
}

/**
 * A route from `start` to `goal`. It keeps clear of other actors' corners when it can and squeezes
 * between two of them when that is the only way (#1147). A raised barrier (#413) blocks now but
 * erodes in time: the route goes round one when it can, and through it only when there is no other
 * way, so the actor waits it out at the barrier rather than deciding the goal is unreachable.
 */
export function findPath(start, goal, tileKinds, baseTiles) {
  const route = findOpenPath(start, goal, tileKinds, baseTiles)
    ?? (tileKinds && baseTiles ? findOpenPath(start, goal, tileKinds, baseTiles, isSqueezeAllowed) : null);
  if (route || !tileKinds?.some?.((row) => Array.isArray(row) && row.includes(RAISED_BARRIER_TILE_KIND))) return route;
  const opened = tileKinds.map((row) => (Array.isArray(row)
    ? row.map((kind) => (kind === RAISED_BARRIER_TILE_KIND ? 0 : kind)) : row));
  return findOpenPath(start, goal, opened, baseTiles);
}

function findOpenPath(start, goal, tileKinds, baseTiles, stepAllowed = isDiagonalStepAllowed) {
  if (!start || !goal) return null;
  if (start.x === goal.x && start.y === goal.y) return [start];
  const height = tileKinds ? tileKinds.length : baseTiles ? baseTiles.length : 0;
  const width = tileKinds && Array.isArray(tileKinds[0]) ? tileKinds[0].length : baseTiles && baseTiles[0] ? String(baseTiles[0]).length : 0;
  if (width === 0 || height === 0) return null;

  // Breadth-first over cell indexes: visit order matches the eight-way deltas, so
  // the path is the same one a keyed search finds, without a string per cell.
  const NONE = -1;
  const FROM_START = -2;
  const cells = width * height;
  const parent = new Int32Array(cells).fill(NONE);
  const queue = new Int32Array(cells);
  const inBounds = (x, y) => x >= 0 && y >= 0 && x < width && y < height;
  const goalIndex = inBounds(goal.x, goal.y) ? goal.y * width + goal.x : NONE;
  if (inBounds(start.x, start.y)) parent[start.y * width + start.x] = FROM_START;
  const toPath = (index) => {
    const path = [];
    for (let at = index; at !== FROM_START; at = parent[at]) {
      path.push({ x: at % width, y: Math.floor(at / width) });
    }
    path.push({ x: start.x, y: start.y });
    return path.reverse();
  };
  let head = 0;
  let tail = 0;
  let current = { x: start.x, y: start.y };
  let currentIndex = FROM_START;
  for (;;) {
    for (const delta of DEFAULT_DELTAS) {
      const next = { x: current.x + delta.dx, y: current.y + delta.dy };
      if (!inBounds(next.x, next.y)) continue;
      const index = next.y * width + next.x;
      if (parent[index] !== NONE) continue;
      const isGoal = index === goalIndex;
      if ((!isPassable(next, tileKinds, baseTiles) && !isGoal)
        || !stepAllowed(current, next, tileKinds, baseTiles)) {
        continue;
      }
      parent[index] = currentIndex;
      if (isGoal) return toPath(index);
      queue[tail] = index;
      tail += 1;
    }
    if (head >= tail) break;
    currentIndex = queue[head];
    head += 1;
    current = { x: currentIndex % width, y: Math.floor(currentIndex / width) };
  }
  return null;
}

/** How many steps more than the shortest an actor walks to the exit to take less harm (#1109). */
const SAFER_ROUTE_EXTRA_STEPS = 4;

/**
 * #1109: the route that takes the least harm among those at most SAFER_ROUTE_EXTRA_STEPS longer than
 * `shortest`, the shorter first on a tie. `knownHarm` maps "x,y" to the harm the actor saw there.
 * Walking it and planning again never turns back: what is left of a route is still on offer from its
 * next cell, so each turn's choice is no worse and one step shorter.
 */
function leastHarmRoute(shortest, tileKinds, baseTiles, knownHarm) {
  const harmAt = (cell) => knownHarm?.[`${cell.x},${cell.y}`]?.harm ?? 0;
  if (!knownHarm || !Array.isArray(baseTiles) || !shortest.slice(1).some((cell) => harmAt(cell) > 0)) return shortest;
  const start = shortest[0];
  const goal = shortest.at(-1);
  const height = baseTiles.length;
  const width = String(baseTiles[0]).length;
  const open = openCells(width, tileKinds, baseTiles);
  const canStep = (from, to) => isDiagonalStepAllowed(from, to, tileKinds, baseTiles);
  const out = stepsFrom(start, width, open, open);
  const back = stepsFrom(goal, width, open, open);
  const limit = shortest.length - 1 + SAFER_ROUTE_EXTRA_STEPS;
  const goalIndex = goal.y * width + goal.x;
  // Least harm to stand on each cell after exactly `step` steps.
  let layer = new Map([[start.y * width + start.x, { harm: 0, cell: start, from: null }]]);
  let best = null;
  for (let step = 1; step <= limit && layer.size > 0; step += 1) {
    const next = new Map();
    for (const node of layer.values()) {
      for (const delta of DEFAULT_DELTAS) {
        const cell = { x: node.cell.x + delta.dx, y: node.cell.y + delta.dy };
        const index = cell.y * width + cell.x;
        if (cell.x < 0 || cell.y < 0 || cell.x >= width || cell.y >= height || out[index] < 0 || back[index] < 0
          || step + back[index] > limit || !canStep(node.cell, cell)) continue;
        const harm = node.harm + harmAt(cell);
        if (harm < (next.get(index)?.harm ?? Infinity)) next.set(index, { harm, cell, from: node });
      }
    }
    const arrived = next.get(goalIndex);
    if (arrived && arrived.harm < (best?.harm ?? Infinity)) best = arrived;
    next.delete(goalIndex);
    layer = next;
  }
  const route = [];
  for (let node = best; node; node = node.from) route.push(node.cell);
  return route.length > 1 ? route.reverse() : shortest;
}

export function buildMoveProposal({ observation, payload, simConfig }) {
  const view = resolveObservationView(observation);
  if (!view) return [];
  const baseTiles = resolveBaseTiles(payload, view, simConfig);
  const exit = resolveExit(payload, view, baseTiles, simConfig);
  const tileKinds = resolveTileKinds(view, payload);
  const actor = resolveActor(view, payload?.actorId, observation);
  if (!actor || !actor.position) return [];
  const actorRecord = resolveActorRecord(view, payload?.actorId, observation);
  if (actorRecord?.capabilities?.canMove === false || actor?.capabilities?.canMove === false) {
    return [{ kind: "wait" }];
  }
  if (!actorCanExit(actorRecord) || !actorCanExit(actor) || !actorCanExit(payload?.configuredActor)) {
    return [{ kind: "wait" }];
  }
  if (!exit) return [];
  if (actorRecord?.motivation?.mobility === "stationary") {
    return [{ kind: "wait" }];
  }
  // The exit is a wall portal beside its approach: from the approach, step onto it,
  // then stay there for core's exit dwell.
  const portal = findExitFromTiles(baseTiles);
  if (portal && actor.position.x === portal.x && actor.position.y === portal.y) return [{ kind: "wait" }];
  if (portal && actor.position.x === exit.x && actor.position.y === exit.y
    && chebyshevDistance(actor.position, portal) === 1) {
    return [{ kind: "move", params: { target: portal } }];
  }
  const shortest = findPath(actor.position, exit, tileKinds, baseTiles);
  const path = shortest ? leastHarmRoute(shortest, tileKinds, baseTiles, payload?.knownHarm)
    : findWayUpToHolder(actor.position, exit, tileKinds, baseTiles);
  if (!path || path.length < 2) return [];
  const to = path[1];
  return [{ kind: "move", params: { target: to } }];
}

/** The tile kinds with every other actor that can move cleared: the way as it is once they have moved on. */
function withoutMobileActors(tileKinds, view, actorId, baseTiles) {
  if (!tileKinds || !Array.isArray(view?.actors)) return tileKinds;
  const cleared = tileKinds.map((row) => (Array.isArray(row) ? [...row] : row));
  for (const other of view.actors) {
    if (!other?.position || other.id === actorId || other.capabilities?.canMove === false) continue;
    const { x, y } = other.position;
    if (Array.isArray(cleared[y]) && cleared[y][x] !== undefined && isPassable({ x, y }, null, baseTiles)) cleared[y][x] = 0;
  }
  return cleared;
}

/**
 * #645: whether to hold ground this tick because another actor holds the shortest route.
 *
 * A delver sees only what is adjacent, so a patrol that crosses a one-wide gateway is in sight
 * from one cell and out of sight from the next. Re-planning every tick with no memory, the
 * delver walked up to the gateway, saw it held, stepped back along the longer detour, lost
 * sight and re-planned through the gateway: a two-cycle that never arrived. The step back is
 * the problem, not the detour, so the hold applies only when the planned step does NOT close on
 * the exit (a detour that closes on it is walked as before). A held way is then waited out or
 * detoured on a seeded per-tick coin: stateless (the context stays serializable), identical for
 * the same seed and tick, and it breaks the lockstep with a patrol. A blocker that never moves
 * costs the delver the same detour a few ticks later, never a standstill.
 *
 * `step` is the move `buildMoveProposal` planned. "Held" means the shortest route, with every
 * actor that can move taken away, has another actor on its next cell. Actors that cannot move
 * (barrier furniture) stay walls: they hold nothing for a moment. Terrain, raised barriers and a free route are never "held".
 */
export function holdsForHeldRoute({ observation, payload, simConfig, step, personaSeed }) {
  const target = step?.params?.target;
  if (step?.kind !== "move" || !target) return false;
  const view = resolveObservationView(observation);
  if (!view) return false;
  const baseTiles = resolveBaseTiles(payload, view, simConfig);
  const exit = resolveExit(payload, view, baseTiles, simConfig);
  const actor = resolveActor(view, payload?.actorId, observation);
  if (!exit || !actor?.position) return false;
  const tileKinds = resolveTileKinds(view, payload);
  const route = findPath(actor.position, exit, withoutMobileActors(tileKinds, view, payload?.actorId, baseTiles), baseTiles);
  if (!route || route.length < 2) return false;
  if (!isOccupied(route[1], view, payload?.actorId)) return false;
  // Only a true detour: a route round the holder that is no longer than the shortest one loses
  // nothing, and no route round it at all is walked up to the holder as before.
  const around = findPath(actor.position, exit, tileKinds, baseTiles);
  if (!around || around.length <= route.length) return false;
  const before = chebyshevDistance(actor.position, exit);
  const after = chebyshevDistance(target, exit);
  if (Number.isFinite(before) && Number.isFinite(after) && after < before) return false;
  const tick = Number.isFinite(payload?.tick) ? payload.tick : view.tick;
  const seed = resolveActorRandomSeed(view, payload?.actorId, payload, personaSeed);
  return deterministicRandom(seed, payload?.actorId, tick, 645) < 0.5;
}

/**
 * Whether two alignments are on one side. The Actor's single allegiance rule: unknown or
 * missing alignments are never allied, so a consumer cannot guess "allied" by default.
 */
export function alignmentsAreAllied(selfAlignment, otherAlignment) {
  if (typeof selfAlignment !== "string" || typeof otherAlignment !== "string") return false;
  const self = selfAlignment.trim().toLowerCase();
  const other = otherAlignment.trim().toLowerCase();
  return Boolean(self && other && self === other);
}

/** Other actors still in the level, split by allegiance to `actorId`, each with its distance. */
export function sideOf(view, actorId) {
  const actors = Array.isArray(view?.actors) ? view.actors : [];
  const self = actors.find((entry) => entry?.id === actorId);
  const allies = [];
  const hostiles = [];
  if (!self?.position) return { allies, hostiles };
  for (const other of actors) {
    if (!other?.position || other.id === actorId || ["defeated", "exited"].includes(other.lifecycle)) continue;
    const entry = { actor: other, distance: chebyshevDistance(self.position, other.position) };
    (alignmentsAreAllied(self.alignment, other.alignment) ? allies : hostiles).push(entry);
  }
  const byDistance = (a, b) => a.distance - b.distance || (a.actor.id < b.actor.id ? -1 : a.actor.id > b.actor.id ? 1 : 0);
  return { allies: allies.sort(byDistance), hostiles: hostiles.sort(byDistance) };
}

/**
 * Every first step on a shortest route to the exit, in step order (#311). Where
 * `buildMoveProposal` answers with anything other than one routed step (a wait, the
 * portal step, a blocked route), that answer stands: there is no choice to make.
 */
export function buildExitSteps({ observation, payload, simConfig }) {
  const fallback = buildMoveProposal({ observation, payload, simConfig });
  const view = resolveObservationView(observation);
  const actor = resolveActor(view, payload?.actorId, observation);
  if (fallback.length !== 1 || fallback[0].kind !== "move" || !actor?.position) return { fallback, steps: [] };
  const baseTiles = resolveBaseTiles(payload, view, simConfig);
  const exit = resolveExit(payload, view, baseTiles, simConfig);
  const tileKinds = resolveTileKinds(view, payload);
  const route = findPath(actor.position, exit, tileKinds, baseTiles);
  if (!route || route.length < 2) return { fallback, steps: [] };
  // #1109: with harm on the shortest way the planned step went round it, or could not: no choice left.
  if (route.slice(1).some((cell) => payload?.knownHarm?.[`${cell.x},${cell.y}`])) {
    return { fallback, steps: [fallback[0].params.target] };
  }
  // Its own cell is free once it has stepped off; closed, a dead end beside it would seem to lead on (#1147).
  const vacated = tileKinds?.map((row, y) => (y === actor.position.y && Array.isArray(row)
    ? row.map((kind, x) => (x === actor.position.x ? 0 : kind)) : row)) ?? null;
  const steps = [];
  for (const delta of DEFAULT_DELTAS) {
    const to = { x: actor.position.x + delta.dx, y: actor.position.y + delta.dy };
    if (!isPassable(to, tileKinds, baseTiles) || !isDiagonalStepAllowed(actor.position, to, tileKinds, baseTiles)) continue;
    const onward = findPath(to, exit, vacated, baseTiles);
    if (onward && onward.length === route.length - 1) steps.push(to);
  }
  return { fallback, steps: steps.length > 0 ? steps : [fallback[0].params.target] };
}

/** Impassable cells within two tiles of `position`: how close it keeps to the walls. */
export function wallsNear(position, tileKinds, baseTiles) {
  let walls = 0;
  for (let dy = -2; dy <= 2; dy += 1) {
    for (let dx = -2; dx <= 2; dx += 1) {
      if (!isPassable({ x: position.x + dx, y: position.y + dy }, tileKinds, baseTiles)) walls += 1;
    }
  }
  return walls;
}

/**
 * When no route to the goal is open (wardens hold a corridor, barriers seal it), walk to the open
 * cell the terrain puts nearest the goal: the actor closes in on whoever or whatever holds the way
 * instead of waiting out the run. The cell is the same from every step on the way there, so the
 * walk ends beside the holder rather than pacing between two cells. Null when terrain itself has
 * no route, or the actor already stands on that cell. `start` may be a portal nobody may step onto.
 */
function findWayUpToHolder(start, goal, tileKinds, baseTiles) {
  if (!Array.isArray(tileKinds) || !Array.isArray(baseTiles)) return null;
  const width = String(baseTiles[0] ?? "").length;
  const open = openCells(width, tileKinds, baseTiles);
  const terrain = openCells(width, null, baseTiles);
  // With the live grid closing the corners, a cell round the corner from a holder counts as further
  // than the one facing it: had squeezing past the corner led to the goal, findPath had found it.
  const facing = stepsFrom(goal, width, terrain, open);
  const byTerrain = stepsFrom(goal, width, terrain, terrain);
  const reachable = stepsFrom(start, width, open, open);
  // Ties go to the cell nearer by terrain alone, so an actor still steps round a partner (#368), then to the nearest.
  const before = (a, b) => facing[a] - facing[b] || byTerrain[a] - byTerrain[b] || reachable[a] - reachable[b];
  let best = -1;
  for (let cell = 0; cell < reachable.length; cell += 1) {
    if (reachable[cell] >= 0 && facing[cell] >= 0 && (best < 0 || before(cell, best) < 0)) best = cell;
  }
  if (best < 0 || reachable[best] === 0) return null;
  return findPath(start, { x: best % width, y: Math.floor(best / width) }, tileKinds, baseTiles);
}

/** The cells a walk may enter, as a flat grid of 1 and 0. */
function openCells(width, tileKinds, baseTiles) {
  return Uint8Array.from({ length: width * baseTiles.length }, (_, cell) =>
    (isPassable({ x: cell % width, y: Math.floor(cell / width) }, tileKinds, baseTiles) ? 1 : 0));
}

/** Steps from `origin` to each cell a walk over `open` can reach, -1 where it cannot; `corners` closes diagonals. */
function stepsFrom(origin, width, open, corners) {
  const steps = new Int32Array(open.length).fill(-1);
  if (!(origin.x >= 0 && origin.x < width && origin.y >= 0 && origin.y * width < open.length)) return steps;
  const queue = new Int32Array(open.length);
  steps[origin.y * width + origin.x] = 0;
  queue[0] = origin.y * width + origin.x;
  for (let head = 0, tail = 1; head < tail; head += 1) {
    const x = queue[head] % width;
    const y = Math.floor(queue[head] / width);
    for (const { dx, dy } of DEFAULT_DELTAS) {
      const next = (y + dy) * width + x + dx;
      if (x + dx < 0 || x + dx >= width || next < 0 || next >= open.length || steps[next] !== -1 || !open[next]) continue;
      if (dx !== 0 && dy !== 0 && !(corners[y * width + x + dx] && corners[(y + dy) * width + x])) continue;
      steps[next] = steps[queue[head]] + 1;
      queue[tail] = next;
      tail += 1;
    }
  }
  return steps;
}

/** Every cell on a room's edge, clockwise from its top-left corner. */
function roomPerimeterCells(room) {
  const x0 = room.x;
  const y0 = room.y;
  const x1 = room.x + room.width - 1;
  const y1 = room.y + room.height - 1;
  if (x1 <= x0 || y1 <= y0) return [];
  const ring = [];
  for (let x = x0; x <= x1; x += 1) ring.push({ x, y: y0 });
  for (let y = y0 + 1; y <= y1; y += 1) ring.push({ x: x1, y });
  for (let x = x1 - 1; x >= x0; x -= 1) ring.push({ x, y: y1 });
  for (let y = y1 - 1; y >= y0 + 1; y -= 1) ring.push({ x: x0, y });
  return ring;
}

export function roomPerimeterRing(room, tileKinds, baseTiles) {
  // A room may be carved so part of its rectangle is wall. Patrolling the walkable
  // subset keeps the circuit legal rather than proposing moves core will refuse.
  return roomPerimeterCells(room).filter((cell) => isPassable(cell, tileKinds, baseTiles));
}

export function roomContaining(position, rooms) {
  if (!Array.isArray(rooms) || !position) return null;
  for (const room of rooms) {
    if (!isObject(room)) continue;
    const { x, y, width, height } = room;
    if (![x, y, width, height].every((v) => Number.isInteger(v))) continue;
    if (position.x >= x && position.x <= x + width - 1
      && position.y >= y && position.y <= y + height - 1) {
      return room;
    }
  }
  return null;
}

export function resolveRooms(payload, view, simConfig) {
  const fromConfig = simConfig?.layout?.data?.rooms;
  if (Array.isArray(fromConfig)) return fromConfig;
  const fromPayload = payload?.simConfig?.layout?.data?.rooms;
  if (Array.isArray(fromPayload)) return fromPayload;
  const fromView = view?.rooms;
  return Array.isArray(fromView) ? fromView : [];
}

/** The salt of the patrol's hold-or-detour coin, apart from the actor's other seeded draws. */
const PATROL_HOLD_SALT = 1105;

/**
 * Routes from `start` to every cell of `room` it can walk to without leaving it, from one flood
 * fill of the room. Returns a lookup: the route to a cell as its first step and length, or null.
 */
function routesInRoom(start, room, tileKinds, baseTiles) {
  const inside = ({ x, y }) => x >= room.x && x < room.x + room.width && y >= room.y && y < room.y + room.height;
  const keyOf = ({ x, y }) => (y - room.y) * room.width + (x - room.x);
  const routes = new Map([[keyOf(start), { first: null, length: 0 }]]);
  const queue = [start];
  for (let head = 0; head < queue.length; head += 1) {
    const from = queue[head];
    const { first, length } = routes.get(keyOf(from));
    for (const delta of DEFAULT_DELTAS) {
      const next = { x: from.x + delta.dx, y: from.y + delta.dy };
      if (!inside(next) || routes.has(keyOf(next)) || !isPassable(next, tileKinds, baseTiles)
        || !isDiagonalStepAllowed(from, next, tileKinds, baseTiles)) continue;
      routes.set(keyOf(next), { first: first ?? next, length: length + 1 });
      queue.push(next);
    }
  }
  return (cell) => (inside(cell) && !sameCell(cell, start) ? routes.get(keyOf(cell)) ?? null : null);
}

/** The actor's room, the free cells of its edge and the routes in it; null when there is no circuit to walk. */
function patrolCircuit({ observation, payload, simConfig }) {
  const view = resolveObservationView(observation);
  const actor = view ? resolveActor(view, payload?.actorId, observation) : null;
  if (!actor?.position) return null;
  const baseTiles = resolveBaseTiles(payload, view, simConfig);
  const tileKinds = resolveTileKinds(view, payload);
  const room = roomContaining(actor.position, resolveRooms(payload, view, simConfig));
  if (!room) return null;
  const ring = roomPerimeterRing(room, tileKinds, baseTiles);
  return { view, position: actor.position, room, ring, tileKinds, baseTiles,
    routeTo: routesInRoom(actor.position, room, tileKinds, baseTiles) };
}

/**
 * #1105: the ring cell a looping patroller is heading for this turn, or null when it can reach none.
 *
 * Room furniture and other actors stand on the ring, so the way to the next free ring cell can leave
 * it. Judged from the current cell alone, an actor off the ring went back to the nearest ring cell,
 * the one it had just left, for ever. It therefore keeps its heading (`previous`, from the Actor's
 * context) until it arrives, then takes the next free ring cell clockwise that it can walk to.
 */
export function resolvePatrolHeading({ observation, payload, simConfig, previous = null }) {
  const circuit = patrolCircuit({ observation, payload, simConfig });
  if (!circuit) return null;
  const { position, room, ring, routeTo } = circuit;
  const open = ring.filter((cell) => routeTo(cell));
  const from = previous && roomContaining(previous, [room]) ? previous : null;
  if (from && open.some((cell) => sameCell(cell, from))) return { ...from };
  // The whole perimeter, taken cells included, so a heading that has since been taken still says
  // where on the circuit the actor was.
  const order = roomPerimeterCells(room);
  const at = order.findIndex((cell) => sameCell(cell, from ?? position));
  if (at < 0) {
    const nearest = nearestRingCell(position, open);
    return nearest ? { ...nearest } : null;
  }
  for (let step = 1; step <= order.length; step += 1) {
    const cell = order[(at + step) % order.length];
    if (open.some((entry) => sameCell(entry, cell))) return { ...cell };
  }
  return null;
}

/**
 * The step of a patrol. When an actor that can move holds the shorter way to the heading, going the
 * long way round means turning back, so it waits or detours on a seeded coin, as an explorer does (#645).
 */
export function buildPatrolProposals({ observation, payload, simConfig, personaSeed, heading = null }) {
  const circuit = patrolCircuit({ observation, payload, simConfig });
  if (!circuit) return [];
  const { view, position, room, tileKinds, baseTiles, routeTo } = circuit;
  const tick = Number.isFinite(payload?.tick) ? payload.tick : 0;
  const route = heading ? routeTo(heading) : null;
  if (!route) return [];
  const shortest = routesInRoom(position, room, withoutMobileActors(tileKinds, view, payload?.actorId, baseTiles), baseTiles)(heading);
  if (shortest && shortest.length < route.length && isOccupied(shortest.first, view, payload?.actorId)
    && deterministicRandom(resolveActorRandomSeed(view, payload?.actorId, payload, personaSeed), payload?.actorId, tick, PATROL_HOLD_SALT) < 0.5) {
    return [{ kind: "wait" }];
  }
  return [{ kind: "move", params: { target: { ...route.first } } }];
}

export function nearestRingCell(position, ring) {
  let best = null;
  let bestDistance = Infinity;
  for (const cell of ring) {
    const distance = chebyshevDistance(position, cell);
    // Ties break on the ring's own order, which is deterministic — replay compares runs
    // frame by frame, so "whichever came first" must mean the same thing every run.
    if (distance < bestDistance) {
      bestDistance = distance;
      best = cell;
    }
  }
  return best;
}

export function resolveActorRandomSeed(view, actorId, payload, personaSeed) {
  if (view?.actors && Array.isArray(view.actors)) {
    const self = view.actors.find((a) => a && a.id === actorId);
    if (self?.motivation?.seed !== undefined && self.motivation.seed !== null) {
      return self.motivation.seed;
    }
  }
  const configActors = payload?.initialState?.actors;
  if (Array.isArray(configActors)) {
    const configActor = configActors.find((a) => a && a.id === actorId);
    if (configActor?.motivation?.seed !== undefined && configActor.motivation.seed !== null) {
      return configActor.motivation.seed;
    }
  }
  if (payload?.seed !== undefined && payload?.seed !== null) return payload.seed;
  // #791: the run's seed, for every draw that does not name its own. It was 0 for all of them.
  const runSeed = payload?.simConfig?.seed;
  if (runSeed !== undefined && runSeed !== null) return runSeed;
  if (personaSeed !== undefined && personaSeed !== null) return personaSeed;
  return 0;
}

export function hashRandomInputs(seed, actorId, tick) {
  const text = `${String(seed)}:${String(actorId)}:${String(Number.isFinite(tick) ? tick : 0)}`;
  let hash = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  // Final mix (mulberry32-style) so nearby hashes decorrelate before use.
  hash ^= hash << 13;
  hash ^= hash >>> 17;
  hash ^= hash << 5;
  return hash >>> 0;
}

export function deterministicRandom(seed, actorId, tick, salt = 0) {
  const hashed = hashRandomInputs(seed, actorId, (Number.isFinite(tick) ? tick : 0) * 2654435761 + salt);
  return hashed / 4294967296;
}

/** Whether another actor holds the cell, as core has it: a fallen or departed one, or one that does not block, does not. */
export function isOccupied(position, view, actorId) {
  if (!view?.actors || !Array.isArray(view.actors)) return false;
  return view.actors.some(
    (other) => other && other.id !== actorId && other.position && other.capabilities?.blocksMovement !== false
      && !["defeated", "exited"].includes(other.lifecycle)
      && other.position.x === position.x && other.position.y === position.y,
  );
}

/**
 * Where a landed push or pull of `slot` from `caster` sends what stood at `struck` (core's rule, #482,
 * #536): its intensity times its kind's `displaceSteps` cells along the line, a push never past the
 * caster's own range, none into a wall or an actor in sight. For an actor whose own cast knocked its
 * target out of its sight. It reads the terrain and not the movement grid, which marks the cell of
 * every actor, unseen ones and the target itself included.
 */
export function knockedTo({ caster, struck, slot, baseTiles, view, actorId }) {
  const away = slot.expression === "push" ? 1 : -1;
  const step = { x: Math.sign(struck.x - caster.x) * away, y: Math.sign(struck.y - caster.y) * away };
  if (step.x === 0 && step.y === 0) return { ...struck };
  const intensity = Number.isInteger(slot.intensity) && slot.intensity > 0 ? slot.intensity : 1;
  const steps = intensity * (affinityTableRow(slot.kind)?.displaceSteps ?? 1);
  let at = { x: struck.x, y: struck.y };
  for (let moved = 0; moved < steps; moved += 1) {
    const next = { x: at.x + step.x, y: at.y + step.y };
    if (chebyshevDistance(caster, next) > slot.stacks || (next.x === caster.x && next.y === caster.y)
      || !isPassable(next, null, baseTiles) || !isDiagonalStepAllowed(at, next, null, baseTiles)
      || isOccupied(next, view, actorId)) break;
    at = next;
  }
  return at;
}

export function isReserved(position, reservedTargets) {
  if (!Array.isArray(reservedTargets) || reservedTargets.length === 0) return false;
  return reservedTargets.some((target) => target && target.x === position.x && target.y === position.y);
}

/** Whether a straight look from one cell to another crosses nothing that closes a cell. */
function inPlainSight(from, to, tileKinds, baseTiles) {
  const shut = (cell) => !(cell.x === to.x && cell.y === to.y) && !isPassable(cell, tileKinds, baseTiles);
  return lineOfSightSteps(from, to).every(({ cell, corner }) => !shut(cell) && !(corner && (shut(corner[0]) || shut(corner[1]))));
}

/**
 * #1108: where an escort looks for an ally that went out of sight while moving by `heading`: the
 * nearest cell further that way that it cannot see from here, such as the one behind a doorway; with
 * all of it in plain sight, the cell furthest that way. Where that way ends, the ally turned off it,
 * so the nearest cell out of sight in any direction. Never back through `came`, the cell it came from.
 * Null when there is none within `steps`.
 */
export function trailEnd({ from, came = null, heading, steps, tileKinds, baseTiles }) {
  const progress = (cell) => (cell.x - from.x) * heading.dx + (cell.y - from.y) * heading.dy;
  const walked = new Map([[`${from.x},${from.y}`, 0]]);
  if (came) walked.set(`${came.x},${came.y}`, steps);
  const queue = [from];
  let hidden = null;
  let furthest = null;
  let turnedOff = null;
  for (let head = 0; head < queue.length; head += 1) {
    const cell = queue[head];
    const length = walked.get(`${cell.x},${cell.y}`);
    if (hidden && length > hidden.length) break;
    const gain = progress(cell);
    if ((gain > (hidden?.gain ?? 0) || !turnedOff) && !inPlainSight(from, cell, tileKinds, baseTiles)) {
      turnedOff ??= { cell };
      if (gain > 0) hidden = { cell, length, gain };
    }
    if (gain > (furthest?.gain ?? 0)) furthest = { cell, gain };
    if (length === steps) continue;
    for (const delta of DEFAULT_DELTAS) {
      const next = { x: cell.x + delta.dx, y: cell.y + delta.dy };
      const key = `${next.x},${next.y}`;
      if (walked.has(key) || !isPassable(next, tileKinds, baseTiles)
        || !isDiagonalStepAllowed(cell, next, tileKinds, baseTiles)) continue;
      walked.set(key, length + 1);
      queue.push(next);
    }
  }
  return (hidden ?? furthest ?? turnedOff)?.cell ?? null;
}

/** The cells `start` can walk to without going more than `radius` tiles from it. */
function cellsWithin(start, radius, tileKinds, baseTiles) {
  const seen = new Set([`${start.x},${start.y}`]);
  const queue = [start];
  for (let head = 0; head < queue.length; head += 1) {
    const from = queue[head];
    for (const delta of DEFAULT_DELTAS) {
      const next = { x: from.x + delta.dx, y: from.y + delta.dy };
      const key = `${next.x},${next.y}`;
      if (seen.has(key) || chebyshevDistance(start, next) > radius || !isPassable(next, tileKinds, baseTiles)
        || !isDiagonalStepAllowed(from, next, tileKinds, baseTiles)) continue;
      seen.add(key);
      queue.push(next);
    }
  }
  return seen;
}

/**
 * #1107: the step an escort takes to let `ally` out when its escorts shut a way it has, or null. A way
 * is shut when a free cell just beyond the escorts' reach, or nearer, could be walked to if the actors
 * this escort sees that can move were gone. It then steps to the free cell furthest from the ally,
 * never closer, and level only when no cell is further (a corridor's bend).
 */
export function stepAsideFor(ally, { actor, view, reach, tileKinds, baseTiles }) {
  const beyond = reach + 1;
  const now = cellsWithin(ally, beyond, tileKinds, baseTiles);
  const cleared = cellsWithin(ally, beyond, withoutMobileActors(tileKinds, view, null, baseTiles), baseTiles);
  const isShut = [...cleared].some((key) => {
    const [x, y] = key.split(",").map(Number);
    return !now.has(key) && isPassable({ x, y }, tileKinds, baseTiles);
  });
  if (!isShut) return null;
  const here = chebyshevDistance(actor.position, ally);
  let best = null;
  for (const { params: { target } } of buildAdjacentMoveProposals({ actor, tileKinds, baseTiles })) {
    const distance = chebyshevDistance(target, ally);
    if (distance < here || (best && distance <= best.distance) || isOccupied(target, view, actor.id)
      || !isDiagonalStepAllowed(actor.position, target, tileKinds, baseTiles)) continue;
    best = { target, distance };
  }
  return best ? { kind: "move", params: { target: best.target } } : null;
}

/** How far a friendly actor lets its nearest ally get before it goes back to it. */
export const FRIENDLY_REACH = 2;

/**
 * #1110: how a posture ranks the steps a mobility motivation offers; the best of them, ties kept.
 * `stealthy` keeps furthest from the nearest hostile in sight. `friendly` keeps within reach of its
 * nearest ally in sight, or as near as it can get. With nobody in sight every step is as good.
 */
function stepsPostureKeeps(cells, { kinds, view, actorId }) {
  const { allies, hostiles } = sideOf(view, actorId);
  let score = null;
  if (kinds.includes("stealthy") && hostiles.length > 0) {
    score = (cell) => Math.min(...hostiles.map((entry) => chebyshevDistance(cell, entry.actor.position)));
  } else if (kinds.includes("friendly") && allies.length > 0) {
    score = (cell) => -Math.max(FRIENDLY_REACH, chebyshevDistance(cell, allies[0].actor.position));
  }
  if (!score) return cells;
  const best = Math.max(...cells.map(score));
  return cells.filter((cell) => score(cell) === best);
}

export function buildRandomMoveProposals({ observation, payload, simConfig, personaSeed, kinds = [] }) {
  const view = resolveObservationView(observation);
  const actorId = payload?.actorId;
  const actor = resolveActor(view, actorId, observation);
  if (!actor?.position || actor?.capabilities?.canMove === false) return [{ kind: "wait" }];

  const baseTiles = resolveBaseTiles(payload, view, simConfig);
  const tileKinds = resolveTileKinds(view, payload);
  const reservedTargets = payload?.reservedTargets;
  const free = buildAdjacentMoveProposals({ actor, tileKinds, baseTiles })
    .map((proposal) => proposal.params.target)
    .filter((cell) => !isOccupied(cell, view, actorId) && !isReserved(cell, reservedTargets));
  const candidates = stepsPostureKeeps(free, { kinds, view, actorId });

  if (candidates.length === 0) {
    return [{ kind: "wait" }];
  }

  const seed = resolveActorRandomSeed(view, actorId, payload, personaSeed);
  const roll = deterministicRandom(seed, actorId, payload?.tick, 0);
  const index = Math.floor(roll * candidates.length) % candidates.length;
  const chosen = candidates[index];

  return [{ kind: "move", params: { target: chosen } }];
}

export { DEFAULT_DELTAS };
