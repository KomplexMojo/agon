import { expect, test } from 'vitest';
import { createActorPersona } from '../../../packages/runtime/src/personas/actor/controller.js';
import { TickPhases } from '../../../packages/runtime/src/personas/_shared/tick-state-machine.mts';
import { createActorRegistry } from '../../../packages/core-ts/src/state/actor-registry.ts';
import { readActorRegistryObservation, scopeActorRegistryObservation } from '../../../packages/core-ts/src/rules/actor-observation.ts';

// #1115 (Darren, 2026-12-24): an actor on the move takes loot within reach when it is of use to it and
// no hostile is in reach. It used to walk past, however hurt, because a take ranked with waiting.
const KINDS = ['fire', 'water', 'earth', 'wind', 'growth', 'decay', 'corrode', 'fortify', 'light', 'dark'];
const MOVERS = [['exploring'], ['stealthy'], ['friendly'], ['patrolling'], ['random'], ['exploring', 'attacking'], ['patrolling', 'defending']];
const TILES = ['########', 'E......#', '#......#', '########'];
const pool = (current, max = 20) => ({ current, max, regen: 0 });
const record = (id, alignment, x, y, overrides = {}) => ({ id, alignment, lifecycle: 'alive', position: { x, y }, defeatVital: 'health',
  vitals: { health: pool(20), mana: pool(20), stamina: pool(20), durability: pool(20) },
  capabilities: { canMove: true, canCast: true, canEquip: true, canTake: true, canExit: true, blocksMovement: true, blocksSight: false },
  motivations: ['exploring'], affinities: [], activeAffinityKey: null, holdings: [], ...overrides });
const mover = (motivations, health = 5) => record('self', 'external', 5, 1, { motivations,
  vitals: { health: pool(health), mana: pool(20), stamina: pool(20), durability: pool(20) } });
const loot = (holding, x = 6) => record('loot', 'dungeon', x, 1, { defeatVital: 'durability', motivations: [],
  affinities: holding.kind === 'affinity' ? [{ kind: holding.affinity, expression: holding.expression, stacks: holding.stacks }] : [],
  capabilities: { canMove: false, canCast: false, canEquip: false, canTake: false, canExit: false, blocksMovement: false, blocksSight: false },
  holdings: [{ claimedBy: null, ...holding }] });
const vital = (key, permanenceMode = 'consumable', grant = {}) => ({ id: `v_${key}`, kind: 'vital', permanenceMode, vitals: [{ key, delta: 5, ...grant }] });
const affinity = (kind) => ({ id: `affinity:${kind}:push`, kind: 'affinity', affinity: kind, expression: 'push', stacks: 2 });

function decide(self, others) {
  const registry = createActorRegistry({ dimensions: { width: 8, height: 4 },
    terrain: TILES.flatMap((row) => [...row].map((cell) => (cell === '#' ? 'wall' : cell === 'E' ? 'exit' : 'floor'))), actors: [self, ...others] });
  const payload = { actorId: 'self', observation: scopeActorRegistryObservation(readActorRegistryObservation(registry, 1), 'self'),
    baseTiles: TILES, exitApproach: { x: 1, y: 1 }, initialState: { actors: [self, ...others] },
    simConfig: { layout: { data: { rooms: [{ x: 1, y: 1, width: 6, height: 2 }] } } } };
  const persona = createActorPersona({ clock: () => 'fixed' });
  persona.advance({ phase: TickPhases.OBSERVE, event: 'observe', payload, tick: 1 });
  persona.advance({ phase: TickPhases.DECIDE, event: 'decide', payload, tick: 1 });
  return persona.advance({ phase: TickPhases.DECIDE, event: 'propose', payload, tick: 1 }).actions[0];
}

for (const motivations of MOVERS) {
  const label = motivations.join('+');
  test(`${label}, hurt, takes healing beside it before walking on`, () => {
    expect(decide(mover(motivations), [loot(vital('health'))])).toMatchObject({ kind: 'take', params: { targetId: 'loot', holdingId: 'v_health' } });
  });
  test(`${label}, unhurt, walks past healing it has no use for`, () => {
    expect(decide(mover(motivations, 20), [loot(vital('health'))]).kind).toBe('move');
  });
}

for (const kind of KINDS) {
  test(`a ${kind} affinity is always of use`, () => {
    expect(decide(mover(['exploring'], 20), [loot(affinity(kind))]).kind).toBe('take');
  });
}

test('a raised maximum or a regeneration is of use to an unhurt actor; one that lowers a vital is not', () => {
  for (const grant of [vital('health', 'permanent'), vital('mana', 'level'), vital('stamina', 'consumable', { delta: 0, regen: 1 })]) {
    expect(decide(mover(['exploring'], 20), [loot(grant)]).kind).toBe('take');
  }
  expect(decide(mover(['exploring'], 20), [loot(vital('health', 'permanent', { delta: -3 }))]).kind).toBe('move');
});

test('it does not go out of its way for loot', () => {
  expect(decide({ ...mover(['exploring']), position: { x: 3, y: 1 } }, [loot(vital('health'))])).toMatchObject({ kind: 'move', params: { target: { x: 2 } } });
});

test('with a hostile in reach it does not stop to loot', () => {
  const foe = record('foe', 'dungeon', 5, 2, { motivations: ['stationary'] });
  expect(decide(mover(['exploring']), [loot(vital('health')), foe]).kind).toBe('move');
  const armed = { affinities: [{ kind: 'fire', expression: 'push', stacks: 1 }], activeAffinityKey: 'fire:push' };
  expect(decide({ ...mover(['exploring', 'attacking'], 20), ...armed }, [loot(affinity('water')), foe]).kind).toBe('cast_affinity');
});

for (const motivations of [['patrolling'], ['random'], ['exploring'], ['stealthy']]) {
  test(`a ${motivations} warden, which cannot leave by the exit, keeps moving`, () => {
    const warden = { ...mover(motivations), alignment: 'dungeon' };
    warden.capabilities = { ...warden.capabilities, canExit: false };
    expect(decide(warden, [loot(vital('health'))]).kind).toBe('move');
  });
}

test('loot that costs a vital is not worth a turn, whatever else it gives', () => {
  const mixed = { ...vital('health'), vitals: [{ key: 'health', delta: 5 }, { key: 'mana', delta: -3 }] };
  expect(decide(mover(['exploring']), [loot(mixed)]).kind).toBe('move');
});

test('it does not loot in a field that wounds it, lethal or not', () => {
  const torch = record('torch', 'dungeon', 5, 2, { defeatVital: 'durability', motivations: [], affinities: [{ kind: 'decay', expression: 'emit', stacks: 1, intensity: 3 }],
    activeAffinityKey: 'decay:emit', capabilities: { canMove: false, canCast: true, canEquip: false, canTake: false, canExit: false, blocksMovement: false, blocksSight: false } });
  for (const health of [6, 19]) expect(decide(mover(['exploring'], health), [loot(vital('health')), torch]).kind).toBe('move');
});

// ## TODO: Test Permutations
// - two useful holdings on one resource are taken on two turns, then it walks on
// - a useful and a useless holding: only the useful one is taken
