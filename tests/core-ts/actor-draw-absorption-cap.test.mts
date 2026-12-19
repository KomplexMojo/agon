/**
 * #900 — a same-kind draw absorbs up to its own magnitude (intensity squared), as a same-kind
 * slot resists by its own size (#831); the rest lands. Only a lit draw absorbs.
 */
import { expect, test } from 'vitest';
import { createActorRegistry } from '../../packages/core-ts/src/state/actor-registry.ts';
import { castFocusedActorAffinity } from '../../packages/core-ts/src/rules/actor-cast.ts';
import { resolveActorExposures } from '../../packages/core-ts/src/rules/actor-exposure.ts';
import { receiverAbsorbedAmount } from '../../packages/core-ts/src/rules/actor-receiver.ts';
import type { ActorRecord, ActorAffinityEntry } from '../../packages/core-ts/src/state/actor-types.ts';

function actor(id: string, x: number, slots: ActorAffinityEntry[]): ActorRecord {
  return { id, alignment: 'dungeon', lifecycle: 'alive', position: { x, y: 0 }, defeatVital: 'health',
    vitals: { health: { current: 50, max: 50, regen: 0 }, mana: { current: 0, max: 50, regen: 0 },
      stamina: { current: 10, max: 10, regen: 0 }, durability: { current: 10, max: 10, regen: 0 } },
    capabilities: { canMove: true, canCast: true, canEquip: true, canTake: true, canExit: true,
      blocksMovement: false, blocksSight: false }, motivations: [], affinities: slots,
    activeAffinityKey: slots[0] ? `${slots[0].kind}:${slots[0].expression}` : null, holdings: [] };
}
const registry = (actors: ActorRecord[]) => createActorRegistry({ dimensions: { width: 3, height: 1 },
  terrain: Array(3).fill('floor'), actors });
const pushI3 = { kind: 'fire', expression: 'push', stacks: 1, intensity: 3 } as const; // magnitude 18

function castAt(receiverSlots: ActorAffinityEntry[], mutate?: (receiver: ActorRecord) => void) {
  const receiver = actor('target', 1, receiverSlots);
  mutate?.(receiver);
  const state = registry([actor('caster', 0, [pushI3]), receiver]);
  castFocusedActorAffinity(state, 'caster', 'target', { castManaBase: { 'fire:push': 0 } });
  return state.getActor('target')!.vitals;
}

test('a small draw absorbs only its own size of a bigger push; the rest lands', () => {
  const vitals = castAt([{ kind: 'fire', expression: 'draw', stacks: 1, intensity: 1 }]);
  expect(vitals.mana!.current).toBe(1);
  expect(50 - vitals.health!.current + (10 - vitals.durability!.current)).toBeGreaterThan(0);
});

test('a draw as big as the push takes all of it', () => {
  const vitals = castAt([{ kind: 'fire', expression: 'draw', stacks: 1, intensity: 5 }]);
  expect(vitals.mana!.current).toBe(18);
  expect(vitals.health!.current).toBe(50);
});

test('a draw switched off absorbs nothing', () => {
  const receiver = actor('r', 1, [{ kind: 'fire', expression: 'draw', stacks: 1, intensity: 5 }]);
  expect(receiverAbsorbedAmount(receiver, pushI3, 18)).toBe(18);
  receiver.affinityExhausted = true;
  (receiver as unknown as { exhaustedAffinityKeys?: string[] }).exhaustedAffinityKeys = ['fire:draw'];
  receiver.dormant = { mode: 'proximity', radius: 3 } as never;
  expect(receiverAbsorbedAmount(receiver, pushI3, 18)).toBe(0);
});

test('a field exposure is split the same way: the draw takes its size, the rest lands', () => {
  const state = registry([actor('source', 0, [{ kind: 'fire', expression: 'emit', stacks: 4, intensity: 3 }]),
    actor('receiver', 1, [{ kind: 'fire', expression: 'draw', stacks: 1, intensity: 2 }])]);
  const result = resolveActorExposures(state, [{ sourceId: 'source', budget: 9,
    targets: [{ targetId: 'receiver', amount: 9 }] }]);
  expect(result.absorptions).toEqual([{ sourceId: 'source', receiverId: 'receiver', amount: 4, mana: 4 }]);
  const vitals = state.getActor('receiver')!.vitals;
  expect(50 - vitals.health!.current + (10 - vitals.durability!.current)).toBeGreaterThan(0);
});
