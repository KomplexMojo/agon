import type { ActorRecord, ActorHolding, ActorVitalHolding } from './actor-types.ts';
import { affinityKey, isChargedAffinity } from './actor-inventory.ts';
import { getActorAffinityEffect } from '../rules/actor-affinity.ts';

/**
 * #406: whose holdings are open on the floor. A defeated actor's, always; an intact one's only
 * when it cannot move (a resource), and then only its authored holdings: affinity rewards
 * are derived at defeat, so an intact actor offers an affinity only when authored (#970).
 *
 * Open is not the same as claimable: a same-side corpse stays open for enemies to scavenge,
 * but allies may not strip it (AK-7 / playtest seed 12 — "took growth push from" a dead minion).
 */
export function actorHoldingsOpen(source: ActorRecord): boolean {
  return source.lifecycle === 'defeated' || source.lifecycle === 'alive' && !source.capabilities.canMove;
}

function sameAlignment(left: string | undefined, right: string | undefined): boolean {
  if (typeof left !== 'string' || typeof right !== 'string') return false;
  const a = left.trim().toLowerCase();
  const b = right.trim().toLowerCase();
  return Boolean(a && b && a === b);
}

/**
 * Whether this receiver may claim from that source at all (before adjacency / holding id).
 * Intact resources stay claimable across alignment (#406); defeated allies do not (AK-7).
 */
export function actorHoldingsClaimableBy(receiver: ActorRecord, source: ActorRecord): boolean {
  if (!actorHoldingsOpen(source)) return false;
  if (source.lifecycle === 'defeated' && sameAlignment(receiver.alignment, source.alignment)) return false;
  return true;
}

export function validateActorHoldings(actor: ActorRecord): void {
  if (!Array.isArray(actor.holdings)) throw new Error('invalid holdings');
  const ids = new Set<string>();
  for (const holding of actor.holdings) {
    if (!holding || typeof holding.id !== 'string' || !holding.id.trim() || ids.has(holding.id)
      || !(holding.claimedBy === null || typeof holding.claimedBy === 'string' && holding.claimedBy.trim())
      || actor.lifecycle === 'alive' && holding.claimedBy !== null && !actorHoldingsOpen(actor)) throw new Error('invalid holding identity/claim');
    ids.add(holding.id);
    if (holding.kind === 'affinity') {
      getActorAffinityEffect(holding.affinity, holding.expression);
      const authored = holding.stacks !== undefined;
      const charged = holding.mana !== undefined || holding.manaRegen !== undefined;
      if (charged && (!authored || ![holding.mana, holding.manaRegen].every(value => Number.isFinite(value) && value! >= 0))) {
        throw new Error('invalid derived affinity holding');
      }
      // #970: an authored floor holding (an intact resource, carrying its stacks) is the only
      // affinity holding that is not derived at defeat.
      if (Object.keys(holding).length !== (authored ? 6 : 5) + (charged ? 2 : 0)
        || (authored ? !Number.isSafeInteger(holding.stacks) || holding.stacks! < 1 : actor.lifecycle !== 'defeated')
        || holding.id !== `affinity:${holding.affinity}:${holding.expression}`
        || !actor.affinities.some(entry => entry.kind === holding.affinity && entry.expression === holding.expression)) {
        throw new Error('invalid derived affinity holding');
      }
    } else if (holding.kind === 'vital') {
      if (Object.keys(holding).length !== 5 || holding.id.startsWith('affinity:')
        || !['consumable', 'level', 'permanent'].includes(holding.permanenceMode)
        || !Array.isArray(holding.vitals) || holding.vitals.length === 0) throw new Error('invalid vital holding');
      for (const grant of holding.vitals) {
        if (!grant || Object.keys(grant).some(key => !['key', 'delta', 'regen'].includes(key))
          || !['health', 'mana', 'stamina'].includes(grant.key) || !Number.isFinite(grant.delta)
          || grant.regen !== undefined && (!Number.isFinite(grant.regen) || grant.regen < 0)) throw new Error('invalid vital grant');
      }
    } else throw new Error('invalid holding kind');
  }
}

/** Preserve claimed entries on restore; never derive reward quantity from stacks. */
export function exposeDefeatHoldings(actor: ActorRecord): void {
  if (actor.lifecycle !== 'defeated') return;
  for (const entry of actor.affinities) {
    const id = `affinity:${affinityKey(entry)}`;
    if (!actor.holdings.some(holding => holding.id === id)) actor.holdings.push({
      id, kind: 'affinity', affinity: entry.kind, expression: entry.expression, claimedBy: null,
    });
  }
  actor.holdings.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

function grantVitals(draft: ActorRecord, holding: ActorVitalHolding): boolean {
  for (const grant of holding.vitals) {
    const vital = draft.vitals[grant.key];
    if (!vital) continue;
    const max = holding.permanenceMode === 'consumable' ? vital.max : Math.max(0, vital.max + grant.delta);
    const current = Math.min(max, Math.max(0, vital.current + grant.delta));
    const regen = vital.regen + (grant.regen ?? 0);
    if (![max, current, regen].every(Number.isFinite)) return false;
    Object.assign(vital, { current, max, regen });
  }
  if (draft.vitals[draft.defeatVital]!.current === 0) draft.lifecycle = 'defeated';
  return true;
}

/** Why a take is refused before any grant is evaluated, as a ValidationError name; null when it may proceed. */
export function explainTakeActorHolding(receiver: ActorRecord | undefined, source: ActorRecord | undefined, holdingId: string): string | null {
  if (!receiver || receiver.lifecycle !== 'alive') return 'WrongActor';
  if (!receiver.capabilities.canTake) return 'InvalidCapability';
  if (!source || !actorHoldingsOpen(source)) return 'InvalidTarget';
  if (!actorHoldingsClaimableBy(receiver, source)) return 'InvalidTarget';
  if (Math.max(Math.abs(receiver.position.x - source.position.x),
    Math.abs(receiver.position.y - source.position.y)) > 1) return 'NotAdjacent';
  const holding = source.holdings.find(entry => entry.id === holdingId);
  if (!holding || holding.claimedBy !== null) return 'NothingToTake';
  return null;
}

/** Evaluate on a draft so malformed/overflowing grants cannot leave partial claims. */
export function takeActorHolding(receiver: ActorRecord | undefined, source: ActorRecord | undefined, holdingId: string): boolean {
  if (explainTakeActorHolding(receiver, source, holdingId) !== null) return false;
  if (!receiver || !source) return false;
  const holding: ActorHolding | undefined = source.holdings.find(entry => entry.id === holdingId);
  if (!holding) return false;
  const draft = JSON.parse(JSON.stringify(receiver)) as ActorRecord;
  if (holding.kind === 'affinity') {
    const gained = holding.stacks ?? 1;
    const entry = draft.affinities.find(entry => entry.kind === holding.affinity && entry.expression === holding.expression);
    const charge = holding.mana !== undefined ? { mana: holding.mana, manaMax: holding.mana, manaRegen: holding.manaRegen ?? 0 } : undefined;
    if (entry) {
      // #971: charges add; a grant onto an uncharged entry (paid from the actor's pool) adds stacks only.
      if (charge && isChargedAffinity(entry)) {
        entry.mana += charge.mana; entry.manaMax += charge.manaMax; entry.manaRegen += charge.manaRegen;
      }
      if (!Number.isSafeInteger(entry.stacks + gained)) return false;
      entry.stacks += gained;
    } else draft.affinities.push({ kind: holding.affinity, expression: holding.expression, stacks: gained, ...charge });
  } else if (!grantVitals(draft, holding)) return false;
  receiver.vitals = draft.vitals;
  receiver.affinities = draft.affinities;
  receiver.lifecycle = draft.lifecycle;
  exposeDefeatHoldings(receiver);
  holding.claimedBy = receiver.id;
  return true;
}
