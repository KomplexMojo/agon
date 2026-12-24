import { expect, test } from 'vitest';
import { createActorPersona } from '../../../packages/runtime/src/personas/actor/controller.js';
import { TickPhases } from '../../../packages/runtime/src/personas/_shared/tick-state-machine.mts';
import { createActorRegistry } from '../../../packages/core-ts/src/state/actor-registry.ts';
import { readActorRegistryObservation, scopeActorRegistryObservation } from '../../../packages/core-ts/src/rules/actor-observation.ts';

// An actor that fights and also walks to the exit draws the weapon in its pack, or sets its range to
// the target (#830), when a hostile is in reach of it. The equip used to rank with waiting, below
// every step to the exit, so such an actor walked off past the hostile with its weapon put away.
const HARMFUL = ['fire', 'water', 'earth', 'wind', 'decay', 'corrode', 'dark'];
const RESTORING = ['growth', 'fortify', 'light'];
const baseTiles = ['#######', 'E.....#', '#######'];

const record = (id, alignment, x, affinities, motivations, overrides = {}) => ({ id, alignment, lifecycle: 'alive', position: { x, y: 1 },
  defeatVital: 'health', vitals: { health: { current: 10, max: 10, regen: 0 }, mana: { current: 50, max: 50, regen: 0 },
    stamina: { current: 20, max: 20, regen: 1 } },
  capabilities: { canMove: true, canCast: true, canEquip: true, canTake: true, canExit: true, blocksMovement: true, blocksSight: false },
  motivations, affinities, activeAffinityKey: null, holdings: [], ...overrides });

function decide(motivations, self, { hostileAt = 4, hostileHealth = 10, castManaBase, lit = false, dealtCasts } = {}) {
  const registry = createActorRegistry({ dimensions: { width: 7, height: 3 },
    terrain: baseTiles.flatMap((row) => [...row].map((cell) => (cell === '#' ? 'wall' : cell === 'E' ? 'exit' : 'floor'))),
    actors: [
      record('delver', 'external', 3, self.affinities, motivations, self.overrides),
      ...(hostileAt ? [record('warden', 'dungeon', hostileAt, [{ kind: 'growth', expression: 'emit', stacks: 1 }], ['stationary'],
        { vitals: { health: { current: hostileHealth, max: 10, regen: 0 }, mana: { current: 50, max: 50, regen: 0 } } })] : []),
      ...(lit ? [record('lamp', 'external', 5, [{ kind: 'light', expression: 'emit', stacks: 4 }], [], { activeAffinityKey: 'light:emit',
        capabilities: { canMove: false, canCast: true, canEquip: false, canTake: false, canExit: false, blocksMovement: false, blocksSight: false } })] : []),
    ] });
  const observation = scopeActorRegistryObservation(readActorRegistryObservation(registry, 0), 'delver');
  const payload = { actorId: 'delver', observation, baseTiles, exitApproach: { x: 1, y: 1 },
    ...(dealtCasts ? { dealtCasts } : {}),
    ...(castManaBase ? { simConfig: { actionCosts: { castManaBase } } } : {}) };
  const persona = createActorPersona({ clock: () => 'fixed' });
  persona.advance({ phase: TickPhases.OBSERVE, event: 'observe', payload, tick: 0 });
  persona.advance({ phase: TickPhases.DECIDE, event: 'decide', payload, tick: 0 });
  return persona.advance({ phase: TickPhases.DECIDE, event: 'propose', payload, tick: 0 }).actions[0];
}
const pack = (key) => { const [kind, expression] = key.split(':'); return { affinities: [{ kind, expression, stacks: 2 }], overrides: {} }; };

for (const motivations of [['exploring', 'attacking'], ['exploring', 'defending']]) {
  for (const kind of HARMFUL) {
    for (const expression of ['push', 'pull']) {
      test(`${motivations.join('+')} draws a packed ${kind} ${expression} on a hostile in reach`, () => {
        expect(decide(motivations, pack(`${kind}:${expression}`)))
          .toMatchObject({ kind: 'equip_affinity', params: { affinityKey: `${kind}:${expression}` } });
      });
    }
  }
  for (const kind of RESTORING) {
    test(`${motivations.join('+')} does not stop to draw a packed ${kind} push, which would heal the hostile`, () => {
      expect(decide(motivations, pack(`${kind}:push`)).kind).toBe('move');
    });
  }

  test(`${motivations.join('+')} shortens a range it cannot pay for instead of walking off`, () => {
    const self = { affinities: [{ kind: 'fire', expression: 'push', stacks: 4 }], overrides: { activeAffinityKey: 'fire:push',
      vitals: { health: { current: 10, max: 10, regen: 0 }, mana: { current: 10, max: 50, regen: 1 }, stamina: { current: 20, max: 20, regen: 1 } } } };
    expect(decide(motivations, self, { castManaBase: { 'fire:push': 2 } }))
      .toMatchObject({ kind: 'equip_affinity', params: { affinityKey: 'fire:push', stacks: 1 } });
  });
}

for (const hostileHealth of [10, 5, 1]) {
  test(`a hostile two tiles off at ${hostileHealth} of 10 health: the packed weapon that reaches it is drawn`, () => {
    for (const motivations of [['attacking'], ['exploring', 'attacking']]) {
      expect(decide(motivations, pack('fire:push'), { hostileAt: 5, hostileHealth, lit: true }))
        .toMatchObject({ kind: 'equip_affinity', params: { affinityKey: 'fire:push' } });
    }
  });
}

test('an actor that does not fight walks on with its weapon packed', () => {
  expect(decide(['exploring'], pack('fire:push')).kind).toBe('move');
});

test('with no hostile in sight the walk goes on', () => {
  expect(decide(['exploring', 'attacking'], pack('fire:push'), { hostileAt: null }).kind).toBe('move');
});

test('a weapon that reaches now is cast, not swapped', () => {
  const self = { affinities: [{ kind: 'fire', expression: 'push', stacks: 2 }, { kind: 'earth', expression: 'push', stacks: 2 }],
    overrides: { activeAffinityKey: 'fire:push' } };
  expect(decide(['exploring', 'attacking'], self).kind).toBe('cast_affinity');
});

test('a weapon it saw take nothing from this hostile stays packed', () => {
  const dealtCasts = [{ tick: 0, targetId: 'warden', kind: 'fire', expression: 'push', harmed: false, took: false }];
  expect(decide(['exploring', 'attacking'], pack('fire:push'), { dealtCasts }).kind).toBe('move');
});

// ## TODO: Test Permutations
// - a hostile one step beyond the packed weapon's reach
// - two packed weapons, only one of which reaches
