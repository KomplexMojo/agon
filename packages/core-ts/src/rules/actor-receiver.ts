import type { ActorAffinityEntry, ActorRecord } from '../state/actor-types.ts';
import { affinityIntensity, affinityKey, equippedActorAffinities, exhaustedActorAffinityKeys } from '../state/actor-inventory.ts';
import { AFFINITY_KIND_BY_CODE, AFFINITY_EXPRESSION_BY_CODE } from '../affinity-readers.ts';
import { resolveAffinityRelationshipCode, AffinityRelationship } from '../state/affinity.ts';
import { deriveAffinityInteractionCell, AffinityEffect, OPPOSITE_EXPOSURE_AMPLIFICATION } from '../state/affinity-spatial.ts';
import { actorAffinityMagnitude, getActorAffinityEffect } from './actor-affinity.ts';
import { AFFINITY_RECEIVER_RULES, affinityTableRow } from '../state/affinity-table.ts';

const KIND_CODES = Object.fromEntries(Object.entries(AFFINITY_KIND_BY_CODE).map(([code, name]) => [name, Number(code)]));
const EXPRESSION_CODES = Object.fromEntries(Object.entries(AFFINITY_EXPRESSION_BY_CODE).map(([code, name]) => [name, Number(code)]));

type Incoming = Pick<ActorAffinityEntry, 'kind' | 'expression'>;

/**
 * How much of an outward (push or emit) effect a same-kind draw on the receiver takes into its
 * mana (#900, Darren, 2026-11-21). A draw absorbs up to its own magnitude, as a same-kind slot
 * resists by its own size (#831); the rest lands. Only a lit draw absorbs: one that is switched
 * off, exhausted or dormant takes nothing. The strongest lit draw counts, once.
 */
export function receiverAbsorbedAmount(receiver: ActorRecord, incoming: Incoming, amount: number): number {
  if (!AFFINITY_RECEIVER_RULES.absorbs.includes(incoming.expression) || amount <= 0) return 0;
  // Lit as `litActorAffinities` reads it, but tolerant of an observation-shaped receiver with no capabilities.
  if (receiver.dormant || receiver.capabilities?.canCast === false) return 0;
  const off = exhaustedActorAffinityKeys(receiver);
  const capacity = Math.max(0, ...equippedActorAffinities(receiver)
    .filter(pair => !off.includes(affinityKey(pair)))
    .filter(pair => pair.kind === incoming.kind && pair.expression === AFFINITY_RECEIVER_RULES.absorbedBy)
    .map(pair => actorAffinityMagnitude(pair.expression, affinityIntensity(pair))));
  return Math.min(amount, capacity);
}

/**
 * The receiver rules every affinity effect meets, from a field or a cast alike (#348), over
 * every equipped slot: a lit matching draw absorbs first, up to its own magnitude (#900; the caller routes it into mana), then
 * a same-kind slot that the interaction table marks resistant cancels up to its own magnitude
 * (#831; the strongest such slot, once), then any opposite slot doubles what is left of damage
 * and drain, and a breach kind doubles them again against a structure (#535).
 * Returns the amount that reaches the receiver.
 */
export function receiverAffinityAmount(receiver: ActorRecord, incoming: Incoming, amount: number): number {
  // The absorbed part is returned whole (the caller routes it into mana); the rest meets the slots.
  const absorbed = receiverAbsorbedAmount(receiver, incoming, amount);
  return absorbed + receiverUnabsorbedAmount(receiver, incoming, amount - absorbed);
}

/** What reaches the receiver of the part a draw did not absorb: resist, opposite doubling, breach. */
export function receiverUnabsorbedAmount(receiver: ActorRecord, incoming: Incoming, amount: number): number {
  if (amount <= 0) return 0;
  const reached = slotAffinityAmount(receiver, incoming, amount);
  // #535: a breach kind's harm against a structure (barrier, hazard, resource) is amplified.
  return affinityTableRow(incoming.kind)?.trait === 'breach' && receiver.defeatVital === AFFINITY_RECEIVER_RULES.breachesDefeatVital
    && (AFFINITY_RECEIVER_RULES.amplifies as readonly string[]).includes(getActorAffinityEffect(incoming.kind, incoming.expression).operation)
    ? reached * AFFINITY_RECEIVER_RULES.breachAmplification : reached;
}

function slotAffinityAmount(receiver: ActorRecord, incoming: Incoming, amount: number): number {
  const equipped = equippedActorAffinities(receiver);
  if (!equipped.length) return amount;
  const operation = getActorAffinityEffect(incoming.kind, incoming.expression).operation;
  const relationships = equipped.map(pair => {
    const relationship = resolveAffinityRelationshipCode(KIND_CODES[incoming.kind], KIND_CODES[pair.kind]);
    return { pair, relationship, interaction: deriveAffinityInteractionCell(EXPRESSION_CODES[incoming.expression], EXPRESSION_CODES[pair.expression], relationship) };
  });
  // #831 (Darren, 2026-11-10): a same-kind slot resists by its own strength, where it used to be
  // total immunity whatever its intensity. The strongest resisting slot counts, once.
  const resist = Math.max(0, ...relationships
    .filter(({ relationship, interaction }) => relationship === AffinityRelationship.Same && interaction?.targetEffect === AffinityEffect.None)
    .map(({ pair }) => actorAffinityMagnitude(pair.expression, affinityIntensity(pair))));
  const reached = Math.max(0, amount - resist);
  if (reached <= 0) return 0;
  if (relationships.some(({ relationship }) => relationship === AffinityRelationship.Opposite)
    && (AFFINITY_RECEIVER_RULES.amplifies as readonly string[]).includes(operation)) return reached * OPPOSITE_EXPOSURE_AMPLIFICATION;
  return reached;
}
