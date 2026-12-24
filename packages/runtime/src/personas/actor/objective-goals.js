/**
 * #1118 (Darren, 2026-12-24): what a thinking actor does next about the level's objectives, before it leaves.
 *
 * It takes the first required objective still open and names one step for it, as a goal `strategy.js`
 * already has: `defeat` or `take` a target it sees, or `reach` a place to look for what it does not
 * see: where it last saw its target, else the nearest floor it has not looked at in the nearest room it
 * has not searched. The others add no step: leaving meets `reach_exit` and `survive`, an ally to
 * `escort` walks out by itself or keeps with it, and `within` is only a clock.
 *
 * The build rings chests with barriers, which hide them (#1161). So once every room is searched, a
 * `collect` still short goes on to the floor it found no way to, and opens a barrier to look there.
 *
 * It judges by what it saw, not by the Moderator's verdict: a target counts as down once it has seen
 * it down, and it counts its own takes. Every target and room has one budget of turns for the whole
 * level, whatever interrupts it, and is given up when that is spent. So the search always ends; a
 * target it comes across on its way out is still taken on, from what is left of its budget.
 *
 * Pure: a function of the level, this turn's observation and the memory it returns, which the Actor
 * keeps in its serializable context (`cognition[actorId].level`).
 */
import { levelObjectives } from "../../contracts/objectives.js";
import { actorHoldingsClaimableBy, actorHoldingsOpen } from "../../../../core-ts/src/state/actor-holdings.ts";
import { chebyshevDistance, findPath, isPassable } from "./proposal-helpers.js";
import { distancesTo } from "./strategy.js";

/** Turns a target or room may take beyond twice the walk to it (and a room's width and height), before it is given up. */
export const OBJECTIVE_PATIENCE_TURNS = 40;
/** Turns it waits for a room nobody can walk into just now, someone in the doorway say, before it gives that room up. */
const BLOCKED_ROOM_TURNS = 4;
/** What a turn with no way to a target it sees costs its budget: a few of them give it up. */
const NO_ROUTE_COST = 10;
/** Off any map, so that `distancesTo` measures to every cell. */
const NOWHERE = Object.freeze({ x: -9, y: -9 });

const harms = (holding) => (holding.vitals ?? []).some((grant) => grant.delta < 0);

/** What this turn's observation adds to the memory: who it saw fall, who left, and what it took. */
function learn(memory, { record, view, dealtCasts }) {
  const known = { down: new Set(memory?.down), gone: new Set(memory?.gone), taken: new Set(memory?.taken) };
  for (const other of view.actors) {
    if (other.lifecycle === "defeated") known.down.add(other.id);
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

const cageAt = ({ x, y }) => `cage:${x},${y}`;
const isRoom = (room) => [room?.x, room?.y, room?.width, room?.height].every(Number.isInteger);
const holds = (room, { x, y }) => x >= room.x && y >= room.y && x < room.x + room.width && y < room.y + room.height;

/** `cells` without those `lost` says are given up, nor any joined to one: what shuts one off shuts off the rest. */
function withoutPocket(cells, lost) {
  const pocket = cells.filter(lost);
  let rest = cells.filter((cell) => !lost(cell));
  for (const at of pocket) {
    pocket.push(...rest.filter((cell) => chebyshevDistance(at, cell) <= 1));
    rest = rest.filter((cell) => chebyshevDistance(at, cell) > 1);
  }
  return rest;
}

/**
 * What is left to look at in `room`: the cells seen so far as one character each, row by row
 * (`looked`), and the nearest floor cell not seen that it can walk to (`place`). `shut` are those it
 * cannot walk to. Floor is read from terrain, so whoever stands on it changes nothing.
 */
function surveyRoom(room, { looked, sees, walkTo, baseTiles }) {
  let marks = "";
  let place = null;
  const shut = [];
  for (let index = 0; index < room.width * room.height; index += 1) {
    const cell = { x: room.x + (index % room.width), y: room.y + Math.floor(index / room.width) };
    const known = looked?.[index] === "1" || sees(cell);
    marks += known ? "1" : "0";
    if (known || !isPassable(cell, null, baseTiles)) continue;
    const steps = walkTo(cell);
    if (steps === undefined) shut.push(cell);
    if (steps !== undefined && (!place || steps < place.steps)) place = { cell, steps };
  }
  return { looked: marks, place, shut };
}

/**
 * The actor's next step on the level's objectives, or null when the level has none that need one.
 * `goal` is null when nothing is left to try, and the actor may leave.
 * @param {object} args
 * @param {number[][]} [args.visibleCells]  1 for each cell the actor sees now; without it, the cells beside it
 * @param {object} [args.memory]            what it kept from last turn (`level` below)
 * @param {boolean} [args.opensBarriers]    whether it holds a cast that breaks a barrier
 * @returns {{ goal: object | null, level: object, opensCage?: boolean } | null}
 */
export function nextObjectiveStep({ simConfig, presentation, record, view, tileKinds, baseTiles, dealtCasts, visibleCells, memory, opensBarriers = false }) {
  const objectives = levelObjectives(simConfig).filter((objective) => objective.required && ["defeat", "collect"].includes(objective.kind));
  if (objectives.length === 0) return null;
  const known = learn(memory, { record, view, dealtCasts });
  const givenUp = new Set(memory?.givenUp);
  const seen = { ...memory?.seen };
  const budgets = { ...memory?.budgets };
  const last = memory?.step;
  // What the last step was for has used up its turns, or could not be done: it is not tried again.
  if (last && (last.failed || budgets[last.for] <= 0)) givenUp.add(last.for);
  for (const purpose of givenUp) delete budgets[purpose];
  // The room it is searching and what it has seen of it, kept while a target interrupts the search.
  let looking = memory?.looking && !givenUp.has(memory.looking.for) ? memory.looking : null;

  // Walking distance from where it stands to any cell; undefined when there is no way. Measured only for a search.
  let distances = null;
  const walkTo = (cell) => (distances ??= distancesTo(record.position, NOWHERE, tileKinds, baseTiles))(cell);
  // The same to a cell someone may stand on, which `walkTo` reads as closed.
  const walkUpTo = (place) => distancesTo(place, record.position, tileKinds, baseTiles)(record.position);
  const sees = ({ x, y }) => (Array.isArray(visibleCells) && visibleCells.length > 0 ? visibleCells[y]?.[x] === 1
    : chebyshevDistance(record.position, { x, y }) <= 1);
  // Floor of searched rooms that no way led to and it has not seen since: where a cage may hide a chest.
  const hidden = withoutPocket((memory?.hidden ?? []).filter((cell) => !sees(cell)), (cell) => givenUp.has(cageAt(cell)));
  const visible = (id) => view.actors.find((other) => other.id === id && other.position);

  const levelWith = (step) => ({ down: [...known.down].sort(), gone: [...known.gone].sort(), taken: [...known.taken].sort(),
    givenUp: [...givenUp].sort(), seen, budgets, ...(hidden.length > 0 ? { hidden } : {}), ...(looking ? { looking } : {}), ...(step ? { step } : {}) });
  const take = (goal, purpose, place, extraTurns = 0) => {
    budgets[purpose] = (budgets[purpose] ?? OBJECTIVE_PATIENCE_TURNS + extraTurns + 2 * (walkUpTo(place) ?? 0)) - 1;
    return { goal, level: levelWith({ for: purpose }) };
  };

  /** Open the way to the nearest hidden floor, a chest's cage most likely. */
  const openCage = () => {
    const place = [...hidden]
      .sort((a, b) => Number(cageAt(b) === last?.for) - Number(cageAt(a) === last?.for)
        || chebyshevDistance(record.position, a) - chebyshevDistance(record.position, b) || a.y - b.y || a.x - b.x)[0];
    if (!place) return null;
    // A gap beside it leads in without breaking anything.
    const free = hidden.find((cell) => chebyshevDistance(place, cell) <= 2 && tileKinds?.[cell.y]?.[cell.x] === 0
      && findPath(record.position, cell, tileKinds, baseTiles)?.every(({ x, y }, step) => step === 0 || tileKinds[y]?.[x] === 0));
    return openWayTo(free ?? place);
  };
  const openWayTo = (place) => {
    const walk = distancesTo(place, record.position, null, baseTiles)(record.position) ?? 0;
    return { ...take({ kind: "reach", place }, cageAt(place), place, 2 * walk), opensCage: true };
  };

  /** Look for `wanted`: where it last saw one of them, else through the rooms not yet searched for this objective. */
  const look = (objective, wanted) => {
    for (const id of wanted) {
      const place = seen[id];
      const purpose = `seen:${id}`;
      if (!place || givenUp.has(purpose)) continue;
      if (chebyshevDistance(record.position, place) <= 1) delete seen[id];
      else if (walkUpTo(place) !== undefined) return take({ kind: "reach", place }, purpose, place);
    }
    const rooms = (simConfig?.layout?.data?.rooms ?? []).map((room, index) => ({ room, purpose: `room:${objective.id}/${room?.id ?? index}` }))
      .filter(({ room, purpose }) => isRoom(room) && !givenUp.has(purpose));
    // It finishes the room it set out for; a nearer one on the way would have it turn back and forth.
    rooms.sort((a, b) => Number(b.purpose === looking?.for) - Number(a.purpose === looking?.for));
    let next = null;
    let blocked = null;
    for (const { room, purpose } of rooms) {
      const survey = surveyRoom(room, { looked: purpose === looking?.for ? looking.looked : null, sees, walkTo, baseTiles });
      if (survey.place) {
        if (!next || survey.place.steps < next.survey.place.steps) next = { room, purpose, survey };
        if (purpose === looking?.for) break;
      } else if (survey.shut.length === 0 || holds(room, record.position)) {
        givenUp.add(purpose);
        if (objective.kind === "collect") hidden.push(...survey.shut);
      } else blocked ??= { purpose, shut: survey.shut };
    }
    if (next) {
      looking = { for: next.purpose, looked: next.survey.looked };
      return take({ kind: "reach", place: next.survey.place.cell }, next.purpose, next.survey.place.cell, next.room.width + next.room.height);
    }
    if (!blocked) return objective.kind === "collect" && opensBarriers ? openCage() : null;
    // Every way into what is left is held just now: it waits a few turns before it gives that room up.
    const { purpose, shut } = blocked;
    budgets[purpose] = Math.min(budgets[purpose] ?? BLOCKED_ROOM_TURNS, BLOCKED_ROOM_TURNS) - 1;
    // Barriers may be what holds it: its floor is then hidden like that of any other cage.
    if (budgets[purpose] <= 0 && objective.kind === "collect") hidden.push(...shut);
    return { goal: { kind: "hold", place: { ...record.position }, ticks: BLOCKED_ROOM_TURNS }, level: levelWith({ for: purpose }) };
  };

  // Where it last saw whom the objectives name, so a target pushed out of its sight is looked for there first.
  const named = new Set(objectives.flatMap(({ kind, params = {} }) => (kind === "defeat" ? defeatTargets(params, presentation) : [])));
  for (const other of view.actors) if (named.has(other.id) && other.position && other.lifecycle === "alive") seen[other.id] = { ...other.position };
  const nearest = (candidates) => [...candidates].sort((a, b) => Number(`act:${b.id}` === last?.for) - Number(`act:${a.id}` === last?.for)
    || chebyshevDistance(record.position, a.position) - chebyshevDistance(record.position, b.position) || (a.id < b.id ? -1 : 1))[0];
  const open = (id) => id !== record.id && !known.gone.has(id) && !givenUp.has(`act:${id}`);

  for (const objective of objectives) {
    const { kind, params = {} } = objective;
    let target;
    let wanted = [];
    if (kind === "defeat") {
      wanted = defeatTargets(params, presentation).filter((id) => open(id) && !known.down.has(id));
      if (wanted.length === 0) continue;
      target = nearest(wanted.map(visible).filter(Boolean));
    } else {
      const wants = (holding) => !params.holdingKind || holding.kind === params.holdingKind;
      if ([...known.taken].filter((entry) => wants({ kind: entry.split(":")[0] })).length >= params.count) continue;
      // `take` empties a source, so one that holds anything harmful is left alone.
      target = nearest(view.actors.filter((other) => other.position && open(other.id) && actorHoldingsOpen(other)
        && actorHoldingsClaimableBy(record, other) && !(other.holdings ?? []).some(harms)
        && (other.holdings ?? []).some((holding) => holding.claimedBy === null && wants(holding))));
    }
    const step = target ? take({ kind: kind === "defeat" ? "defeat" : "take", target: target.id }, `act:${target.id}`, target.position)
      : look(objective, wanted);
    if (step) return step;
  }
  return { goal: null, level: levelWith(null) };
}

/** The memory after a turn whose step stalled for `reason`: one that can never be done fails; one with no way there costs more. */
export function afterStall(level, reason) {
  if (!level.step) return level;
  if (["no_effect", "ally_source", "target_gone", "unknown_target"].includes(reason)) return { ...level, step: { ...level.step, failed: true } };
  if (reason !== "no_route") return level;
  return { ...level, budgets: { ...level.budgets, [level.step.for]: level.budgets[level.step.for] - NO_ROUTE_COST } };
}
