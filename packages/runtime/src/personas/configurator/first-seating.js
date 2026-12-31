/**
 * The seating the placement objective picks, found by reading order, so the solver's problem can
 * stop there (#370, #1004). The objective first keeps things apart, then gives each thing in turn
 * its earliest cell. So when a seating with nothing touching exists, the answer is the first one
 * met by seating things in order, each on its earliest cell that leaves the rest somewhere to go.
 */

const separation = (left, right) => Math.max(Math.abs(left.x - right.x), Math.abs(left.y - right.y));

/** Cells looked at before giving up, about a second at worst. The solver then gets every cell. */
const MAX_LOOKS = 30_000_000;

/** Things must be further apart than this, or they touch (#370) or one sits in the other's field (#403, #473). */
function clearance(left, right) {
  if (left.actor && right.actor) return 0;
  if (left.actor) return Math.max(left.reach, left.offRingOf?.has(right.key) ? 1 : 0);
  if (right.actor) return clearance(right, left);
  return Math.max(1, left.reach, right.reach);
}

/** Can the things whose cells are running out all have one of their own? */
function everyoneFits(domains) {
  const waiting = [...domains.values()];
  const tight = waiting.filter((domain) => domain.length < waiting.length);
  const owner = new Map();
  const assign = (at, visited) => tight[at].some((cell) => {
    if (visited.has(cell)) return false;
    visited.add(cell);
    if (owner.has(cell) && !assign(owner.get(cell), visited)) return false;
    owner.set(cell, at);
    return true;
  });
  return tight.every((_domain, at) => assign(at, new Set()));
}

/**
 * `things[i]` is `{ key, actor, reach, candidates, offRingOf? }`, in objective order, with candidates as
 * ascending indexes into `cells`; `offRingOf` holds the keys of the pickups an actor must not touch (#1186).
 * `relations` are `{ left, right, near?, far? }` over things: at most `near`
 * or at least `far` cells between them. `fixedPoints` are hazards and resources in place, `{ key, x, y, reach }`.
 * Returns each thing's cell, or null when no seating keeps everything apart or none was found in time.
 */
export function firstSeating({ cells, things, relations = [], fixedPoints = [] }) {
  const relationsOf = things.map(() => []);
  relations.forEach(({ left, right, near = Infinity, far = 0 }) => {
    relationsOf[left].push({ other: right, near, far });
    relationsOf[right].push({ other: left, near, far });
  });
  // A thing related to nothing, with more cells than all the others could spoil, never runs out (#370):
  // it is only checked against what is seated when its turn comes. The rest are watched at every step.
  const reach = Math.max(1, ...things.map((thing) => thing.reach));
  const spoilable = (2 * reach + 1) ** 2 * (things.length - 1);
  const watched = new Map();
  const clear = things.map((thing, index) => {
    const cellsLeft = thing.candidates.filter((cell) => (
      fixedPoints.every((point) => separation(cells[cell], point) > clearance(thing, point))));
    if (relationsOf[index].length > 0 || cellsLeft.length <= spoilable) watched.set(index, cellsLeft);
    return cellsLeft;
  });
  if (clear.some((cellsLeft) => cellsLeft.length === 0) || !everyoneFits(watched)) return null;
  let looks = 0;
  let backedUp = false;
  const seated = [];
  const seat = (domains) => {
    const index = seated.length;
    if (index === things.length) return true;
    const later = new Map([...domains].filter(([other]) => other !== index));
    for (const cell of domains.get(index) ?? clear[index]) {
      if (looks > MAX_LOOKS) return false;
      // A first pass is cheap however many things there are; only searching again can run away.
      looks += backedUp ? 1 + seated.length : 1;
      if (!domains.has(index)
        && seated.some((taken, other) => separation(cells[cell], cells[taken]) <= clearance(things[index], things[other]))) continue;
      const left = new Map();
      for (const [other, domain] of later) {
        looks += domain.length;
        const apart = clearance(things[index], things[other]);
        const between = relationsOf[index].filter((relation) => relation.other === other);
        const kept = domain.filter((option) => {
          const distance = separation(cells[cell], cells[option]);
          return distance > apart && between.every(({ near, far }) => distance <= near && distance >= far);
        });
        if (kept.length === 0) break;
        left.set(other, kept);
      }
      if (left.size < later.size || !everyoneFits(left)) continue;
      seated.push(cell);
      if (seat(left)) return true;
      seated.pop();
      backedUp = true;
    }
    return false;
  };
  return seat(watched) ? seated : null;
}
