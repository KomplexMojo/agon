import { expect, test } from 'vitest';
import { createActorPersona } from '../../../packages/runtime/src/personas/actor/controller.js';
import { TickPhases } from '../../../packages/runtime/src/personas/_shared/tick-state-machine.mts';
import { createActorRegistry } from '../../../packages/core-ts/src/state/actor-registry.ts';
import { readActorRegistryObservation, scopeActorRegistryObservation } from '../../../packages/core-ts/src/rules/actor-observation.ts';

// #1141: an attacker with no attack it could ever use has no fight to walk into. It used to walk up to
// a hostile, find nothing to do beside it, step towards the exit and come back, for ever.
const HARMFUL = ['fire', 'water', 'earth', 'wind', 'decay', 'corrode', 'dark'];
const TILES = ['########', 'E......#', '########'];
const pool = (current, max = 20, regen = 1) => ({ current, max, regen });
const record = (id, alignment, x, overrides = {}) => ({ id, alignment, lifecycle: 'alive', position: { x, y: 1 }, defeatVital: 'health',
  vitals: { health: pool(20), mana: pool(20), stamina: pool(20), durability: pool(20) },
  capabilities: { canMove: true, canCast: true, canEquip: true, canTake: true, canExit: true, blocksMovement: false, blocksSight: false },
  motivations: ['attacking'], affinities: [], activeAffinityKey: null, holdings: [], ...overrides });
const lamp = record('lamp', 'external', 6, { motivations: [], affinities: [{ kind: 'light', expression: 'emit', stacks: 6 }], activeAffinityKey: 'light:emit',
  capabilities: { canMove: false, canCast: true, canEquip: false, canTake: false, canExit: false, blocksMovement: false, blocksSight: false } });
const trap = record('trap', 'dungeon', 5, { motivations: [], defeatVital: 'durability', affinities: [{ kind: 'wind', expression: 'emit', stacks: 1 }],
  activeAffinityKey: 'wind:emit', capabilities: { canMove: false, canCast: true, canEquip: false, canTake: false, canExit: false, blocksMovement: false, blocksSight: false } });
const foe = record('foe', 'dungeon', 5, { motivations: ['stationary'] });
const armed = (key, { stacks = 1, equipped = true } = {}) => { const [kind, expression] = key.split(':');
  return { affinities: [{ kind, expression, stacks }], activeAffinityKey: equipped ? key : null }; };
const castManaBase = Object.fromEntries([...HARMFUL, 'growth', 'fortify', 'light'].flatMap((kind) => ['push', 'pull', 'emit', 'draw'].map((expression) => [`${kind}:${expression}`, 2])));

/** The x it steps to (3 is towards the hostile at 5, 1 towards the exit), or the action's kind. */
function decide(overrides, target = foe, motivations = ['exploring', 'attacking']) {
  const self = record('self', 'external', 2, { motivations, ...overrides });
  const registry = createActorRegistry({ dimensions: { width: 8, height: 3 },
    terrain: TILES.flatMap((row) => [...row].map((cell) => (cell === '#' ? 'wall' : cell === 'E' ? 'exit' : 'floor'))), actors: [self, target, lamp] });
  const payload = { actorId: 'self', observation: scopeActorRegistryObservation(readActorRegistryObservation(registry, 1), 'self'), baseTiles: TILES,
    exitApproach: { x: 1, y: 1 }, initialState: { actors: [self, target, lamp] }, simConfig: { actionCosts: { castManaBase } } };
  const persona = createActorPersona({ clock: () => 'fixed' });
  persona.advance({ phase: TickPhases.OBSERVE, event: 'observe', payload, tick: 1 });
  persona.advance({ phase: TickPhases.DECIDE, event: 'decide', payload, tick: 1 });
  const [action] = persona.advance({ phase: TickPhases.DECIDE, event: 'propose', payload, tick: 1 }).actions;
  return action.params?.target?.x ?? action.kind;
}

for (const target of [foe, trap]) {
  test(`holding nothing, it leaves the ${target.id} alone and walks to the exit`, () => {
    expect(decide({}, target)).toBe(1);
    expect(decide({}, target, ['attacking'])).toBe(1);
  });
  for (const kind of HARMFUL) {
    test(`a ${kind} emit too dear ever to light is no attack on the ${target.id}; one it can light is`, () => {
      expect(decide(armed(`${kind}:emit`, { stacks: 3 }), target)).toBe(1);
      expect(decide(armed(`${kind}:emit`), target)).toBe(3);
    });
  }
}

for (const kind of HARMFUL) {
  test(`a ${kind} push or pull takes it to the hostile, packed or equipped, low on mana or not`, () => {
    for (const expression of ['push', 'pull']) for (const equipped of [true, false]) {
      expect(decide(armed(`${kind}:${expression}`, { equipped }))).toBe(3);
      expect(decide({ ...armed(`${kind}:${expression}`, { equipped }), vitals: { ...foe.vitals, mana: pool(0) } })).toBe(3);
    }
  });
}

for (const kind of ['growth', 'fortify', 'light']) {
  test(`a ${kind} push or emit only helps the hostile, so it walks on`, () => {
    expect(decide(armed(`${kind}:push`))).toBe(1);
    expect(decide(armed(`${kind}:emit`))).toBe(1);
  });
}

test('a push whose price is above its maximum mana at every range is no attack', () => {
  expect(decide({ ...armed('fire:push'), vitals: { ...foe.vitals, mana: pool(1, 1) } })).toBe(1);
});

test('a push running below the intensity it holds is priced as it runs', () => {
  // Held at 4 it would cost 32 at range 1; running at 1 it costs 2.
  const self = { affinities: [{ kind: 'fire', expression: 'push', stacks: 1, intensity: 4 }], activeAffinityKey: 'fire:push', equippedAffinityIntensity: { 'fire:push': 1 } };
  expect(decide(self)).toBe(3);
});

test('a packed push it could never draw at full range is no attack; nor is any, for an actor that cannot equip', () => {
  expect(decide(armed('fire:push', { stacks: 5, equipped: false }))).toBe(1);
  const capabilities = { ...foe.capabilities, canEquip: false };
  expect(decide({ ...armed('fire:push', { equipped: false }), capabilities })).toBe(1);
  expect(decide({ ...armed('fire:push', { stacks: 5 }), capabilities })).toBe(1);
  expect(decide({ ...armed('fire:push'), capabilities })).toBe(3);
});

test('a pool that never refills counts for what is in it', () => {
  expect(decide({ ...armed('fire:push'), vitals: { ...foe.vitals, mana: pool(1, 20, 0) } })).toBe(1);
  expect(decide({ ...armed('fire:push'), vitals: { ...foe.vitals, mana: pool(2, 20, 0) } })).toBe(3);
});

for (const thinking of ['goal_oriented', 'strategy_focused']) {
  test(`holding nothing, a ${thinking} attacker that explores sets out for the exit too`, () => {
    expect(decide({}, foe, ['exploring', 'attacking', thinking])).toBe(1);
    expect(decide(armed('fire:push'), foe, ['exploring', 'attacking', thinking])).toBe(3);
  });
  test(`holding nothing, a ${thinking} attacker does not wait beside a hostile`, () => {
    expect(decide({}, foe, ['attacking', thinking])).toBe(1);
  });
}

// ## TODO: Test Permutations
// - a pickup's own charge that pays for the cast, or is spent and does not refill
// - a hostile it only remembers
