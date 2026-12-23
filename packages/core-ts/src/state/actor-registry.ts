import { advanceActorExit, EXIT_DWELL_TICKS } from "../rules/actor-exit.ts";
import type { ActorCastTrail, ActorSpreadEmber, ActorPosition, ActorRecord, ActorRegistrySnapshot, ActorVitalKind, ActorAffinityKey, TerrainKind, AffinityKind, AffinityExpression, ActorVitalRecord } from './actor-types.ts';

import { validateActorRecordVitals, changeActorVital, regenerateActor } from './actor-vitals.ts';
import { chargeActorAffinityUpkeep, recoverActorAffinity } from '../rules/actor-upkeep.ts';
import type { ActorCastPrices } from '../rules/actor-cast.ts';
import { wakeDormantActors } from '../rules/actor-dormancy.ts';
import { chargeMinionUpkeep, restoreMinionBonds } from '../rules/minion-upkeep.ts';

import { validateActorInventory, equipActorAffinity, unequipActorAffinity, spendAffinityCharge, regenerateAffinityCharges } from './actor-inventory.ts';

import { validateActorHoldings, exposeDefeatHoldings, takeActorHolding } from './actor-holdings.ts';

const TERRAIN = new Set<TerrainKind>(['wall', 'floor', 'spawn', 'exit']);

/** ValidationError names a refused move reports (`validate/inputs.ts`). */
export type ActorMoveRejection = 'WrongActor' | 'InvalidCapability' | 'OutOfBounds' | 'NotAdjacent'
  | 'BlockedByWall' | 'ActorCollision';
const ACTOR_FIELDS = new Set([
  'id', 'alignment', 'position', 'lifecycle', 'defeatVital', 'vitals',
  'capabilities', 'motivations', 'affinities', 'activeAffinityKey', 'holdings', 'exitDwell', 'escortOf', 'minionOf', 'bondLapsed', 'affinityExhausted',
  'affinitySlots', 'raisedBy', 'soaked', 'regenPaused', 'fixture', 'dormant', 'watching', 'equippedAffinityKeys', 'exhaustedAffinityKeys', 'equippedAffinityStacks', 'equippedAffinityIntensity',
]);

function validDormancy(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const dormancy = value as Record<string, unknown>;
  const whole = (n: unknown, minimum: number) => Number.isSafeInteger(n) && (n as number) >= minimum;
  if (dormancy.mode === 'proximity') return Object.keys(dormancy).length === 2 && whole(dormancy.radius, 1);
  if (dormancy.mode !== 'room_enter' || Object.keys(dormancy).length !== 2) return false;
  const area = dormancy.area as Record<string, unknown> | undefined;
  return !!area && typeof area === 'object' && Object.keys(area).length === 4
    && whole(area.x, 0) && whole(area.y, 0) && whole(area.width, 1) && whole(area.height, 1);
}

/** Reject values JSON cannot faithfully represent before taking ownership. */
function assertJson(value: unknown, ancestors = new Set<object>()): void {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return;
  if (typeof value === 'number' && Number.isFinite(value)) return;
  if (typeof value !== 'object' || ancestors.has(value)) throw new Error('invalid JSON state');
  if (!Array.isArray(value) && Object.getPrototypeOf(value) !== Object.prototype
    && Object.getPrototypeOf(value) !== null) throw new Error('invalid JSON object');
  if (Object.getOwnPropertySymbols(value).length) throw new Error('invalid JSON symbol');
  for (const [key, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(value))) {
    if (Array.isArray(value) && key === 'length') continue;
    if (!descriptor.enumerable || !('value' in descriptor)) throw new Error('invalid JSON property');
    if (Array.isArray(value) && (!/^(0|[1-9][0-9]*)$/.test(key) || Number(key) >= value.length)) {
      throw new Error('invalid JSON array property');
    }
  }
  ancestors.add(value);
  for (const entry of Array.isArray(value) ? value : Object.values(value)) assertJson(entry, ancestors);
  ancestors.delete(value);
}

/**
 * Detached deep copy, the same value a JSON round trip gives for the plain JSON state the registry
 * holds: a property set to undefined is left out and -0 reads 0. Walking the record is cheaper than
 * serialising it, and every registry read pays this per actor (#361).
 */
export function copyJsonState<T>(value: T): T {
  if (typeof value === 'number') return (value === 0 ? 0 : value) as T;
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(entry => copyJsonState(entry)) as T;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(value)) {
    const entry = (value as Record<string, unknown>)[key];
    if (entry === undefined) continue;
    // Assigning `__proto__` would set the prototype and hide the key from the loader's checks.
    if (key === '__proto__') Object.defineProperty(out, key, { value: copyJsonState(entry), enumerable: true, configurable: true, writable: true });
    else out[key] = copyJsonState(entry);
  }
  return out as T;
}

/** True when `barrier` was raised by `owner`, who walks through it (#413). */
function ownsBarrier(owner: ActorRecord, barrier: ActorRecord): boolean {
  return barrier.raisedBy === owner.id;
}

/**
 * Registry component for the unified engine. No action execution or tick advance.
 * Owns detached records and returns detached views; presentation never enters it.
 */
export function createActorRegistry(input: ActorRegistrySnapshot) {
  assertJson(input);
  const { width, height } = input.dimensions;
  if (!Number.isSafeInteger(width) || width <= 0 || !Number.isSafeInteger(height) || height <= 0
    || !Number.isSafeInteger(width * height)) throw new Error('invalid dimensions');
  if (input.terrain.length !== width * height || [...input.terrain].some(tile => !TERRAIN.has(tile))) {
    throw new Error('invalid terrain');
  }
  const terrain = [...input.terrain];
  let castTrails: ActorCastTrail[] = copyJsonState(input.castTrails ?? []);
  let spreadEmbers: ActorSpreadEmber[] = copyJsonState(input.spreadEmbers ?? []);
  const actors = new Map<string, ActorRecord>();
  const occupancy = new Map<number, ActorRecord[]>();
  function withinBounds(point: ActorPosition): boolean {
    return Number.isSafeInteger(point.x) && Number.isSafeInteger(point.y)
      && point.x >= 0 && point.x < width && point.y >= 0 && point.y < height;
  }
  function index(point: ActorPosition): number { return point.y * width + point.x; }
  function terrainBlocks(point: ActorPosition): boolean {
    return !withinBounds(point) || terrain[index(point)] === 'wall';
  }
  /** One actor record as the registry admits it, the loader's checks and normalization; throws on any refusal. */
  function admitted(record: ActorRecord): ActorRecord {
    if (typeof record.id !== 'string' || !record.id.trim()) throw new Error('invalid actor id');
    if (actors.has(record.id)) throw new Error(`duplicate actor id: ${record.id}`);
    if (Object.keys(record).some(key => !ACTOR_FIELDS.has(key))) throw new Error('unknown actor field');
    if (terrainBlocks(record.position)) throw new Error(`invalid actor position: ${record.id}`);
    if (record.exitDwell !== undefined && (!Number.isSafeInteger(record.exitDwell)
      || record.exitDwell < 0 || record.exitDwell > EXIT_DWELL_TICKS
      || record.lifecycle === 'alive' && record.exitDwell === EXIT_DWELL_TICKS)) throw new Error('invalid exit dwell');
    if (record.affinityExhausted !== undefined && record.affinityExhausted !== true) {
      throw new Error('invalid affinity exhaustion');
    }
    if (record.raisedBy !== undefined && (typeof record.raisedBy !== 'string' || !record.raisedBy)) {
      throw new Error('invalid raised barrier owner');
    }
    if (record.soaked !== undefined && (!Number.isSafeInteger(record.soaked) || record.soaked < 1)) {
      throw new Error('invalid soak turns');
    }
    if (record.regenPaused !== undefined && (!record.regenPaused || typeof record.regenPaused !== 'object'
      || Array.isArray(record.regenPaused) || Object.keys(record.regenPaused).length === 0
      || Object.entries(record.regenPaused).some(([vital, turns]) => !record.vitals[vital as ActorVitalKind]
        || !Number.isSafeInteger(turns) || (turns as number) < 1))) {
      throw new Error('invalid regen pause');
    }
    if (record.fixture !== undefined && record.fixture !== 'wall' && record.fixture !== 'standing') {
      throw new Error('invalid fixture');
    }
    if (record.dormant !== undefined && !validDormancy(record.dormant)) throw new Error('invalid dormancy');
    if (record.watching !== undefined && (!Array.isArray(record.watching) || record.watching.length === 0
      || new Set(record.watching).size !== record.watching.length
      || record.watching.some(id => typeof id !== 'string' || !id || id === record.id))) {
      throw new Error('invalid watching');
    }
    if (record.escortOf !== undefined && (typeof record.escortOf !== 'string' || !record.escortOf
      || record.escortOf === record.id)) {
      throw new Error('invalid escortOf');
    }
    if (record.minionOf !== undefined && (typeof record.minionOf !== 'string' || !record.minionOf
      || record.minionOf === record.id)) {
      throw new Error('invalid minionOf');
    }
    if (record.bondLapsed !== undefined && (record.bondLapsed !== true || record.minionOf === undefined)) {
      throw new Error('invalid bondLapsed');
    }
    const actor = copyJsonState(record);
    validateActorRecordVitals(actor);
    validateActorInventory(actor);
    validateActorHoldings(actor);
    if (actor.lifecycle === 'alive' && actor.vitals[actor.defeatVital]!.current === 0) actor.lifecycle = 'defeated';
    exposeDefeatHoldings(actor);
    return actor;
  }
  for (const record of input.actors) {
    const actor = admitted(record);
    const cell = index(actor.position);
    const occupants = occupancy.get(cell) ?? [];
    if (actor.lifecycle === 'alive' && actor.capabilities.blocksMovement
      && occupants.some(other => other.lifecycle === 'alive' && other.capabilities.blocksMovement
        && !ownsBarrier(actor, other) && !ownsBarrier(other, actor))) {
      throw new Error('conflicting blocking occupancy');
    }
    actors.set(actor.id, actor);
    if (actor.lifecycle !== 'exited') {
      occupants.push(actor);
      occupancy.set(cell, occupants);
    }
  }
  for (const actor of actors.values()) {
    if (actor.escortOf !== undefined && !actors.has(actor.escortOf)) {
      throw new Error(`invalid escortOf: ${actor.id} escorts missing ${actor.escortOf}`);
    }
    if (actor.minionOf !== undefined && !actors.has(actor.minionOf)) {
      throw new Error(`invalid minionOf: ${actor.id} serves missing ${actor.minionOf}`);
    }
  }
  // Ordinal UTF-16 order, never locale-dependent ordering or caller insertion order.
  let ordered = [...actors.values()].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  for (const entries of occupancy.values()) entries.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  function refreshOrder() {
    ordered = [...actors.values()].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    for (const entries of occupancy.values()) entries.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  }
  function blocks(point: ActorPosition, capability: 'blocksMovement' | 'blocksSight'): boolean {
    return terrainBlocks(point) || (occupancy.get(index(point)) ?? [])
      .some(actor => actor.lifecycle === 'alive' && actor.capabilities[capability]);
  }
  /** Why a one-step move would be refused, as a ValidationError name; null when it is legal. */
  // `from` asks about a step that starts somewhere else, as a sprint's second step does (#437).
  function explainMove(id: string, target: ActorPosition, from?: ActorPosition): ActorMoveRejection | null {
    const actor = actors.get(id);
    if (!actor || actor.lifecycle !== 'alive') return 'WrongActor';
    if (!actor.capabilities.canMove) return 'InvalidCapability';
    if (!withinBounds(target)) return 'OutOfBounds';
    const origin = from ?? actor.position;
    if (Math.max(Math.abs(origin.x - target.x), Math.abs(origin.y - target.y)) !== 1) return 'NotAdjacent';
    if (terrainBlocks(target)) return 'BlockedByWall';
    if (actor.capabilities.blocksMovement && (occupancy.get(index(target)) ?? []).some(other => other.lifecycle === 'alive'
      && other.capabilities.blocksMovement && !ownsBarrier(actor, other))) return 'ActorCollision';
    return null;
  }
  return {
    explainMove,
    moveActor(id: string, target: ActorPosition): boolean {
      if (explainMove(id, target) !== null) return false;
      const actor = actors.get(id)!;
      const destination = occupancy.get(index(target)) ?? [];
      const origin = index(actor.position);
      occupancy.set(origin, (occupancy.get(origin) ?? []).filter(other => other.id !== id));
      actor.position = { x: target.x, y: target.y };
      destination.push(actor);
      destination.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
      occupancy.set(index(target), destination);
      return true;
    },
    takeHolding(receiverId: string, sourceId: string, holdingId: string): boolean {
      return takeActorHolding(actors.get(receiverId), actors.get(sourceId), holdingId);
    },
    equipAffinity(id: string, key: ActorAffinityKey, replaceKey?: ActorAffinityKey, stacks?: number, intensity?: number): boolean {
      return equipActorAffinity(actors.get(id), key, replaceKey, stacks, intensity);
    },
    unequipAffinity(id: string, key: ActorAffinityKey): boolean { return unequipActorAffinity(actors.get(id), key); },
    /** #971: pay one use from the entry's own charge; false when it has none (pay from vitals). */
    spendAffinityCharge(id: string, key: ActorAffinityKey, cost: number): boolean {
      return spendAffinityCharge(actors.get(id), key, cost);
    },
    changeVital(id: string, key: ActorVitalKind, delta: number): number {
      const actor = actors.get(id);
      const actual = changeActorVital(actor, key, delta);
      if (actor) exposeDefeatHoldings(actor);
      return actual;
    },
    /** #906: wake each dormant actor whose trigger holds; returns the ids woken. Call before fields resolve. */
    wakeDormant(): string[] {
      return wakeDormantActors(ordered);
    },
    /** Lasting affinities pay their per-turn upkeep; call before regenerate(). */
    chargeAffinityUpkeep(prices: Pick<ActorCastPrices, 'castManaBase'> | undefined): void {
      for (const actor of ordered) chargeActorAffinityUpkeep(actor, prices);
    },
    /**
     * #408: each living leader pays `upkeep` mana for each living minion whose bond holds, in
     * id order; one it cannot pay lapses that bond (`bondLapsed`). Call after chargeAffinityUpkeep.
     */
    chargeMinionUpkeep(upkeep: number): void {
      chargeMinionUpkeep(ordered, id => actors.get(id), upkeep);
    },
    /**
     * Raised barriers (#413) pay `upkeep` mana a turn from what they were invested with;
     * one that cannot pay erodes `erosion` durability instead, until it is gone.
     */
    erodeRaisedBarriers(upkeep: number, erosion: number): void {
      for (const actor of ordered) {
        if (actor.lifecycle !== 'alive' || actor.raisedBy === undefined) continue;
        const mana = actor.vitals.mana;
        if (mana && mana.current >= upkeep) changeActorVital(actor, 'mana', -upkeep);
        else changeActorVital(actor, actor.defeatVital, -erosion);
        exposeDefeatHoldings(actor);
      }
    },
    /**
     * Raise one barrier actor at an empty, open cell (#413); false when the cell is a wall,
     * out of bounds or holds a living actor. Ids are `barrier:x:y`, suffixed when reused.
     */
    raiseBarrierAt(point: ActorPosition, record: Omit<ActorRecord, 'id' | 'position'>): string | null {
      if (terrainBlocks(point) || (occupancy.get(index(point)) ?? []).some(actor => actor.lifecycle === 'alive')) return null;
      let id = `barrier:${point.x}:${point.y}`;
      for (let n = 1; actors.has(id); n += 1) id = `barrier:${point.x}:${point.y}:${n}`;
      const actor = copyJsonState({ ...record, id, position: { x: point.x, y: point.y } }) as ActorRecord;
      validateActorRecordVitals(actor);
      validateActorInventory(actor);
      validateActorHoldings(actor);
      actors.set(id, actor);
      const occupants = occupancy.get(index(point)) ?? [];
      occupants.push(actor);
      occupancy.set(index(point), occupants);
      refreshOrder();
      return id;
    },
    /**
     * #933: one actor arriving at a tick boundary (an element a harness injected), admitted as the
     * loader admits an actor. False, changing nothing, when the loader would refuse the record, it
     * is not alive, it serves or was raised by someone (an arrival is its own), or its cell is a
     * wall, off the map or holds a living actor.
     */
    addActor(record: ActorRecord): boolean {
      if (!record || typeof record !== 'object' || record.lifecycle !== 'alive'
        || record.minionOf !== undefined || record.escortOf !== undefined || record.raisedBy !== undefined) return false;
      let actor: ActorRecord;
      try {
        actor = admitted(record);
      } catch {
        return false;
      }
      if (actor.lifecycle !== 'alive') return false;
      const cell = index(actor.position);
      const occupants = occupancy.get(cell) ?? [];
      if (occupants.some(other => other.lifecycle === 'alive')) return false;
      actors.set(actor.id, actor);
      occupants.push(actor);
      occupancy.set(cell, occupants);
      refreshOrder();
      return true;
    },
    /**
     * #933: take a living actor off the level at a tick boundary. It leaves as an actor that
     * exits does: kept, `exited`, off its cell. False for an actor that is not alive.
     */
    withdrawActor(id: string): boolean {
      const actor = actors.get(id);
      if (!actor || actor.lifecycle !== 'alive') return false;
      actor.lifecycle = 'exited';
      delete actor.exitDwell;
      const cell = index(actor.position);
      occupancy.set(cell, (occupancy.get(cell) ?? []).filter(other => other.id !== id));
      return true;
    },
    /** #420: soak a living actor for `turns` turns; a longer soak already running is kept. */
    soakActor(id: string, turns: number): boolean {
      const actor = actors.get(id);
      if (!actor || actor.lifecycle !== 'alive' || !Number.isSafeInteger(turns) || turns < 1) return false;
      actor.soaked = Math.max(actor.soaked ?? 0, turns);
      return true;
    },
    /**
     * #478: `vitals` of a living actor regenerate nothing for the next `phases` regen phases; a
     * longer pause already running on a vital is kept. Vitals the actor lacks are skipped.
     */
    pauseRegen(id: string, vitals: readonly ActorVitalKind[], phases: number): boolean {
      const actor = actors.get(id);
      if (!actor || actor.lifecycle !== 'alive' || !Number.isSafeInteger(phases) || phases < 1) return false;
      const paused = { ...(actor.regenPaused ?? {}) };
      for (const vital of vitals) if (actor.vitals[vital]) paused[vital] = Math.max(paused[vital] ?? 0, phases);
      if (Object.keys(paused).length > 0) actor.regenPaused = paused;
      return true;
    },
    /**
     * #519: begin watching `targetId`, or stop if already watching it. False when either is not
     * alive or they are the same actor; ending a watch never needs mana.
     */
    toggleWatch(id: string, targetId: string): boolean {
      const actor = actors.get(id);
      const target = actors.get(targetId);
      if (!actor || actor.lifecycle !== 'alive' || !target || id === targetId) return false;
      const watching = actor.watching ?? [];
      if (watching.includes(targetId)) {
        const rest = watching.filter(entry => entry !== targetId);
        if (rest.length > 0) actor.watching = rest; else delete actor.watching;
        return true;
      }
      if (target.lifecycle !== 'alive') return false;
      actor.watching = [...watching, targetId];
      return true;
    },
    /**
     * #519: every watch pays `upkeep` mana a turn, in the order begun. A watch whose target is
     * gone ends, and so do the ones mana cannot pay; call before regenerate().
     */
    chargeWatchUpkeep(upkeep: number): void {
      for (const actor of ordered) {
        if (actor.lifecycle !== 'alive' || !actor.watching) continue;
        const kept: string[] = [];
        for (const targetId of actor.watching) {
          if (actors.get(targetId)?.lifecycle !== 'alive') continue;
          if ((actor.vitals.mana?.current ?? 0) < upkeep) continue;
          changeActorVital(actor, 'mana', -upkeep);
          kept.push(targetId);
        }
        if (kept.length > 0) actor.watching = kept; else delete actor.watching;
      }
    },
    /** #420: one turn of drying for every soaked actor not soaked again this turn. */
    drySoaked(soakedThisTurn: readonly string[] = []): void {
      for (const actor of ordered) {
        if (actor.soaked === undefined || soakedThisTurn.includes(actor.id)) continue;
        if (actor.soaked > 1) actor.soaked -= 1;
        else delete actor.soaked;
      }
    },
    /**
     * `scaleByActor` multiplies regen per actor and vital this turn (overwhelm, #289);
     * `prices` is the list chargeAffinityUpkeep read, so recovery knows what full mana pays (#441).
     * A paused vital (#478) regenerates nothing, and each pause counts down one phase.
     */
    regenerate(scaleByActor: Readonly<Record<string, Partial<Record<ActorVitalKind, number>>>> = {},
      prices: Pick<ActorCastPrices, 'castManaBase'> | undefined = undefined): void {
      for (const actor of ordered) {
        const paused = actor.regenPaused ?? {};
        const scale = { ...(scaleByActor[actor.id] ?? {}) };
        for (const vital of Object.keys(paused) as ActorVitalKind[]) scale[vital] = 0;
        regenerateActor(actor, scale);
        regenerateAffinityCharges(actor);
        recoverActorAffinity(actor, prices);
        if (!actor.regenPaused) continue;
        const left = Object.fromEntries(Object.entries(paused).filter(([, turns]) => turns! > 1)
          .map(([vital, turns]) => [vital, turns! - 1]));
        if (Object.keys(left).length > 0) actor.regenPaused = left; else delete actor.regenPaused;
      }
      // After every actor regenerates, so a leader later in id order counts with its new mana.
      restoreMinionBonds(ordered, id => actors.get(id));
    },
    advanceExitDwell(): string[] {
      const exited: string[] = [];
      const lifecycleOf = (id: string) => actors.get(id)?.lifecycle;
      for (const actor of ordered) {
        const cell = index(actor.position);
        if (!advanceActorExit(actor, terrain[cell] === 'exit', lifecycleOf)) continue;
        occupancy.set(cell, (occupancy.get(cell) ?? []).filter(other => other.id !== actor.id));
        exited.push(actor.id);
      }
      return exited;
    },
    getActor(id: string): ActorRecord | null { return copyJsonState(actors.get(id) ?? null); },
    getActorsAt(point: ActorPosition): ActorRecord[] {
      return copyJsonState(withinBounds(point) ? occupancy.get(index(point)) ?? [] : []);
    },
    isMovementBlocked(point: ActorPosition): boolean { return blocks(point, 'blocksMovement'); },
    /** A wall or off the map: terrain alone, whoever stands there. */
    isWall(point: ActorPosition): boolean { return terrainBlocks(point); },
    isSightBlocked(point: ActorPosition): boolean { return blocks(point, 'blocksSight'); },
    persistOrSpawnHazardAt(point: ActorPosition, spec: {
      kind: AffinityKind; expression: AffinityExpression; stacks: number; manaReserve: number;
      durability?: ActorVitalRecord;
    }): boolean {
      if (!withinBounds(point) || terrain[index(point)] === 'wall') return false;
      if (!Number.isSafeInteger(spec.stacks) || spec.stacks <= 0
        || !Number.isSafeInteger(spec.manaReserve) || spec.manaReserve < 0) return false;
      const pair = { kind: spec.kind, expression: spec.expression, stacks: spec.stacks };
      const mana = { current: spec.manaReserve, max: spec.manaReserve, regen: 0 };
      const occupants = occupancy.get(index(point)) ?? [];
      const existing = occupants.find(actor => actor.lifecycle === 'alive'
        && !actor.capabilities.canMove && actor.capabilities.canCast);
      if (existing) {
        existing.affinities = [pair];
        existing.activeAffinityKey = `${pair.kind}:${pair.expression}`;
        delete existing.equippedAffinityKeys; delete existing.exhaustedAffinityKeys;
        delete existing.equippedAffinityStacks; delete existing.equippedAffinityIntensity;
        existing.vitals.mana = { ...mana };
        validateActorRecordVitals(existing);
        validateActorInventory(existing);
        return true;
      }
      const durability = spec.durability;
      if (!durability || durability.current <= 0 || terrain[index(point)] !== 'floor') return false;
      const id = `hazard:${point.x}:${point.y}`;
      if (actors.has(id)) return false;
      const actor: ActorRecord = {
        id, alignment: 'dungeon', position: { x: point.x, y: point.y }, lifecycle: 'alive',
        defeatVital: 'durability',
        vitals: { durability: { ...durability }, mana: { ...mana } },
        capabilities: { canMove: false, canCast: true, canEquip: false, canTake: false,
          canExit: false, blocksMovement: false, blocksSight: false },
        motivations: [], affinities: [pair], activeAffinityKey: `${pair.kind}:${pair.expression}`,
        holdings: [],
      };
      validateActorRecordVitals(actor);
      validateActorInventory(actor);
      validateActorHoldings(actor);
      actors.set(id, actor);
      occupants.push(actor);
      occupancy.set(index(point), occupants);
      refreshOrder();
      return true;
    },
    /** A push that hit no actor leaves its one-turn field (#461); the next tick's turn clears it. */
    leaveCastTrail(trail: ActorCastTrail): void {
      if (trail.cells.length > 0) castTrails.push(copyJsonState(trail));
    },
    clearCastTrails(): void { castTrails = []; },
    /** A `spread`-trait push leaves a creeping field where it lands (#421); `creepSpreadEmbers` moves it on. */
    leaveSpreadEmber(ember: ActorSpreadEmber): void {
      if (ember.intensity > 0 && withinBounds(ember.position)) spreadEmbers.push(copyJsonState(ember));
    },
    spreadEmbers(): ActorSpreadEmber[] { return copyJsonState(spreadEmbers); },
    replaceSpreadEmbers(next: ActorSpreadEmber[]): void { spreadEmbers = copyJsonState(next); },
    /**
     * Detached view of registry state. Terrain is a shallow copy of the tile array
     * (entries are immutable strings); actors/trails/embers are deep-copied so callers
     * cannot mutate owned records. Avoids JSON-round-tripping the whole board on every
     * read — a hot path on vast levels (playtest full-budget-vast).
     */
    snapshot(): ActorRegistrySnapshot {
      return {
        dimensions: { width, height },
        terrain: terrain.slice(),
        actors: ordered.map((actor) => copyJsonState(actor)),
        ...(castTrails.length ? { castTrails: copyJsonState(castTrails) } : {}),
        ...(spreadEmbers.length ? { spreadEmbers: copyJsonState(spreadEmbers) } : {}),
      };
    },
  };
}
