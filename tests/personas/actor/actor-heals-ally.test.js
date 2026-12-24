import { expect, test } from 'vitest';
import { createActorPersona } from '../../../packages/runtime/src/personas/actor/controller.js';
import { TickPhases } from '../../../packages/runtime/src/personas/_shared/tick-state-machine.mts';
import { createActorRegistry } from '../../../packages/core-ts/src/state/actor-registry.ts';
import { castFocusedActorAffinity } from '../../../packages/core-ts/src/rules/actor-cast.ts';
import { readActorRegistryObservation, scopeActorRegistryObservation } from '../../../packages/core-ts/src/rules/actor-observation.ts';

// #1117 (Darren, 2026-12-24): an actor with a restoring push casts it at a hurt ally in reach when it
// can pay and no attack is open. Which vital a kind restores comes from core's affinity table.
const RESTORES = { growth: 'health', fortify: 'durability', light: 'mana' };
const HARMFUL = ['fire', 'water', 'earth', 'wind', 'decay', 'corrode', 'dark'];
const TILES = ['########', 'E......#', '########'];
const pool = (current, max = 20) => ({ current, max, regen: 0 });

const record = (id, alignment, x, { motivations = ['stationary'], affinities = [], vitals = {}, ...overrides } = {}) => ({
  id, alignment, lifecycle: 'alive', position: { x, y: 1 }, defeatVital: 'health',
  vitals: { health: pool(20), mana: pool(20), stamina: pool(20), durability: pool(20), ...vitals },
  capabilities: { canMove: true, canCast: true, canEquip: true, canTake: true, canExit: true, blocksMovement: true, blocksSight: false },
  motivations, affinities, affinitySlots: 3,
  ...(affinities.length > 1 ? { equippedAffinityKeys: affinities.map((pair) => `${pair.kind}:${pair.expression}`) } : {}),
  activeAffinityKey: affinities[0] ? `${affinities[0].kind}:${affinities[0].expression}` : null, holdings: [], ...overrides });
const push = (kind, stacks = 1) => ({ kind, expression: 'push', stacks });
const lamp = record('lamp', 'external', 6, { motivations: [], affinities: [{ kind: 'light', expression: 'emit', stacks: 6 }],
  capabilities: { canMove: false, canCast: true, canEquip: false, canTake: false, canExit: false, blocksMovement: false, blocksSight: false } });

const registryOf = (actors) => createActorRegistry({ dimensions: { width: 8, height: 3 },
  terrain: TILES.flatMap((row) => [...row].map((cell) => (cell === '#' ? 'wall' : cell === 'E' ? 'exit' : 'floor'))), actors });

/** Several turns by one persona; the healer's range follows what it equips, as core would set it. */
function play(self, othersAt, ticks) {
  const persona = createActorPersona({ clock: () => 'fixed' });
  const turns = [];
  for (let tick = 0; tick < ticks; tick += 1) {
    const actors = [self, ...othersAt(tick), lamp];
    const payload = { actorId: self.id, observation: scopeActorRegistryObservation(readActorRegistryObservation(registryOf(actors), tick), self.id),
      baseTiles: TILES, exitApproach: { x: 1, y: 1 }, initialState: { actors } };
    persona.advance({ phase: TickPhases.OBSERVE, event: 'observe', payload, tick });
    persona.advance({ phase: TickPhases.DECIDE, event: 'decide', payload, tick });
    const [action] = persona.advance({ phase: TickPhases.DECIDE, event: 'propose', payload, tick }).actions;
    persona.advance({ phase: TickPhases.DECIDE, event: 'cooldown', payload, tick });
    if (action.kind === 'equip_affinity') self.equippedAffinityStacks = { [action.params.affinityKey]: action.params.stacks };
    turns.push(action);
  }
  return { turns };
}

function decide(self, others, { castManaBase, initialState = {}, command } = {}) {
  const registry = registryOf([self, ...others, lamp]);
  const payload = { actorId: self.id, observation: scopeActorRegistryObservation(readActorRegistryObservation(registry, 0), self.id),
    baseTiles: TILES, exitApproach: { x: 1, y: 1 }, initialState: { actors: [self, ...others], ...initialState },
    ...(command ? { command } : {}), ...(castManaBase ? { simConfig: { actionCosts: { castManaBase } } } : {}) };
  const persona = createActorPersona({ clock: () => 'fixed' });
  persona.advance({ phase: TickPhases.OBSERVE, event: 'observe', payload, tick: 0 });
  persona.advance({ phase: TickPhases.DECIDE, event: 'decide', payload, tick: 0 });
  return persona.advance({ phase: TickPhases.DECIDE, event: 'propose', payload, tick: 0 });
}
const act = (...args) => decide(...args).actions[0];
const healer = (kind, overrides = {}) => record('healer', 'external', 3, { motivations: ['friendly'], affinities: [push(kind)], ...overrides });
const hurt = (vital, current, overrides = {}) => record('ally', 'external', 4, { ...overrides, vitals: { [vital]: pool(current) } });
const heals = (kind, targetId = 'ally') => ({ kind: 'cast_affinity', params: { targetId, affinityKey: `${kind}:push` } });

for (const [kind, vital] of Object.entries(RESTORES)) {
  for (const motivations of [['friendly'], ['stationary'], ['exploring'], ['friendly', 'goal_oriented'], ['exploring', 'strategy_focused'], ['escorting', 'friendly', 'goal_oriented']]) {
    test(`${motivations.join('+')} casts its ${kind} push at an ally short of ${vital}`, () => {
      const initialState = { escorts: { healer: { target: 'ally', distance: 1 } } };
      expect(act(healer(kind, { motivations }), [hurt(vital, 5)], { initialState })).toMatchObject(heals(kind));
    });
  }
  test(`a ${kind} push is kept when the ally has no use for all of it`, () => {
    expect(act(healer(kind), [hurt(vital, 19)]).kind).not.toBe('cast_affinity');
  });
  test(`an ally short of something else is not given a ${kind} push`, () => {
    const other = vital === 'health' ? 'durability' : 'health';
    expect(act(healer(kind), [hurt(other, 5)]).kind).not.toBe('cast_affinity');
  });
  test(`a hurt hostile is never given a ${kind} push`, () => {
    expect(act(healer(kind), [{ ...hurt(vital, 5), alignment: 'dungeon' }]).kind).not.toBe('cast_affinity');
  });
}

test('wardens heal wardens by the same rule', () => {
  expect(act({ ...healer('growth'), alignment: 'dungeon' }, [{ ...hurt('health', 5), alignment: 'dungeon' }])).toMatchObject(heals('growth'));
});

test('the ally with the smallest share of the vital left is healed first', () => {
  const others = [record('near', 'external', 2, { vitals: { health: pool(12) } }), hurt('health', 5)];
  expect(act(healer('growth'), others)).toMatchObject(heals('growth'));
});

for (const kind of HARMFUL) {
  test(`an attack that is open comes before a heal (${kind})`, () => {
    const self = healer('growth', { motivations: ['attacking'], affinities: [push('growth'), push(kind)] });
    expect(act(self, [hurt('health', 5), record('foe', 'dungeon', 2)])).toMatchObject({ params: { targetId: 'foe', affinityKey: `${kind}:push` } });
  });
}

test('it does not cast through someone who would take the heal instead', () => {
  const others = [record('foe', 'dungeon', 4), { ...hurt('health', 5), position: { x: 5, y: 1 } }];
  expect(act(healer('growth', { affinities: [push('growth', 2)] }), others).kind).not.toBe('cast_affinity');
});

test('out of reach, or without the mana, it does not cast', () => {
  expect(act(healer('growth'), [{ ...hurt('health', 5), position: { x: 6, y: 1 } }]).kind).not.toBe('cast_affinity');
  expect(act(healer('growth', { vitals: { mana: pool(1) } }), [hurt('health', 5)], { castManaBase: { 'growth:push': 2 } }).kind)
    .not.toBe('cast_affinity');
});

test('it sets the range to the ally first, so the push does not shove it', () => {
  const self = (running, stacks = 3) => healer('growth', { affinities: [push('growth', stacks)], ...(running ? { equippedAffinityStacks: { 'growth:push': running } } : {}) });
  const at = (x) => [{ ...hurt('health', 5), position: { x, y: 1 } }];
  const equips = (stacks) => ({ kind: 'equip_affinity', params: { affinityKey: 'growth:push', stacks } });
  expect(act(self(), at(4))).toMatchObject(equips(1));
  expect(act(self(1), at(4))).toMatchObject(heals('growth'));
  expect(act(self(1), at(5))).toMatchObject(equips(2));
  expect(act(self(2), at(5))).toMatchObject(heals('growth'));
  // Only the shorter range is within its mana.
  expect(act({ ...self(), vitals: { ...self().vitals, mana: pool(2) } }, at(4), { castManaBase: { 'growth:push': 2 } })).toMatchObject(equips(1));
});

test('an ally stepping in and out is healed, not only aimed at', () => {
  const { turns } = play(healer('growth', { affinities: [push('growth', 3)] }), (tick) => [{ ...hurt('health', 5), position: { x: 4 + (tick % 2), y: 1 } }], 12);
  expect(turns.filter((action) => action.kind === 'cast_affinity').length).toBeGreaterThanOrEqual(4);
  expect(turns.some((action, index) => index > 1 && [action, turns[index - 1], turns[index - 2]].every(({ kind }) => kind === 'equip_affinity'))).toBe(false);
});

for (const [kind, vital] of Object.entries(RESTORES)) {
  const guarded = (expression, current = 5) => ({ ...hurt(vital, current), affinities: [{ kind, expression, stacks: 1 }], activeAffinityKey: `${kind}:${expression}` });
  test(`an ally whose own ${kind} push or pull cancels the heal is passed over`, () => {
    for (const expression of ['push', 'pull']) expect(act(healer(kind), [guarded(expression)]).kind).not.toBe('cast_affinity');
    const others = [guarded('push', 1), { ...hurt(vital, 9), id: 'second', position: { x: 2, y: 1 } }];
    expect(act(healer(kind), others)).toMatchObject(heals(kind, 'second'));
  });
  test(`every ${kind} heal it chooses gives the ally something, whatever the ally has equipped`, () => {
    for (const expression of ['push', 'pull', 'emit', 'draw']) {
      const ally = guarded(expression);
      const chosen = act(healer(kind), [ally]);
      if (chosen.kind !== 'cast_affinity') continue;
      const registry = registryOf([healer(kind), ally]);
      castFocusedActorAffinity(registry, 'healer', 'ally', { castManaBase: { [`${kind}:push`]: 1 } }, `${kind}:push`);
      expect(registry.getActor('ally').vitals[vital].current).toBeGreaterThan(5);
    }
  });
}

test('it does not cast across a trap, which would take the heal', () => {
  const trap = record('trap', 'dungeon', 4, { motivations: [], defeatVital: 'durability',
    capabilities: { canMove: false, canCast: true, canEquip: false, canTake: false, canExit: false, blocksMovement: false, blocksSight: false } });
  const self = healer('growth', { affinities: [push('growth', 2)] });
  expect(act(self, [trap, { ...hurt('health', 5), position: { x: 5, y: 1 } }]).kind).not.toBe('cast_affinity');
});

test('an attacker sets its heal rather than closing on a hostile out of reach', () => {
  const self = healer('growth', { motivations: ['attacking'], position: { x: 2, y: 1 }, affinities: [push('growth', 3), push('fire', 1)] });
  const others = [{ ...hurt('health', 5), position: { x: 1, y: 1 } }, record('foe', 'dungeon', 5, { vitals: { health: pool(3) } })];
  expect(act(self, others)).toMatchObject({ kind: 'equip_affinity', params: { affinityKey: 'growth:push', stacks: 1 } });
});

test('one that cannot equip heals at the range it has', () => {
  const self = healer('growth', { affinities: [push('growth', 3)] });
  self.capabilities.canEquip = false;
  expect(act(self, [hurt('health', 5)])).toMatchObject(heals('growth'));
});

test('a structure on its side is not an ally to mend', () => {
  const wall = { ...hurt('durability', 5, { motivations: [], defeatVital: 'durability' }),
    capabilities: { canMove: false, canCast: false, canEquip: false, canTake: false, canExit: false, blocksMovement: true, blocksSight: true } };
  expect(act(healer('fortify'), [wall]).kind).not.toBe('cast_affinity');
});

test('an actor someone else drives heals only on command', () => {
  for (const motivations of [['user_controlled'], ['ai_controlled']]) {
    expect(decide(healer('growth', { motivations }), [hurt('health', 5)]).actions.some((action) => action.kind === 'cast_affinity')).toBe(false);
  }
  expect(act(healer('growth', { motivations: ['user_controlled'] }), [hurt('health', 5)], { command: { kind: 'wait' } }).kind).toBe('wait');
});

test('an order comes before healing', () => {
  const self = healer('growth', { motivations: ['friendly', 'goal_oriented'] });
  const initialState = { strategies: { healer: { goals: [{ kind: 'reach', place: { x: 1, y: 1 } }] } } };
  expect(act(self, [hurt('health', 5)], { initialState }).kind).toBe('move');
});

test('it leaves a field that would defeat it before it heals', () => {
  const self = healer('growth', { affinities: [push('growth', 2)], vitals: { health: pool(6) } });
  const fire = record('foe', 'dungeon', 2, { affinities: [{ kind: 'decay', expression: 'emit', stacks: 2, intensity: 2 }] });
  expect(act(self, [{ ...hurt('health', 5), position: { x: 5, y: 1 } }, fire]).kind).toBe('move');
});

// ## TODO: Test Permutations
// - two allies equally hurt: the nearer one, then id order
// - an ally with a stronger slot of the same kind than the heal
