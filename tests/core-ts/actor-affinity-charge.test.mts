/**
 * #970/#971 — a floor affinity is claimed with its authored stacks and its own charge. Casts and
 * upkeep of that key pay from the charge, a spent temporary grant expires alone, and an entry
 * without a charge keeps paying from the actor's pool.
 */
import { expect, test } from 'vitest';
import { createActorRegistry } from '../../packages/core-ts/src/state/actor-registry.ts';
import { castFocusedActorAffinity } from '../../packages/core-ts/src/rules/actor-cast.ts';
import type { ActorRecord } from '../../packages/core-ts/src/state/actor-types.ts';

const caps = { canMove: true, canCast: true, canEquip: true, canTake: true, canExit: true, blocksMovement: true, blocksSight: false };
const prices = { castManaBase: { 'fire:push': 2, 'water:push': 2 } };

function setup(manaRegen = 0) {
  const looter: ActorRecord = { id: 'looter', alignment: 'external', lifecycle: 'alive', position: { x: 1, y: 0 },
    defeatVital: 'health', vitals: { health: { current: 9, max: 9, regen: 0 }, mana: { current: 7, max: 7, regen: 0 } },
    capabilities: caps, motivations: [], affinities: [{ kind: 'water', expression: 'push', stacks: 1 }],
    activeAffinityKey: 'water:push', holdings: [] };
  const dummy: ActorRecord = { id: 'dummy', alignment: 'dungeon', lifecycle: 'alive', position: { x: 2, y: 0 },
    defeatVital: 'health', vitals: { health: { current: 90, max: 90, regen: 0 } },
    capabilities: { ...caps, canMove: false, canCast: false, canTake: false }, motivations: [], affinities: [], activeAffinityKey: null, holdings: [] };
  const chest: ActorRecord = { id: 'chest', alignment: 'dungeon', lifecycle: 'alive', position: { x: 0, y: 0 },
    defeatVital: 'durability', vitals: { durability: { current: 1, max: 1, regen: 0 } },
    capabilities: { ...caps, canMove: false, canCast: false, canTake: false, blocksMovement: false },
    motivations: [], affinities: [{ kind: 'fire', expression: 'push', stacks: 1 }], activeAffinityKey: null,
    holdings: [{ id: 'affinity:fire:push', kind: 'affinity', affinity: 'fire', expression: 'push', stacks: 1, mana: 5, manaRegen, claimedBy: null }] };
  const state = createActorRegistry({ dimensions: { width: 4, height: 1 }, terrain: ['floor', 'floor', 'floor', 'floor'], actors: [looter, dummy, chest] });
  return state;
}

test('a claimed grant arrives with the authored stacks and charge', () => {
  const state = setup();
  expect(state.takeHolding('looter', 'chest', 'affinity:fire:push')).toBe(true);
  expect(state.getActor('looter')!.affinities.find(entry => entry.kind === 'fire'))
    .toEqual({ kind: 'fire', expression: 'push', stacks: 1, mana: 5, manaMax: 5, manaRegen: 0 });
});

test('casting a charged grant pays from its charge; it expires alone once it cannot pay again', () => {
  const state = setup();
  state.takeHolding('looter', 'chest', 'affinity:fire:push');
  expect(state.equipAffinity('looter', 'fire:push', 'water:push')).toBe(true);
  const cast = castFocusedActorAffinity(state, 'looter', 'dummy', prices, 'fire:push');
  expect(cast.rejection).toBeUndefined();
  const after = state.getActor('looter')!;
  expect(after.vitals.mana!.current).toBe(7);
  const grant = after.affinities.find(entry => entry.kind === 'fire')!;
  expect(grant.mana).toBeLessThan(5);
  expect(after.affinities.some(entry => entry.kind === 'water')).toBe(true);
  // Spend it down: the grant leaves, the other affinity and the pool stay.
  for (let n = 0; n < 6 && state.getActor('looter')!.affinities.some(entry => entry.kind === 'fire'); n += 1) {
    castFocusedActorAffinity(state, 'looter', 'dummy', prices, 'fire:push');
  }
  const spent = state.getActor('looter')!;
  expect(spent.affinities.map(entry => entry.kind)).toEqual(['water']);
  expect(spent.vitals.mana!.current).toBe(7);
});

test('a charge with regen refills each tick and never expires', () => {
  const state = setup(2);
  state.takeHolding('looter', 'chest', 'affinity:fire:push');
  state.equipAffinity('looter', 'fire:push', 'water:push');
  castFocusedActorAffinity(state, 'looter', 'dummy', prices, 'fire:push');
  const low = state.getActor('looter')!.affinities.find(entry => entry.kind === 'fire')!.mana!;
  state.regenerate();
  expect(state.getActor('looter')!.affinities.find(entry => entry.kind === 'fire')!.mana).toBeGreaterThan(low);
});
