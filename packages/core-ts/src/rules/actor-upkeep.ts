import type { ActorRecord, ActorAffinityEntry } from '../state/actor-types.ts';
import { actorCastManaPrice, type ActorCastPrices } from './actor-cast.ts';
import { affinityIntensity, affinityKey, dropActorAffinity, equippedActorAffinities, exhaustedActorAffinityKeys, isChargedAffinity, setExhaustedActorAffinityKeys, spendAffinityCharge } from '../state/actor-inventory.ts';

/**
 * Every affinity has a mana cost (maintainer, 2026-10-11). Push and pull pay per
 * cast; emit and draw are lasting, so they pay an upkeep every turn, charged
 * before regeneration. Darren, 2026-11-21 (#901): a lasting slot is a multi-direction
 * push, four orthogonal rays (the field is a Manhattan diamond) at half magnitude, so its
 * upkeep is twice what the matching cast costs at the same range and intensity:
 * `2 × base × intensity² × range × (range + 1) / 2`, with the base of the kind's push (for
 * emit) or pull (for draw), the one the Allocator hands in as `castManaBase`. Core invents
 * no price: a slot whose base is absent pays nothing.
 */
export function isLastingAffinityExpression(expression: string): boolean {
  return expression === 'emit' || expression === 'draw';
}

/** A lasting slot costs this many casts of its matching push or pull a turn (#901). */
export const LASTING_UPKEEP_CASTS = 2;

/** The mana a lasting slot pays each turn (0 for a cast, or when the price list has no base). */
export function affinityUpkeepMana(prices: Pick<ActorCastPrices, 'castManaBase'> | undefined, pair: ActorAffinityEntry): number {
  if (!isLastingAffinityExpression(pair.expression)) return 0;
  const base = prices?.castManaBase?.[`${pair.kind}:${pair.expression === 'emit' ? 'push' : 'pull'}`];
  if (base === undefined || pair.stacks <= 0) return 0;
  const cost = LASTING_UPKEEP_CASTS * actorCastManaPrice(base, pair.stacks, affinityIntensity(pair));
  return Number.isSafeInteger(cost) && cost > 0 ? cost : 0;
}

/** The equipped lasting affinities that are switched on, in equip order. */
export function litActorAffinities(actor: ActorRecord): ActorAffinityEntry[] {
  if (!actor.capabilities.canCast || actor.dormant) return [];
  const off = exhaustedActorAffinityKeys(actor);
  return equippedActorAffinities(actor)
    .filter(pair => isLastingAffinityExpression(pair.expression) && !off.includes(affinityKey(pair)));
}

/** True when any equipped lasting affinity is switched on. */
export function isActorAffinityLit(actor: ActorRecord): boolean {
  return litActorAffinities(actor).length > 0;
}

/**
 * Each lit slot pays its own upkeep from the one mana pool, in equip order. A
 * slot that cannot pay (including on an actor with no mana pool) goes off on its
 * own and pays nothing while it waits; the others keep paying.
 */
export function chargeActorAffinityUpkeep(actor: ActorRecord, prices: Pick<ActorCastPrices, 'castManaBase'> | undefined): void {
  const off = exhaustedActorAffinityKeys(actor);
  let changed = false;
  for (const pair of litActorAffinities(actor)) {
    const cost = affinityUpkeepMana(prices, pair);
    if (cost <= 0) continue;
    const held = actor.affinities.find(entry => affinityKey(entry) === affinityKey(pair));
    // #971: a grant with its own charge pays from it; one with no regen that cannot sustain its
    // upkeep burns out alone (spendAffinityCharge drops it), one that regenerates goes off and recovers.
    if (isChargedAffinity(held)) {
      if (held.mana >= cost) spendAffinityCharge(actor, affinityKey(pair), cost);
      else if (held.manaRegen === 0) dropActorAffinity(actor, affinityKey(pair));
      else { off.push(affinityKey(pair)); changed = true; }
      continue;
    }
    const mana = actor.vitals.mana;
    if (mana && mana.current >= cost) mana.current -= cost;
    else { off.push(affinityKey(pair)); changed = true; }
  }
  if (changed) setExhaustedActorAffinityKeys(actor, off);
}

/**
 * The equipped lasting affinities whose upkeep is above max mana, with that upkeep (#441, #454):
 * full mana never pays them, so once off they stay off.
 */
export function unpayableActorAffinities(actor: ActorRecord, prices: Pick<ActorCastPrices, 'castManaBase'> | undefined = undefined): { key: string; upkeep: number }[] {
  const max = actor.vitals.mana?.max ?? 0;
  return equippedActorAffinities(actor)
    .filter(pair => isLastingAffinityExpression(pair.expression))
    .map(pair => ({ key: affinityKey(pair), upkeep: affinityUpkeepMana(prices, pair) }))
    .filter(entry => entry.upkeep > max);
}

/**
 * After regeneration: an exhausted slot comes back on once mana is full again, and
 * only if full mana can pay its upkeep (#441); one that costs more than max mana
 * would otherwise be back on before every field resolve and never pay.
 */
export function recoverActorAffinity(actor: ActorRecord, prices: Pick<ActorCastPrices, 'castManaBase'> | undefined = undefined): void {
  if (actor.affinityExhausted !== true || actor.lifecycle !== 'alive') return;
  const mana = actor.vitals.mana;
  if (!mana || mana.max <= 0 || mana.current < mana.max) return;
  const unpayable = unpayableActorAffinities(actor, prices).map(entry => entry.key);
  setExhaustedActorAffinityKeys(actor, exhaustedActorAffinityKeys(actor).filter(key => unpayable.includes(key)));
}
