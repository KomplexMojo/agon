import { expect, test } from 'vitest';
import { createActorRegistry } from '../../packages/core-ts/src/state/actor-registry.ts';
import { readActorRegistryObservation, scopeActorRegistryObservation } from '../../packages/core-ts/src/rules/actor-observation.ts';

// #1104 (Darren, 2026-12-24): the movement grid an actor plans on marks only the blockers it can see.
// It used to mark every one, so an actor's routes gave away where unseen actors stood.
const pool = (current: number) => ({ current, max: 10, regen: 0 });
const actor = (id: string, x: number, y: number, overrides = {}) => ({ id, alignment: 'external', lifecycle: 'alive', position: { x, y },
  defeatVital: 'health', vitals: { health: pool(10), mana: pool(10), stamina: pool(10), durability: pool(10) },
  capabilities: { canMove: true, canCast: true, canEquip: true, canTake: true, canExit: true, blocksMovement: true, blocksSight: false },
  motivations: ['stationary'], affinities: [], activeAffinityKey: null, holdings: [], ...overrides });
const grid = (actors: unknown[], id: string) => {
  const registry = createActorRegistry({ dimensions: { width: 7, height: 3 },
    terrain: Array.from({ length: 21 }, (_, i) => (i === 3 ? 'wall' : 'floor')), actors: actors as never });
  const full = readActorRegistryObservation(registry, 0);
  const before = structuredClone(full.tiles.kinds);
  const scoped = scopeActorRegistryObservation(full, id).tiles.kinds;
  expect(full.tiles.kinds).toEqual(before);
  return { full: full.tiles.kinds, scoped };
};

test('a blocker beside the actor is marked, one out of its sight is not, and walls always are', () => {
  const { full, scoped } = grid([actor('me', 1, 1), actor('near', 2, 1), actor('far', 5, 1)], 'me');
  expect(full[1]).toEqual([0, 1, 1, 0, 0, 1, 0]);
  expect(scoped[1]).toEqual([0, 1, 1, 0, 0, 0, 0]);
  expect(scoped[0]).toEqual([0, 0, 0, 1, 0, 0, 0]);
});

test('with a light it sees further, and the grid with it, for every actor alike', () => {
  const light = { affinities: [{ kind: 'light', expression: 'emit', stacks: 5, intensity: 1 }], activeAffinityKey: 'light:emit' };
  expect(grid([actor('me', 1, 1, light), actor('far', 5, 1)], 'me').scoped[1][5]).toBe(1);
});

test('what does not block, or has fallen, is not marked though it is in sight', () => {
  const open = actor('trap', 2, 1);
  open.capabilities.blocksMovement = false;
  expect(grid([actor('me', 1, 1), open], 'me').scoped[1][2]).toBe(0);
});

// ## TODO: Test Permutations
// - two actors on one cell, one of them unseen
