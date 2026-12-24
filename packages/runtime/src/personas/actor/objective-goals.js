/**
 * #1118 (Darren, 2026-12-24): what a thinking actor does next about the level's objectives, before it leaves.
 *
 * It takes the first required objective still open and names one step for it, as a goal `strategy.js`
 * already has: `defeat` or `take` a target it sees, `lead` the ally to bring out, or `reach` a place
 * to look for what it does not see: where it last saw its target, else the nearest floor it has not
 * looked at in the nearest room it has not searched. Objectives that leaving meets by itself (`reach_exit`, `survive`) and the clock
 * (`within`) add no step.
 *
 * It judges by what it saw, not by the Moderator's verdict: a target counts as down once it has seen
 * it down. Every target and room has one budget of turns for the whole level, whatever interrupts it, and
 * is given up when that is spent. So the search always ends and the actor leaves; a target it comes
 * across on its way out is still taken on, from what is left of its budget.
 *
 * Pure: a function of the level, this turn's observation and the memory it returns, which the Actor
 * keeps in its serializable context (`cognition[actorId].level`).
 */
import { levelObjectives } from "../../contracts/objectives.js";
import { actorHoldingsClaimableBy, actorHoldingsOpen } from "../../../../core-ts/src/state/actor-holdings.ts";
import { chebyshevDistance, isPassable } from "./proposal-helpers.js";
import { distancesTo } from "./strategy.js";

/** Turns a target or room may take beyond twice the walk to it (and a room's floor cells), before it is given up. */
export const OBJECTIVE_PATIENCE_TURNS = 40;
const LEAD_DISTANCE = 3;
/** Off any map, so that `distancesTo` measures to every cell. */
const NOWHERE = Object.freeze({ x: -9, y: -9 });
/** Turns without sight of the ally it leads before it takes it to have left, having gone back to look (`lead`). */
const LOST_ALLY_TURNS = 8;

const isDown = (other) => other?.lifecycle === "defeated";
const harms = (holding) => (holding.vitals ?? []).some((grant) => grant.delta < 0);

/** What this turn's observation adds to the memory: who it saw fall, who left, and what it took. */
function learn(memory, { record, view, dealtCasts }) {
  const known = { down: new Set(memory?.down), gone: new Set(memory?.gone), taken: new Set(memory?.taken) };
  for (const other of view.actors) {
    if (isDown(other)) known.down.add(other.id);
    if (other.lifecycle === "exited") known.gone.add(other.id);
    for (const holding of other.holdings ?? []) if (holding.claimedBy === record.id) known.taken.add(`${holding.kind}:${other.id}/${holding.id}`);
  }
  for (const cast of dealtCasts ?? []) if (cast.defeated) known.down.add(cast.targetId);
  return known;
}

/** The targets of a `defeat` objective: the actors it names, or those of the role it names. */
function defeatTargets(params, presentation) {
  if (Array.isArray(params.actorIds)) return params.actorIds;
  return Object.keys(presentation ?? {}).filter((id) => presentation[id]?.category === params.role).sort();
}

/** A room's floor cells, from terrain alone: whoever stands on one does not change the search. */
function floorOf(room, baseTiles) {
  const cells = [];
  for (let y = room.y; y < room.y + room.height; y += 1) {
    for (let x = room.x; x < room.x + room.width; x += 1) if (isPassable({ x, y }, null, baseTiles)) cells.push({ x, y });
  }
  return cells;
}

/**
 * The actor's next step on the level's objectives, or null when it has none left and may leave.
 * @param {number[][]} [args.visibleCells]  1 for each cell the actor sees now; without it, the cells beside it
 * @param {object} args.memory      what it kept from last turn (`level` below), if anything
 * @returns {{ goal: object, level: object } | { goal: null, level: object } | null}
 */
export function nextObjectiveStep({ simConfig, presentation, record, view, tick, tileKinds, baseTiles, dealtCasts, visibleCells, memory }) {
  const objectives = levelObjectives(simConfig).filter((objective) => objective.required
    && ["defeat", "collect", "escort"].includes(objective.kind) && objective.params?.actorId !== record.id);
  if (objectives.length === 0) return null;
  const known = learn(memory, { record, view, dealtCasts });
  const givenUp = new Set(memory?.givenUp);
  const seen = { ...memory?.seen };
  // Walking distance from where it stands to any cell; undefined when there is no way.
  const walkTo = distancesTo(record.position, NOWHERE, tileKinds, baseTiles);
  // The same to a cell someone may stand on, which `walkTo` reads as closed.
  const walkUpTo = (place) => distancesTo(place, record.position, tileKinds, baseTiles)(record.position);
  const sees = ({ x, y }) => (Array.isArray(visibleCells) && visibleCells.length > 0 ? visibleCells[y]?.[x] === 1
    : chebyshevDistance(record.position, { x, y }) <= 1);
  const visible = (id) => view.actors.find((other) => other.id === id && other.position);

  // What the last step was for has used up its turns, or could not be done: it is not tried again.
  const last = memory?.step;
  const budgets = { ...memory?.budgets };
  if (last && (last.failed || budgets[last.for] <= 0)) givenUp.add(last.for);
  for (const purpose of givenUp) delete budgets[purpose];

  // The room it is searching and the cells of it that it has seen, kept while a target interrupts the search.
  let looking = memory?.looking && !givenUp.has(memory.looking.for) ? memory.looking : null;
  const levelWith = (step) => ({ down: [...known.down].sort(), gone: [...known.gone].sort(), taken: [...known.taken].sort(),
    givenUp: [...givenUp].sort(), seen, budgets, ...(looking ? { looking } : {}), ...(step ? { step } : {}) });
  const take = (goal, purpose, place, more = {}, extraTurns = 0) => {
    budgets[purpose] = (budgets[purpose] ?? OBJECTIVE_PATIENCE_TURNS + extraTurns + 2 * (walkUpTo(place) ?? 0)) - 1;
    return { goal, level: levelWith({ for: purpose, ...more }) };
  };
  // Where to look for `wanted`: where it last saw one of them, else the nearest room not searched for this objective.
  const look = (objective, wanted) => {
    for (const id of wanted) {
      const place = seen[id];
      if (!place) continue;
      const purpose = `seen:${id}`;
      if (chebyshevDistance(record.position, place) <= 1 || givenUp.has(purpose) || walkUpTo(place) === undefined) delete seen[id];
      else return take({ kind: "reach", place }, purpose, place);
    }
    const rooms = [];
    for (const [index, room] of (simConfig?.layout?.data?.rooms ?? []).entries()) {
      const purpose = `room:${objective.id}/${room.id ?? index}`;
      if (givenUp.has(purpose) || ![room.x, room.y, room.width, room.height].every(Number.isInteger)) continue;
      const looked = new Set(purpose === looking?.for ? looking.looked : []);
      const floor = floorOf(room, baseTiles);
      floor.filter(sees).forEach(({ x, y }) => looked.add(`${x},${y}`));
      let place = null;
      for (const cell of floor) {
        const steps = looked.has(`${cell.x},${cell.y}`) ? undefined : walkTo(cell);
        if (steps !== undefined && (!place || steps < place.steps)) place = { cell, steps };
      }
      if (place) rooms.push({ purpose, looked, place, size: floor.length });
      else givenUp.add(purpose);
    }
    // It finishes the room it set out for; a nearer one on the way would have it turn back and forth.
    const next = rooms.find(({ purpose }) => purpose === looking?.for)
      ?? rooms.sort((a, b) => a.place.steps - b.place.steps || (a.purpose < b.purpose ? -1 : 1))[0];
    // With no room left it leaves the memory alone: it may be of a room searched for the next objective.
    if (!next) return null;
    looking = { for: next.purpose, looked: [...next.looked].sort() };
    return take({ kind: "reach", place: next.place.cell }, next.purpose, next.place.cell, {}, next.size);
  };

  // Where it last saw whom the objectives name, so a target pushed out of its sight is looked for there first.
  const named = new Set(objectives.flatMap(({ kind, params = {} }) => (kind === "defeat" ? defeatTargets(params, presentation) : [params.actorId])));
  for (const other of view.actors) if (named.has(other.id) && other.position && other.lifecycle === "alive") seen[other.id] = { ...other.position };
  const nearest = (candidates) => [...candidates].sort((a, b) => Number(`act:${b.id}` === last?.for) - Number(`act:${a.id}` === last?.for)
    || chebyshevDistance(record.position, a.position) - chebyshevDistance(record.position, b.position) || (a.id < b.id ? -1 : 1))[0];

  for (const objective of objectives) {
    const { kind, params = {} } = objective;
    const open = (id) => id !== record.id && !known.gone.has(id) && !givenUp.has(`act:${id}`);
    let step = null;
    if (kind === "defeat") {
      const left = defeatTargets(params, presentation).filter((id) => open(id) && !known.down.has(id));
      if (left.length === 0) continue;
      const target = nearest(left.map(visible).filter(Boolean));
      step = target ? take({ kind: "defeat", target: target.id }, `act:${target.id}`, target.position) : look(objective, left);
    } else if (kind === "collect") {
      const taken = [...known.taken].filter((entry) => !params.holdingKind || entry.startsWith(`${params.holdingKind}:`)).length;
      if (taken >= params.count) continue;
      const source = nearest(view.actors.filter((other) => other.position && open(other.id) && actorHoldingsOpen(other)
        && actorHoldingsClaimableBy(record, other) && !(other.holdings ?? []).some(harms)
        && (other.holdings ?? []).some((holding) => holding.claimedBy === null && (!params.holdingKind || holding.kind === params.holdingKind))));
      step = source ? take({ kind: "take", target: source.id }, `act:${source.id}`, source.position) : look(objective, []);
    } else {
      if (!open(params.actorId) || known.down.has(params.actorId)) continue;
      const ally = visible(params.actorId);
      const leading = `act:${params.actorId}`;
      const unseenFrom = ally ? undefined : last?.unseenFrom ?? tick;
      if (!ally && last?.for === leading && tick - unseenFrom >= LOST_ALLY_TURNS) {
        givenUp.add(leading);
        continue;
      }
      // Once met it is led out; `lead` goes back for an ally that falls behind.
      step = ally || last?.for === leading
        ? take({ kind: "lead", target: params.actorId, place: "exit", distance: LEAD_DISTANCE }, leading,
          simConfig?.layout?.data?.exit ?? record.position, unseenFrom === undefined ? {} : { unseenFrom })
        : look(objective, [params.actorId]);
    }
    if (step) return step;
  }
  return { goal: null, level: levelWith(null) };
}
