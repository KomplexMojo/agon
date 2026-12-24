import { readActorFieldSoaks, readActorOverwhelms, resolveActorFields, type ActorOverwhelm } from './actor-fields.ts';
import type { createActorRegistry } from '../state/actor-registry.ts';
import type { ActorAction, ActorAffinityKey, ActorPosition, ActorVitalKind, AffinityExpression, AffinityKind } from '../state/actor-types.ts';
import type { ActorVitalChange } from './actor-affinity.ts';
import type { ActorExposureContact } from './actor-exposure.ts';
import { affinitySpreads, creepSpreadEmbers } from './actor-spread.ts';
import { affinityIntensity, affinityKey, explainEquipActorAffinity, explainUnequipActorAffinity } from '../state/actor-inventory.ts';
import { explainTakeActorHolding } from '../state/actor-holdings.ts';
import { assertActorCastPrices, castActorAffinityAtTile, castFocusedActorAffinity, castOrigin, raiseActorBarriersAt, selectActorCastAffinity,
  RAISED_BARRIER_EROSION, RAISED_BARRIER_UPKEEP, type ActorCastManaBases } from './actor-cast.ts';
import { computeActorMoveStaminaCost } from './move.ts';

export interface ActorTurnSnapshot {
  tick: number;
  acceptedActorIds: string[];
  /** Actors whose move was accepted this turn; the rest rested, doubling stamina regen (#407). Absent in older snapshots. */
  movedActorIds?: string[];
  /** #420: actors soaked this turn, by a cast or a field; they do not dry this turn. Absent in older snapshots. */
  soakedActorIds?: string[];
  /** #463: the casts accepted this turn, in order, for a surface to show. Absent when none. */
  casts?: ActorTurnCast[];
  /** #1164: where each actor that a cast moved this turn stood before the first one did. Absent when none. */
  shovedFrom?: Record<string, ActorPosition>;
  /** #410: per actor and vital, what hit it this turn (fields and others' casts) and what it regenerated. Absent when none. */
  vitalChanges?: ActorTurnVitalChange[];
  /**
   * AK-12: lasting-field contacts that actually took a vital this turn (source, target, kind,
   * expression). Idle restoring draws (#537) are absent. Used by the battle log so a co-located
   * emit cannot make an idle draw look like it hurt.
   */
  fieldContacts?: ActorExposureContact[];
  closed: boolean;
  fieldsResolved: boolean;
  regenerated: boolean;
  exitsResolved: boolean;
}
/**
 * One accepted cast (#463): who cast what, the cells it crossed (the struck actor's cell
 * included), whom it struck, and what changed on whom (the caster's price included).
 */
export interface ActorTurnCast {
  sourceId: string;
  kind: AffinityKind;
  expression: AffinityExpression;
  path: ActorPosition[];
  /** #1164: where it left from, when its caster had been shoved off that cell. */
  from?: ActorPosition;
  targetId?: string;
  changes: ActorVitalChange[];
  /** #692: how the struck actor's slots took it; absent when they changed nothing. */
  reception?: 'amplified' | 'resisted';
}
/**
 * #410: one actor's vital this turn: `hit` is the net of the fields on it and the casts others
 * landed on it, `regen` what regeneration then restored. A hit that regen cancels still shows.
 */
export interface ActorTurnVitalChange {
  actorId: string;
  vital: ActorVitalKind;
  hit: number;
  regen: number;
}
type VitalReading = Record<string, Partial<Record<ActorVitalKind, number>>>;
function readVitals(registry: ReturnType<typeof createActorRegistry>): VitalReading {
  const reading: VitalReading = {};
  for (const actor of registry.snapshot().actors) {
    const byVital: Partial<Record<ActorVitalKind, number>> = reading[actor.id] = {};
    for (const [vital, pool] of Object.entries(actor.vitals)) if (pool) byVital[vital as ActorVitalKind] = pool.current;
  }
  return reading;
}
function addVitalChanges(state: { vitalChanges?: ActorTurnVitalChange[] }, before: VitalReading, after: VitalReading,
  field: 'hit' | 'regen') {
  for (const [actorId, byVital] of Object.entries(after)) {
    for (const [vital, current] of Object.entries(byVital)) {
      const delta = (current ?? 0) - (before[actorId]?.[vital as ActorVitalKind] ?? current ?? 0);
      if (delta !== 0) addVitalChange(state, actorId, vital as ActorVitalKind, field, delta);
    }
  }
}
function addVitalChange(state: { vitalChanges?: ActorTurnVitalChange[] }, actorId: string, vital: ActorVitalKind,
  field: 'hit' | 'regen', delta: number) {
  const list = state.vitalChanges ??= [];
  let entry = list.find(change => change.actorId === actorId && change.vital === vital);
  if (!entry) list.push(entry = { actorId, vital, hit: 0, regen: 0 });
  entry[field] += delta;
}
function vitalChangesOf(state: { vitalChanges?: ActorTurnVitalChange[] }): { vitalChanges?: ActorTurnVitalChange[] } {
  const changes = (state.vitalChanges ?? []).filter(change => change.hit !== 0 || change.regen !== 0);
  return changes.length > 0 ? { vitalChanges: changes } : {};
}
export interface ActorTurnCosts {
  /** Per-key base of the escalating cast curve, base × s(s+1)/2 (#232). */
  castManaBase: ActorCastManaBases;
  movementStamina: Record<string, number>;
  /** #408: mana a leader pays per living minion per turn, priced by the Allocator; absent means none. */
  minionUpkeep?: number;
}
function copy<T>(value: T): T { return JSON.parse(JSON.stringify(value)) as T; }
function castPrices(costs: ActorTurnCosts) {
  return { castManaBase: costs.castManaBase };
}
function hasParams(action: ActorAction, keys: string[], optional: string[] = []): boolean {
  if (!action.params || typeof action.params !== 'object' || Array.isArray(action.params)) return false;
  const present = Object.keys(action.params);
  return keys.every(key => Object.hasOwn(action.params!, key))
    && present.every(key => keys.includes(key) || optional.includes(key));
}
const isKey = (value: unknown): value is ActorAffinityKey => typeof value === 'string';

/** Core action legality/exclusivity; Moderator supplies the ordered actions and tick. */
export function createActorTurn(
  registry: ReturnType<typeof createActorRegistry>, tick: number, costs: ActorTurnCosts,
  saved?: ActorTurnSnapshot, options: { seed?: number } = {},
) {
  if (!Number.isSafeInteger(tick) || tick < 0) throw new Error('invalid turn tick');
  if (Object.values(costs.movementStamina).some(cost => !Number.isSafeInteger(cost) || cost < 0)
    || Object.hasOwn(costs, 'castMana')
    || Object.hasOwn(costs, 'persistentUpkeep')
    || costs.minionUpkeep !== undefined && (!Number.isSafeInteger(costs.minionUpkeep) || costs.minionUpkeep < 0)) {
    throw new Error('invalid action costs');
  }
  assertActorCastPrices(castPrices(costs));
  const prices = copy(costs);
  // A new tick ends the last one's one-turn cast fields (#461).
  // Creeping fields (#421) move on, by the run's seed.
  if (!saved) {
    registry.clearCastTrails();
    creepSpreadEmbers(registry, tick, Number.isSafeInteger(options.seed) ? options.seed! : 0);
  }
  const state = saved ? copy(saved) : { tick, acceptedActorIds: [], movedActorIds: [], closed: false, fieldsResolved: false, regenerated: false, exitsResolved: false };
  if (state.tick !== tick || typeof state.closed !== 'boolean'
    || typeof state.fieldsResolved !== 'boolean' || typeof state.regenerated !== 'boolean'
    || typeof state.exitsResolved !== 'boolean' || state.exitsResolved && !state.regenerated
    || state.fieldsResolved && !state.closed || state.regenerated && !state.fieldsResolved || !Array.isArray(state.acceptedActorIds)
    || new Set(state.acceptedActorIds).size !== state.acceptedActorIds.length
    || state.acceptedActorIds.some(id => typeof id !== 'string' || !registry.getActor(id))
    || state.movedActorIds !== undefined && (!Array.isArray(state.movedActorIds)
      || state.movedActorIds.some(id => !state.acceptedActorIds.includes(id)))
    || state.soakedActorIds !== undefined && (!Array.isArray(state.soakedActorIds)
      || state.soakedActorIds.some(id => typeof id !== 'string'))
    || state.casts !== undefined && !Array.isArray(state.casts)
    || state.shovedFrom !== undefined && (!state.shovedFrom || typeof state.shovedFrom !== 'object' || Array.isArray(state.shovedFrom)
      || Object.values(state.shovedFrom).some(cell =>
      !Number.isSafeInteger(cell?.x) || !Number.isSafeInteger(cell?.y)))
    || state.vitalChanges !== undefined && !Array.isArray(state.vitalChanges)
    || state.fieldContacts !== undefined && !Array.isArray(state.fieldContacts)) {
    throw new Error('invalid turn snapshot');
  }
  // #354 retired suppression: a snapshot saved before then may still carry the field.
  delete (state as { suppressions?: unknown }).suppressions;
  // Why the last apply() was refused, as a ValidationError name, when core can say.
  let lastRejection: string | null = null;
  return {
    apply(action: ActorAction): boolean {
      lastRejection = null;
      if (!action || action.tick !== tick) { lastRejection = 'TickMismatch'; return false; }
      if (state.closed || state.acceptedActorIds.includes(action.actorId)) return false;
      const actor = registry.getActor(action.actorId);
      if (actor?.lifecycle !== 'alive') { lastRejection = 'WrongActor'; return false; }
      let accepted = false;
      switch (action.kind) {
        case 'wait': accepted = action.params === undefined; break;
        case 'equip_affinity': {
          if (!hasParams(action, ['affinityKey'], ['replaceKey', 'stacks', 'intensity']) || !isKey(action.params.affinityKey)) break;
          const { affinityKey: key, replaceKey, stacks, intensity } = action.params;
          if (replaceKey !== undefined && !isKey(replaceKey)) break;
          if (stacks !== undefined && typeof stacks !== 'number') break;
          if (intensity !== undefined && typeof intensity !== 'number') break;
          accepted = registry.equipAffinity(actor.id, key, replaceKey, stacks, intensity);
          if (!accepted) lastRejection = explainEquipActorAffinity(actor, key, replaceKey, stacks, intensity);
          break;
        }
        case 'unequip_affinity':
          if (hasParams(action, ['affinityKey']) && isKey(action.params.affinityKey)) {
            accepted = registry.unequipAffinity(actor.id, action.params.affinityKey);
            if (!accepted) lastRejection = explainUnequipActorAffinity(actor, action.params.affinityKey);
          }
          break;
        case 'take':
          if (hasParams(action, ['targetId', 'holdingId']) && typeof action.params.targetId === 'string'
            && typeof action.params.holdingId === 'string') {
            accepted = registry.takeHolding(actor.id, action.params.targetId, action.params.holdingId);
            if (!accepted) {
              lastRejection = explainTakeActorHolding(actor, registry.getActor(action.params.targetId) ?? undefined, action.params.holdingId)
                ?? 'InvalidActionValue';
            }
          }
          break;
        case 'watch':
          if (hasParams(action, ['targetId']) && typeof action.params.targetId === 'string') {
            // Beginning a watch needs the first turn's upkeep; ending one is free.
            if (!actor.watching?.includes(action.params.targetId) && (actor.vitals.mana?.current ?? 0) < WATCH_MANA_UPKEEP) {
              lastRejection = 'InsufficientMana'; break;
            }
            accepted = registry.toggleWatch(actor.id, action.params.targetId);
            if (!accepted) lastRejection = 'InvalidTarget';
          }
          break;
        case 'move': {
          if (!hasParams(action, ['target'], ['via']) || !action.params.target) break;
          const { target, via } = action.params;
          if (!Number.isSafeInteger(target.x) || !Number.isSafeInteger(target.y)) break;
          if (via !== undefined && (!via || !Number.isSafeInteger(via.x) || !Number.isSafeInteger(via.y))) break;
          const cardinal = Object.hasOwn(prices.movementStamina, actor.id) ? prices.movementStamina[actor.id] : undefined;
          if (cardinal === undefined) break;
          const origin = { ...actor.position };
          // #437: a sprint (`via`) is two steps, both checked before either is taken.
          if (via && target.x === origin.x && target.y === origin.y) { lastRejection = 'NotAdjacent'; break; }
          lastRejection = via ? registry.explainMove(actor.id, via) ?? registry.explainMove(actor.id, target, via)
            : registry.explainMove(actor.id, target);
          if (lastRejection) break;
          // #420: a soaked actor pays more for every step.
          const cost = computeActorMoveStaminaCost(origin, target, via, cardinal, Boolean(actor.soaked));
          if ((actor.vitals.stamina?.current ?? 0) < cost) { lastRejection = 'InsufficientStamina'; break; }
          accepted = via ? registry.moveActor(actor.id, via) && registry.moveActor(actor.id, target)
            : registry.moveActor(actor.id, target);
          if (accepted && cost > 0) registry.changeVital(actor.id, 'stamina', -cost);
          if (accepted) (state.movedActorIds ??= []).push(actor.id);
          break;
        }
        case 'cast_affinity': {
          // A cast names an actor (`targetId`) or a tile (`target`, #413), never both.
          const atTile = hasParams(action, ['target'], ['affinityKey']);
          if (!atTile && (!hasParams(action, ['targetId'], ['affinityKey']) || typeof action.params.targetId !== 'string')) break;
          const tile = atTile ? action.params.target : undefined;
          if (atTile && (!tile || typeof tile !== 'object' || !Number.isSafeInteger(tile.x) || !Number.isSafeInteger(tile.y))) break;
          const named = action.params.affinityKey;
          if (named !== undefined && !isKey(named)) break;
          const pair = selectActorCastAffinity(actor, named);
          if (typeof pair === 'string') { lastRejection = pair; break; }
          const key = affinityKey(pair);
          // #538: a cast at another living actor is one cast, one rule: it travels the line to that
          // actor's tile, as a tile cast does, and hits the first wall or living actor it meets.
          // Only a cast at oneself (or at no living actor, refused) stays focused.
          const aimed = tile ? null : registry.getActor(action.params.targetId!);
          const along = aimed && aimed.id !== actor.id && aimed.lifecycle === 'alive' ? aimed.position : tile;
          const from = along ? castOrigin(registry, actor, along, pair, { stoodAt: state.shovedFrom?.[actor.id], aimedId: aimed?.id })
            : actor.position;
          const result = along
            ? castActorAffinityAtTile(registry, actor.id, { x: along.x, y: along.y }, castPrices(prices), key, aimed?.id, from)
            : castFocusedActorAffinity(registry, actor.id, action.params.targetId!, castPrices(prices), key);
          accepted = result.accepted;
          if (!accepted) lastRejection = result.rejection ?? null;
          if (accepted) {
            const struck = along ? (result as { struckId?: string }).struckId : aimed?.id;
            const path = along ? (result as { path?: ActorPosition[] }).path ?? [] : [];
            (state.casts ??= []).push({ sourceId: actor.id, kind: pair.kind, expression: pair.expression,
              path, ...(from === actor.position ? {} : { from: { ...from } }), ...(struck ? { targetId: struck } : {}), changes: result.changes,
              ...(result.reception ? { reception: result.reception } : {}) });
            // #410: what the cast did to others is their hit this turn; the caster's price is not.
            for (const change of result.changes) {
              if (change.actorId !== actor.id) addVitalChange(state, change.actorId, change.vital, 'hit', change.delta);
            }
            // #421: a spread-trait push creeps on from where it landed: the cell it struck, or its last.
            // One underfoot (#999) crossed nothing and landed on the tile the cast left from.
            const landing = path.at(-1) ?? (along && struck && struck !== actor.id ? from : undefined);
            if (pair.expression === 'push' && affinitySpreads(pair.kind) && landing) {
              registry.leaveSpreadEmber({ sourceId: actor.id, kind: pair.kind, stacks: pair.stacks,
                intensity: affinityIntensity(pair), position: { ...landing }, fresh: true });
            }
          }
          for (const { actorId, from } of result.displaced ?? []) (state.shovedFrom ??= {})[actorId] ??= from;
          for (const soak of result.soaked ?? []) (state.soakedActorIds ??= []).push(soak.actorId);
          break;
        }
        case 'raise_barrier': {
          // #460: raising barriers is its own action, at a tile with an equipped push.
          if (!hasParams(action, ['target'], ['affinityKey'])) break;
          const tile = action.params.target;
          if (!tile || typeof tile !== 'object' || !Number.isSafeInteger(tile.x) || !Number.isSafeInteger(tile.y)) break;
          const named = action.params.affinityKey;
          if (named !== undefined && !isKey(named)) break;
          const pair = selectActorCastAffinity(actor, named);
          if (typeof pair === 'string') { lastRejection = pair; break; }
          const result = raiseActorBarriersAt(registry, actor.id, { x: tile.x, y: tile.y }, castPrices(prices), affinityKey(pair));
          accepted = result.accepted;
          if (!accepted) lastRejection = result.rejection ?? null;
          break;
        }
      }
      if (accepted) state.acceptedActorIds.push(actor.id);
      return accepted;
    },
    /** The ValidationError name for the last refused apply(), or null when core gave none. */
    lastRejection(): string | null { return lastRejection; },
    closeActions(): boolean { if (state.closed) return false; state.closed = true; return true; },
    resolveFields() {
      if (!state.closed || state.fieldsResolved) return null;
      registry.wakeDormant();
      const before = readVitals(registry);
      const result = resolveActorFields(registry);
      addVitalChanges(state, before, readVitals(registry), 'hit');
      for (const { actorId, turns } of readActorFieldSoaks(registry, result.fields)) {
        if (registry.soakActor(actorId, turns)) (state.soakedActorIds ??= []).push(actorId);
      }
      if (result.contacts.length > 0) state.fieldContacts = result.contacts.map(contact => ({
        sourceId: contact.sourceId, targetId: contact.targetId, kind: contact.kind,
        expression: contact.expression, changes: contact.changes.map(change => ({ ...change })),
      }));
      state.fieldsResolved = true;
      return result;
    },
    regenerate(): boolean {
      if (!state.fieldsResolved || state.regenerated) return false;
      registry.chargeAffinityUpkeep(castPrices(prices));
      if (prices.minionUpkeep) registry.chargeMinionUpkeep(prices.minionUpkeep);
      registry.chargeWatchUpkeep(WATCH_MANA_UPKEEP);
      registry.erodeRaisedBarriers(RAISED_BARRIER_UPKEEP, RAISED_BARRIER_EROSION);
      registry.drySoaked(state.soakedActorIds ?? []);
      const restedActorIds = registry.snapshot().actors.map(actor => actor.id)
        .filter(actorId => !(state.movedActorIds ?? []).includes(actorId));
      // #478: a vital another actor's cast took this turn pauses its owner's harm vitals and itself.
      for (const cast of state.casts ?? []) for (const change of cast.changes) {
        if (change.actorId !== cast.sourceId && change.delta < 0) {
          registry.pauseRegen(change.actorId, [...HIT_REGEN_PAUSE_VITALS, change.vital], HIT_REGEN_PAUSE_TURNS + 1);
        }
      }
      const before = readVitals(registry);
      registry.regenerate(regenScales(readActorOverwhelms(registry), restedActorIds), castPrices(prices));
      addVitalChanges(state, before, readVitals(registry), 'regen');
      state.regenerated = true; return true;
    },
    resolveExits(): string[] | null {
      if (!state.regenerated || state.exitsResolved) return null;
      const exited = registry.advanceExitDwell();
      state.exitsResolved = true;
      return exited;
    },
    snapshot(): ActorTurnSnapshot { return copy({ ...state, acceptedActorIds: [...state.acceptedActorIds].sort(),
      ...vitalChangesOf(state),
      ...(state.movedActorIds ? { movedActorIds: [...state.movedActorIds].sort() } : {}) }); },
  };
}

/**
 * #478 (Darren chose proposal A, 2026-10-28): after another actor's push or pull takes a vital,
 * the target's health, durability and stamina, and the vital the cast took, regenerate nothing on
 * the turn it landed and the HIT_REGEN_PAUSE_TURNS turns after; a new hit restarts it. Mana
 * otherwise keeps regenerating, so casting goes on. Fields (emit, draw, embers) do not pause:
 * they have overwhelm for regen, and a field that paused stamina would pin anyone at 0 stamina.
 */
export const HIT_REGEN_PAUSE_TURNS = 3;
const HIT_REGEN_PAUSE_VITALS: readonly ActorVitalKind[] = Object.freeze(['health', 'durability', 'stamina']);

/** #519 (Darren, 2026-10-26): mana a turn for each actor a watcher keeps watching. */
export const WATCH_MANA_UPKEEP = 1;

/** Stamina regen on a turn without a move (#407): resting doubles it. */
export const STAMINA_REST_REGEN_SCALE = 2;

/**
 * Per actor and vital, the lowest regen scale this turn: a stop beats a doubling on the same vital.
 * Overwhelm (#289) scales any vital. Stamina regenerates every tick (#407, replacing #273's
 * rest-only rule); an actor that did not move rested and regenerates it twice over.
 */
function regenScales(overwhelms: readonly ActorOverwhelm[], restedActorIds: readonly string[]): Record<string, Record<string, number>> {
  const scales: Record<string, Record<string, number>> = {};
  const lower = (actorId: string, vital: string, scale: number) => {
    const byVital = scales[actorId] ??= {};
    byVital[vital] = Math.min(byVital[vital] ?? Infinity, scale);
  };
  for (const { actorId, vital, regenScale } of overwhelms) lower(actorId, vital, regenScale);
  for (const actorId of restedActorIds) lower(actorId, 'stamina', STAMINA_REST_REGEN_SCALE);
  return scales;
}
