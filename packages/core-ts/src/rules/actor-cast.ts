import type { createActorRegistry } from '../state/actor-registry.ts';
import type { ActorAffinityEntry, ActorAffinityKey, ActorPosition, ActorRecord } from '../state/actor-types.ts';
import { affinityIntensity, affinityKey, affinityPayableMana, equippedActorAffinities, isChargedAffinity } from '../state/actor-inventory.ts';
import { actorAffinityMagnitude, getActorAffinityEffect, resolveActorAffinity, type ActorVitalChange } from './actor-affinity.ts';
import { receiverAbsorbedAmount, receiverUnabsorbedAmount } from './actor-receiver.ts';
import { affinityTableRow } from '../state/affinity-table.ts';
import { lineOfSightSteps } from '../state/visibility.ts';

const chebyshev = (a: ActorPosition, b: ActorPosition) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));

/**
 * #971: pay one use of `pair`. A grant with its own charge pays from it (no vital changes); anything
 * else pays from the caster's mana, as before. Returns the caster mana delta (0 for a charge).
 */
type ChargeRegistry = { getActor(id: string): ActorRecord | null; changeVital(id: string, key: 'mana', delta: number): number;
  spendAffinityCharge?(id: string, key: ActorAffinityKey, cost: number): boolean };
function payUse(registry: ChargeRegistry, sourceId: string, pair: ActorAffinityEntry, cost: number): number {
  if (cost <= 0) return 0;
  const held = registry.getActor(sourceId)?.affinities.find(entry => affinityKey(entry) === affinityKey(pair));
  if (isChargedAffinity(held) && registry.spendAffinityCharge?.(sourceId, affinityKey(pair), cost)) return 0;
  return registry.changeVital(sourceId, 'mana', -cost);
}

/** Configurator-authored per-kind base prices for the escalating cast curve (#232). */
export type ActorCastManaBases = Partial<Record<ActorAffinityKey, number>>;
/** The cast prices a turn carries: the bases of the escalating curve, never a tier table. */
export type ActorCastPrices = { castManaBase: ActorCastManaBases };

/**
 * The mana a push or pull costs (maintainer, 2026-10-13, #232; #340; Darren, 2026-10-29):
 * the kind's base times its intensity squared times the triangular number r(r+1)/2 of its
 * range, with no cap, so every tile of reach costs more than the last and a harder hit
 * costs in step with what it does (the effect is base × intensity²). The curve is the
 * rule; the base is the Configurator's tuning.
 */
export function actorCastManaPrice(base: number, range: number, intensity = 1): number {
  // Mana follows the effect, base × intensity² (Darren, 2026-10-29), times the triangular range.
  return base * intensity * intensity * range * (range + 1) / 2;
}

const isPrice = (value: unknown): boolean => Number.isSafeInteger(value) && (value as number) >= 0;

/** Throws unless `prices` is a valid base map. */
export function assertActorCastPrices(prices: ActorCastPrices): void {
  if (!prices || typeof prices !== 'object' || !prices.castManaBase || typeof prices.castManaBase !== 'object'
    || Array.isArray(prices.castManaBase) || !Object.values(prices.castManaBase).every(isPrice)) {
    throw new Error('invalid authored cast prices');
  }
}

/** The authored price of one cast; undefined when the key has no price. */
function castManaCost(prices: ActorCastPrices, pair: ActorAffinityEntry): number | undefined {
  const base = prices.castManaBase[affinityKey(pair)];
  return base === undefined ? undefined : actorCastManaPrice(base, pair.stacks, affinityIntensity(pair));
}
export interface ActorDisplacement { actorId: string; from: ActorPosition; to: ActorPosition }
export interface ActorSoak { actorId: string; turns: number }
export interface ActorCastResult {
  accepted: boolean;
  changes: ActorVitalChange[];
  /** #420: whom a soaking cast soaked, and for how many turns. */
  soaked?: ActorSoak[];
  /** #419: where a displacing cast moved its target; empty when it moved nothing. */
  displaced?: ActorDisplacement[];
  /** Why the cast was refused, as a ValidationError name; absent when accepted. */
  rejection?: string;
  /** #692: the receiver amplified it (an opposite slot, a breach) or resisted it (immune, absorbed); absent when neither. */
  reception?: ActorCastReception;
}
export type ActorCastReception = 'amplified' | 'resisted';

/** Only push and pull are cast; emit and draw work on their own while equipped. */
export function isCastableExpression(expression: string): boolean {
  return expression === 'push' || expression === 'pull';
}

/** How far a cast reaches, in tiles (Chebyshev): one per stack of range it runs at (#231, #340). */
export function actorCastRange(pair: ActorAffinityEntry): number {
  return pair.stacks;
}

/**
 * The actor's equipped push and pull slots, keyed, with how far each reaches and, given the
 * authored prices, the mana one cast costs at the range and intensity it runs at now.
 */
export function actorCastableAffinities(actor: ActorRecord, prices?: ActorCastPrices): Partial<Record<ActorAffinityKey, { range: number; mana?: number }>> {
  return Object.fromEntries(equippedActorAffinities(actor)
    .filter(pair => isCastableExpression(pair.expression))
    .map(pair => {
      const mana = prices ? castManaCost(prices, pair) : undefined;
      return [affinityKey(pair), mana === undefined ? { range: actorCastRange(pair) } : { range: actorCastRange(pair), mana }];
    }));
}

/**
 * The equipped slot a cast uses: the one it names, else the first equipped push
 * or pull. A ValidationError name when there is none to use.
 */
export function selectActorCastAffinity(actor: ActorRecord, key?: ActorAffinityKey): ActorAffinityEntry | string {
  const equipped = equippedActorAffinities(actor);
  if (key !== undefined) {
    const named = equipped.find(pair => affinityKey(pair) === key);
    if (!named) return 'AffinityNotEquipped';
    return isCastableExpression(named.expression) ? named : 'AffinityNotCastable';
  }
  if (!equipped.length) return 'NoActiveAffinity';
  return equipped.find(pair => isCastableExpression(pair.expression)) ?? 'AffinityNotCastable';
}

/**
 * Focused effect primitive. Every cast is a direct effect (#354): a pull steals like any
 * other inward use; nothing is suppressed or carried to a later action.
 */
/** #420: extra stamina each move costs while soaked. */
export const SOAK_MOVE_STAMINA = 1;

/** #420: the `soak` trait soaks what it lands on for its intensity in turns. */
export function soakTurns(pair: Pick<ActorAffinityEntry, 'kind'> & Partial<ActorAffinityEntry>, intensity: number): number {
  return affinityTableRow(pair.kind)?.trait === 'soak' && intensity > 0 ? intensity : 0;
}

type DisplaceRegistry = Pick<ReturnType<typeof createActorRegistry>, 'getActor' | 'explainMove' | 'moveActor' | 'getActorsAt'>;
type SoakRegistry = Pick<ReturnType<typeof createActorRegistry>, 'soakActor'>;

/**
 * #419, #482 (Darren, 2026-10-26): every kind's landed push moves the target away from the
 * caster and every pull toward it, one cell a step (king moves, along the sign of each axis),
 * as many steps as the cast's intensity times its kind's `displaceSteps` (#536: wind 2, the
 * rest 1). A step goes only into a free cell: a wall, the board's
 * edge, any living actor (the caster included) or a target that cannot move stops it there,
 * with no extra harm. Costs the target no stamina. A push never carries its target beyond the
 * cast's own range (Darren, 2026-10-30), so the same push can hit it again from there. `source` is
 * where the cast left from (`castOrigin`); a pull stops short of that cell though its caster was shoved off it.
 */
function displaceTarget(registry: DisplaceRegistry, source: ActorPosition, targetId: string,
  pair: ActorAffinityEntry): ActorDisplacement[] {
  const from = registry.getActor(targetId)?.position;
  if (!from) return [];
  const away = pair.expression === 'push' ? 1 : -1;
  const step = { x: Math.sign(from.x - source.x) * away, y: Math.sign(from.y - source.y) * away };
  if (step.x === 0 && step.y === 0) return [];
  let at = from;
  const steps = Math.max(1, affinityIntensity(pair)) * (affinityTableRow(pair.kind)?.displaceSteps ?? 1);
  const reach = actorCastRange(pair);
  for (let moved = 0; moved < steps; moved += 1) {
    const next = { x: at.x + step.x, y: at.y + step.y };
    if (chebyshev(next, source) > reach || chebyshev(next, source) === 0) break;
    if (registry.explainMove(targetId, next) !== null
      || registry.getActorsAt(next).some(other => other.lifecycle === 'alive')) break;
    registry.moveActor(targetId, next);
    at = next;
  }
  return at === from ? [] : [{ actorId: targetId, from: { ...from }, to: { ...at } }];
}

export function castFocusedActorAffinity(
  registry: Pick<ReturnType<typeof createActorRegistry>, 'getActor' | 'changeVital'> & Partial<Pick<ReturnType<typeof createActorRegistry>, 'spendAffinityCharge'>> & Partial<DisplaceRegistry> & Partial<SoakRegistry>,
  sourceId: string, targetId: string, manaCosts: ActorCastPrices, castKey?: ActorAffinityKey, castFrom?: ActorPosition,
): ActorCastResult {
  assertActorCastPrices(manaCosts);
  const reject = (rejection: string): ActorCastResult => ({ accepted: false, changes: [], rejection });
  const source = registry.getActor(sourceId); const target = registry.getActor(targetId);
  if (source?.lifecycle !== 'alive') return reject('WrongActor');
  if (!source.capabilities.canCast) return reject('InvalidCapability');
  const pair = selectActorCastAffinity(source, castKey);
  if (typeof pair === 'string') return reject(pair);
  if (target?.lifecycle !== 'alive') return reject('InvalidTarget');
  const from = castFrom ?? source.position;
  if (chebyshev(from, target.position) > actorCastRange(pair)) return reject('TargetOutOfRange');
  const effect = getActorAffinityEffect(pair.kind, pair.expression);
  if (effect.operation === 'drain' && sourceId === targetId) return reject('InvalidTarget');
  const cost = castManaCost(manaCosts, pair);
  if (cost === undefined) return reject('InvalidActionValue');
  if (affinityPayableMana(source, affinityKey(pair)) < cost) return reject('InsufficientMana');
  const changes: ActorVitalChange[] = [];
  const pay = () => { const delta = payUse(registry, sourceId, pair, cost); if (delta !== 0) changes.push({ actorId: sourceId, vital: 'mana', delta }); };
  // #413: a pull on a barrier, of any kind, takes it down.
  if (pair.expression === 'pull' && sourceId !== targetId && isBarrierActor(target)) {
    pay();
    const down = registry.changeVital(targetId, target.defeatVital, -target.vitals[target.defeatVital]!.current);
    return { accepted: true, changes: down !== 0 ? [...changes, { actorId: targetId, vital: target.defeatVital, delta: down }] : changes };
  }
  const amount = actorAffinityMagnitude(pair.expression, affinityIntensity(pair));
  // The receiver rules fields apply (#348): a same-kind draw absorbs into mana, a same-kind
  // slot resists by its own size (#831), an opposite slot doubles harm.
  // A cast at oneself meets none of them, as a field never exposes its own source.
  // #900: a lit draw takes up to its own magnitude into mana; the rest meets the other slots.
  const absorbed = sourceId !== targetId ? receiverAbsorbedAmount(target, pair, amount) : 0;
  if (absorbed > 0 && absorbed >= amount) {
    pay();
    const mana = registry.changeVital(targetId, 'mana', absorbed);
    return { accepted: true, changes: mana !== 0 ? [...changes, { actorId: targetId, vital: 'mana', delta: mana }] : changes,
      reception: 'resisted' as const };
  }
  const received = sourceId === targetId ? amount : receiverUnabsorbedAmount(target, pair, amount - absorbed);
  // #692: how the receiver took it, in words a surface may show the attacker (no amounts).
  const reception: ActorCastReception | undefined = sourceId === targetId || received + absorbed === amount ? undefined : received + absorbed > amount ? 'amplified' : 'resisted';
  // #369: every use costs mana. The price is taken after the effect, so mana the cast brings
  // back to the caster (a mana steal, a mana restore on itself) cannot refund it.
  const effects = resolveActorAffinity(registry, sourceId, targetId, pair.kind, pair.expression, received).changes;
  if (absorbed > 0) {
    const mana = registry.changeVital(targetId, 'mana', absorbed);
    if (mana !== 0) effects.push({ actorId: targetId, vital: 'mana', delta: mana });
  }
  const paid = payUse(registry, sourceId, pair, cost);
  // #419: a hit that lands (not a self-cast, not one the receiver takes nothing from) displaces.
  const lands = sourceId !== targetId && received > 0;
  // #420: a landed soak-trait push soaks its target (before any displacement, on the actor hit).
  const turns = lands && pair.expression === 'push' ? soakTurns(pair, affinityIntensity(pair)) : 0;
  const soaked = turns > 0 && registry.soakActor?.(targetId, turns) ? [{ actorId: targetId, turns }] : [];
  const displaced = lands && registry.moveActor
    ? displaceTarget(registry as DisplaceRegistry, from, targetId, pair) : [];
  return { accepted: true, changes: [...changes, ...effects,
    ...(paid !== 0 ? [{ actorId: sourceId, vital: 'mana' as const, delta: paid }] : [])], displaced, soaked,
    ...(reception ? { reception } : {}) };
}

/** A barrier: it stands in the way and never moves (the `barrier` preset, authored or raised). */
export function isBarrierActor(actor: Pick<ActorRecord, 'capabilities'>): boolean {
  return actor.capabilities.blocksMovement && !actor.capabilities.canMove;
}

/**
 * A raised barrier's numbers (#413, Darren 2026-10-18): it is invested with 10 × intensity²
 * mana and has 10 × intensity² durability. It pays `RAISED_BARRIER_UPKEEP` mana a turn; once
 * the investment is spent it erodes `RAISED_BARRIER_EROSION` durability a turn until gone.
 */
export const RAISED_BARRIER_INVESTMENT_PER_INTENSITY_SQUARED = 10;
export const RAISED_BARRIER_UPKEEP = 1;
export const RAISED_BARRIER_EROSION = 1;
/**
 * The movement-kind a raised barrier's cell carries in an observation: it blocks now and
 * erodes in time, so an Actor may route through it when there is no other way (#413).
 */
export const RAISED_BARRIER_TILE_KIND = 2;

/** #534: `raiseScale` is the raising kind's table column (2 for earth, 1 for the rest). */
export function raisedBarrierStats(intensity: number, raiseScale = 1): { mana: number; durability: number } {
  const amount = RAISED_BARRIER_INVESTMENT_PER_INTENSITY_SQUARED * intensity * intensity * raiseScale;
  return { mana: amount, durability: amount };
}

/** #566 (Darren, 2026-10-30): a raise is 1 barrier at 1 stack and 2 wider per extra stack. */
export function raisedBarrierWidth(stacks: number): number {
  return 1 + 2 * (Math.max(1, stacks) - 1);
}

/**
 * The cells a raise covers (#413, width #566): `width` cells in a line across the cast, centred on the
 * target tile, alternating sides (target, one side, the other, ...). A side stops at the
 * first cell `isOpen` refuses.
 */
export function raisedBarrierCells(from: ActorPosition, target: ActorPosition, width: number,
  isOpen: (cell: ActorPosition) => boolean = () => true): ActorPosition[] {
  if (width <= 0 || !isOpen(target)) return [];
  const dx = Math.sign(target.x - from.x); const dy = Math.sign(target.y - from.y);
  const across = { x: -dy, y: dx };
  const cells = [{ x: target.x, y: target.y }];
  const open = [true, true];
  for (let step = 1; cells.length < width && (open[0] || open[1]); step += 1) {
    for (const [side, sign] of [[0, 1], [1, -1]] as const) {
      if (!open[side] || cells.length >= width) continue;
      const cell = { x: target.x + sign * step * across.x, y: target.y + sign * step * across.y };
      if ((across.x === 0 && across.y === 0) || !isOpen(cell)) { open[side] = false; continue; }
      cells.push(cell);
    }
  }
  return cells;
}

export interface ActorTileCastResult extends ActorCastResult {
  raised: string[];
  /** #463: the cells the cast crossed, the struck actor's cell included; empty for a cast on the caster's own tile. */
  path?: ActorPosition[];
  /** #463: the actor the cast struck, if any. */
  struckId?: string;
}

type TileCastRegistry = Pick<ReturnType<typeof createActorRegistry>, 'getActor' | 'changeVital' | 'spendAffinityCharge' | 'getActorsAt'
  | 'isMovementBlocked' | 'isWall' | 'raiseBarrierAt' | 'leaveCastTrail'>;

// The checks a cast and a raise at a tile share: a living caster that can cast, its slot, and reach.
function tileCastPair(registry: TileCastRegistry, sourceId: string, target: ActorPosition,
  castKey?: ActorAffinityKey, castFrom?: ActorPosition): ActorAffinityEntry | string {
  const source = registry.getActor(sourceId);
  if (source?.lifecycle !== 'alive') return 'WrongActor';
  if (!source.capabilities.canCast) return 'InvalidCapability';
  const pair = selectActorCastAffinity(source, castKey);
  if (typeof pair === 'string') return pair;
  if (!target || !Number.isSafeInteger(target.x) || !Number.isSafeInteger(target.y)) return 'InvalidTarget';
  if (chebyshev(castFrom ?? source.position, target) > actorCastRange(pair)) return 'TargetOutOfRange';
  return pair;
}

type CastLine = Pick<TileCastRegistry, 'getActorsAt' | 'isWall'>;

/** The line a cast travels: the cells it crosses, and the living actors on the cell that stops it, if any. */
function traceCast(registry: CastLine, sourceId: string, from: ActorPosition, target: ActorPosition): { crossed: ActorPosition[]; met: ActorRecord[]; at?: ActorPosition } {
  const crossed: ActorPosition[] = [];
  for (const { cell, corner } of lineOfSightSteps(from, target)) {
    if (corner && (registry.isWall(corner[0]) || registry.isWall(corner[1]))) break;
    const met = registry.getActorsAt(cell).filter(actor => actor.lifecycle === 'alive' && actor.id !== sourceId);
    if (met.length > 0) return { crossed, met, at: { x: cell.x, y: cell.y } };
    if (registry.isWall(cell)) break;
    crossed.push(cell);
  }
  return { crossed, met: [] };
}

/**
 * #1164 (Darren, 2026-12-24): where a cast leaves from. `stoodAt` is where the caster stood before
 * another's cast moved it this turn; being shoved does not waste a cast that had its target.
 * - Aimed at an actor: from where it is, if that strikes the actor, else from where it stood, if that does.
 * - Aimed at a tile: from where it stood, so the line is the one it aimed, unless the tile is out of range there.
 */
export function castOrigin(registry: CastLine, source: ActorRecord, target: ActorPosition, pair: ActorAffinityEntry,
  { stoodAt, aimedId }: { stoodAt?: ActorPosition; aimedId?: string } = {}): ActorPosition {
  if (!stoodAt) return source.position;
  const inRange = (from: ActorPosition) => chebyshev(from, target) <= actorCastRange(pair);
  if (aimedId === undefined) return inRange(stoodAt) ? stoodAt : source.position;
  const strikes = (from: ActorPosition) => inRange(from) && (chebyshev(from, target) === 0
    || traceCast(registry, source.id, from, target).met.some(actor => actor.id === aimedId));
  return !strikes(source.position) && strikes(stoodAt) ? stoodAt : source.position;
}

/**
 * A cast aimed at a tile: free aim (#414, #461). It travels the line sight uses from the caster
 * and stops at the first living actor, which it hits as a cast at that actor does (a friendly
 * included, #336; a pull on a barrier takes it down), or at a wall, landing on the last free
 * cell. A push that meets no actor leaves a one-turn field of its kind and intensity on every
 * cell it crossed (`leaveCastTrail`): light lights it, a harmful kind harms whoever is in it
 * when the tick's fields resolve. A pull that meets no actor does nothing. The price is the
 * same whether it hits or not. A cast at the caster's own tile is a cast at itself. A turn's cast
 * aimed at another actor (`targetId`) travels this same line to that actor's tile (#538), and there
 * strikes the actor it names, whoever shares the tile (#999): `aimedId`. On the caster's own tile
 * it strikes that actor at once. `castFrom` is where it leaves from when that is not the caster's
 * tile (`castOrigin`).
 */
export function castActorAffinityAtTile(
  registry: TileCastRegistry,
  sourceId: string, target: ActorPosition, manaCosts: ActorCastPrices, castKey?: ActorAffinityKey, aimedId?: string, castFrom?: ActorPosition,
): ActorTileCastResult {
  assertActorCastPrices(manaCosts);
  const reject = (rejection: string): ActorTileCastResult => ({ accepted: false, changes: [], raised: [], rejection });
  const pair = tileCastPair(registry, sourceId, target, castKey, castFrom);
  if (typeof pair === 'string') return reject(pair);
  const source = registry.getActor(sourceId)!;
  const from = castFrom ?? source.position;
  const hit = (targetId: string, path: ActorPosition[]): ActorTileCastResult =>
    ({ ...castFocusedActorAffinity(registry, sourceId, targetId, manaCosts, affinityKey(pair), from), raised: [], path, struckId: targetId });
  if (from.x === target.x && from.y === target.y) return hit(aimedId ?? sourceId, []);
  const cost = castManaCost(manaCosts, pair);
  if (cost === undefined) return reject('InvalidActionValue');
  if (affinityPayableMana(source, affinityKey(pair)) < cost) return reject('InsufficientMana');
  const { crossed, met, at } = traceCast(registry, sourceId, from, target);
  const struck = met.find(actor => actor.id === aimedId) ?? met[0];
  if (struck) return hit(struck.id, [...crossed, at!]);
  if (pair.expression === 'push') {
    registry.leaveCastTrail({ sourceId, kind: pair.kind, stacks: pair.stacks, intensity: affinityIntensity(pair), cells: crossed });
  }
  const paid = payUse(registry, sourceId, pair, cost);
  return { accepted: true, raised: [], path: crossed,
    changes: paid !== 0 ? [{ actorId: sourceId, vital: 'mana', delta: paid }] : [] };
}

/**
 * Raise barriers at a tile (#413; its own action since #460, Darren 2026-10-24). An equipped
 * push into an empty, open tile within range raises a line of barriers of the caster's kind,
 * owned by the caster, for the push's ordinary price. Anything else is refused.
 */
export function raiseActorBarriersAt(
  registry: TileCastRegistry,
  sourceId: string, target: ActorPosition, manaCosts: ActorCastPrices, castKey?: ActorAffinityKey,
): ActorTileCastResult {
  assertActorCastPrices(manaCosts);
  const reject = (rejection: string): ActorTileCastResult => ({ accepted: false, changes: [], raised: [], rejection });
  const pair = tileCastPair(registry, sourceId, target, castKey);
  if (typeof pair === 'string') return reject(pair);
  const source = registry.getActor(sourceId)!;
  const empty = (cell: ActorPosition) => !registry.isMovementBlocked(cell)
    && !registry.getActorsAt(cell).some(actor => actor.lifecycle === 'alive');
  if (pair.expression !== 'push' || !empty(target)) return reject('InvalidTarget');
  const cost = castManaCost(manaCosts, pair);
  if (cost === undefined) return reject('InvalidActionValue');
  if (affinityPayableMana(source, affinityKey(pair)) < cost) return reject('InsufficientMana');
  const intensity = affinityIntensity(pair);
  const { mana, durability } = raisedBarrierStats(intensity, affinityTableRow(pair.kind)?.raiseScale ?? 1);
  const raised: string[] = [];
  for (const cell of raisedBarrierCells(source.position, target, raisedBarrierWidth(pair.stacks), empty)) {
    const id = registry.raiseBarrierAt(cell, {
      alignment: source.alignment, lifecycle: 'alive', raisedBy: sourceId, defeatVital: 'durability',
      vitals: { durability: { current: durability, max: durability, regen: 0 }, mana: { current: mana, max: mana, regen: 0 } },
      capabilities: { canMove: false, canCast: false, canEquip: false, canTake: false, canExit: false,
        blocksMovement: true, blocksSight: true },
      motivations: [], affinities: [{ kind: pair.kind, expression: 'push', stacks: 1, intensity }],
      activeAffinityKey: `${pair.kind}:push`, holdings: [],
    });
    if (id) raised.push(id);
  }
  const paid = payUse(registry, sourceId, pair, cost);
  return { accepted: true, raised, changes: paid !== 0 ? [{ actorId: sourceId, vital: 'mana', delta: paid }] : [] };
}
