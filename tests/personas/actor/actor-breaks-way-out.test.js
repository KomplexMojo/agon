import { expect, test } from 'vitest';
import { createActorPersona } from '../../../packages/runtime/src/personas/actor/controller.js';
import { TickPhases } from '../../../packages/runtime/src/personas/_shared/tick-state-machine.mts';
import { createActorRegistry } from '../../../packages/core-ts/src/state/actor-registry.ts';
import { createActorTurn } from '../../../packages/core-ts/src/rules/actor-turn.ts';
import { readActorDealtCasts, readActorRegistryObservation, scopeActorRegistryObservation } from '../../../packages/core-ts/src/rules/actor-observation.ts';

// #1116 (Darren, 2026-12-24): an actor walking to the exit breaks the barrier in its way when
// barriers shut every route and it holds a cast that harms one. It used to wait there for ever.
const HARMFUL = ['fire', 'water', 'earth', 'wind', 'decay', 'corrode', 'dark'];
const RESTORING = ['growth', 'fortify', 'light'];
const WALKERS = [['exploring'], ['stealthy'], ['friendly'], ['attacking'], ['exploring', 'attacking'], ['exploring', 'defending']];
const CORRIDOR = ['########', 'E......#', '########'];
const TWO_WAYS = ['########', 'E......#', '#.####.#', '#......#', '########'];
const pool = (current, max = 20) => ({ current, max, regen: 0 });

const record = (id, alignment, x, y, overrides = {}) => ({ id, alignment, lifecycle: 'alive', position: { x, y }, defeatVital: 'health',
  vitals: { health: pool(20), mana: pool(20), stamina: pool(20), durability: pool(20) },
  capabilities: { canMove: true, canCast: true, canEquip: true, canTake: true, canExit: true, blocksMovement: true, blocksSight: false },
  motivations: ['stationary'], affinities: [], activeAffinityKey: null, holdings: [], ...overrides });
const barrier = (x, y, overrides = {}) => record(`barrier_${x}_${y}`, 'dungeon', x, y, { defeatVital: 'durability', motivations: [],
  capabilities: { canMove: false, canCast: false, canEquip: false, canTake: false, canExit: false, blocksMovement: true, blocksSight: true }, ...overrides });
const walker = (motivations, key = 'earth:push', { equipped = true, x = 5, y = 1, ...overrides } = {}) => {
  const [kind, expression] = key.split(':');
  return record('delver', 'external', x, y, { motivations, affinities: [{ kind, expression, stacks: 1 }], activeAffinityKey: equipped ? key : null, ...overrides });
};

function decide(tiles, self, others, extra = {}) {
  const registry = createActorRegistry({ dimensions: { width: tiles[0].length, height: tiles.length },
    terrain: tiles.flatMap((row) => [...row].map((cell) => (cell === '#' ? 'wall' : cell === 'E' ? 'exit' : 'floor'))), actors: [self, ...others] });
  const payload = { actorId: self.id, observation: scopeActorRegistryObservation(readActorRegistryObservation(registry, 1), self.id),
    baseTiles: tiles, exitApproach: { x: 1, y: 1 }, initialState: { actors: [self, ...others] }, ...extra };
  const persona = createActorPersona({ clock: () => 'fixed' });
  persona.advance({ phase: TickPhases.OBSERVE, event: 'observe', payload, tick: 1 });
  persona.advance({ phase: TickPhases.DECIDE, event: 'decide', payload, tick: 1 });
  return persona.advance({ phase: TickPhases.DECIDE, event: 'propose', payload, tick: 1 }).actions[0];
}
const breaks = (x, y) => ({ kind: 'cast_affinity', params: { targetId: `barrier_${x}_${y}` } });

for (const motivations of WALKERS) {
  test(`${motivations.join('+')} breaks the barrier that shuts the only way out`, () => {
    expect(decide(CORRIDOR, walker(motivations), [barrier(4, 1)])).toMatchObject(breaks(4, 1));
  });
}
for (const kind of [...HARMFUL.flatMap((k) => [`${k}:push`, `${k}:pull`]), ...RESTORING.map((k) => `${k}:pull`)]) {
  test(`${kind} is a cast that breaks one`, () => {
    // Short of every pool, so a restoring pull has something to fill (#1100).
    const short = { health: pool(19), mana: pool(19), stamina: pool(20), durability: pool(19) };
    expect(decide(CORRIDOR, walker(['exploring'], kind, { vitals: short }), [barrier(4, 1)])).toMatchObject(breaks(4, 1));
  });
}
for (const kind of RESTORING) {
  test(`a ${kind} push is not, so it waits`, () => {
    expect(decide(CORRIDOR, walker(['exploring'], `${kind}:push`), [barrier(4, 1)]).kind).toBe('wait');
  });
}

test('it walks up to the barrier first', () => {
  expect(decide(CORRIDOR, walker(['exploring'], 'earth:push', { x: 6 }), [barrier(4, 1)])).toMatchObject({ kind: 'move', params: { target: { x: 5, y: 1 } } });
});

test('one barrier behind another: it starts on the near one', () => {
  expect(decide(CORRIDOR, walker(['exploring']), [barrier(3, 1), barrier(4, 1)])).toMatchObject(breaks(4, 1));
});

test('a way round is walked, not broken through', () => {
  expect(decide(TWO_WAYS, walker(['exploring'], 'earth:push', { x: 6 }), [barrier(5, 1)]).kind).toBe('move');
});

test('while someone who can move holds the other way, the barrier is left alone', () => {
  const holder = record('ally', 'external', 1, 2);
  for (const x of [5, 6]) {
    expect(decide(TWO_WAYS, walker(['exploring'], 'earth:push', { x }), [barrier(4, 1), holder]).kind).not.toBe('cast_affinity');
  }
});

test('a weapon in the pack is drawn for it', () => {
  expect(decide(CORRIDOR, walker(['exploring'], 'earth:push', { equipped: false }), [barrier(4, 1)]))
    .toMatchObject({ kind: 'equip_affinity', params: { affinityKey: 'earth:push' } });
});

test('without the mana it waits for it', () => {
  const self = walker(['exploring']);
  self.vitals.mana = pool(1);
  expect(decide(CORRIDOR, self, [barrier(4, 1)], { simConfig: { actionCosts: { castManaBase: { 'earth:push': 2 } } } }).kind).toBe('wait');
});

test('a cast it saw take nothing from the barrier is not repeated', () => {
  const dealtCasts = [{ tick: 0, targetId: 'barrier_4_1', kind: 'earth', expression: 'push', harmed: false, took: false }];
  expect(decide(CORRIDOR, walker(['exploring']), [barrier(4, 1)], { dealtCasts }).kind).toBe('wait');
});

test('a barrier a foe raised is broken too; one its own side raised is not', () => {
  expect(decide(CORRIDOR, walker(['exploring']), [barrier(4, 1, { raisedBy: 'foe' })])).toMatchObject(breaks(4, 1));
  for (const motivations of WALKERS) {
    expect(decide(CORRIDOR, walker(motivations), [barrier(4, 1, { raisedBy: 'ally', alignment: 'external' })]).kind).not.toBe('cast_affinity');
  }
});

test('an actor that cannot leave by the exit breaks nothing', () => {
  const self = walker(['exploring']);
  self.capabilities.canExit = false;
  expect(decide(CORRIDOR, self, [barrier(4, 1)]).kind).toBe('wait');
});

/** Plays one walker through real core turns; returns how it ended and what it struck. */
function play(tiles, exit, actors, { turns = 40 } = {}) {
  const castManaBase = Object.fromEntries([...HARMFUL, ...RESTORING].flatMap((kind) => [[`${kind}:push`, 2], [`${kind}:pull`, 2]]));
  const costs = { castManaBase, movementStamina: Object.fromEntries(actors.map(({ id }) => [id, 1])) };
  const registry = createActorRegistry({ dimensions: { width: tiles[0].length, height: tiles.length },
    terrain: tiles.flatMap((row) => [...row].map((cell) => (cell === '#' ? 'wall' : cell === 'E' ? 'exit' : 'floor'))), actors });
  const persona = createActorPersona({ clock: () => 'fixed' });
  const struck = [];
  let last = null;
  for (let tick = 0; tick < turns && registry.getActor('delver').lifecycle === 'alive'; tick += 1) {
    const payload = { actorId: 'delver', observation: scopeActorRegistryObservation(readActorRegistryObservation(registry, tick), 'delver'), baseTiles: tiles,
      exitApproach: exit, initialState: { actors }, simConfig: { actionCosts: costs }, dealtCasts: readActorDealtCasts(last, 'delver') };
    persona.advance({ phase: TickPhases.OBSERVE, event: 'observe', payload, tick });
    persona.advance({ phase: TickPhases.DECIDE, event: 'decide', payload, tick });
    const [action] = persona.advance({ phase: TickPhases.DECIDE, event: 'propose', payload, tick }).actions;
    persona.advance({ phase: TickPhases.DECIDE, event: 'cooldown', payload, tick });
    if (action.kind === 'cast_affinity') struck.push(action.params.targetId);
    const turn = createActorTurn(registry, tick, costs);
    turn.apply({ actorId: 'delver', tick, kind: action.kind, ...(action.kind === 'wait' ? {} : { params: action.params }) });
    turn.closeActions(); turn.resolveFields(); turn.regenerate(); turn.resolveExits();
    last = turn.snapshot();
  }
  return { end: registry.getActor('delver').lifecycle, struck: [...new Set(struck)] };
}
const strong = (x, y, motivations = ['exploring']) => walker(motivations, 'earth:pull', { x, y,
  vitals: { health: pool(20), mana: { current: 20, max: 20, regen: 2 }, stamina: { current: 40, max: 40, regen: 4 }, durability: pool(20) } });

test('in a notch between two barriers it breaks one and leaves', () => {
  const tiles = ['#######', '###...#', 'E....##', '#######'];
  expect(play(tiles, { x: 1, y: 2 }, [strong(5, 1), barrier(3, 2), barrier(4, 1)]).end).toBe('exited');
});

test('a diagonal line of barriers across a room is broken through', () => {
  const tiles = ['#######', 'E.....#', '#.....#', '#.....#', '#######'];
  expect(play(tiles, { x: 1, y: 1 }, [strong(5, 3), barrier(4, 1), barrier(3, 2), barrier(2, 3)]).end).toBe('exited');
});

test('a barrier on the last tile before the exit is broken', () => {
  expect(play(CORRIDOR, { x: 1, y: 1 }, [strong(5, 1), barrier(1, 1)])).toEqual({ end: 'exited', struck: ['barrier_1_1'] });
});

test('a barrier that fell, with someone standing in its gap, no longer shuts the way', () => {
  const tiles = ['#####', 'E...#', '#...#', '#####'];
  const fallen = barrier(2, 1, { lifecycle: 'defeated' });
  fallen.vitals.durability = pool(0);
  const self = walker(['exploring'], 'earth:push', { x: 3, y: 1 });
  expect(decide(tiles, self, [fallen, record('ally', 'external', 2, 1), barrier(2, 2)]).kind).toBe('wait');
});

test('a barrier the level was built with is not taken to stand where someone it sees stands (#1104)', () => {
  // Two ways of one length: a barrier it sees shuts one and an ally holds the other. It never saw the
  // barrier that stood where the ally is, nor saw it fall, so it waits for the ally to move on.
  const tiles = ['#####', '#...#', '#.#.#', '#...E', '#####'];
  const self = walker(['exploring'], 'earth:push', { x: 1, y: 1 });
  const beside = barrier(2, 1);
  const holder = record('ally', 'external', 1, 2);
  const at = { exitApproach: { x: 3, y: 3 }, initialState: { actors: [self, beside, barrier(1, 2)] } };
  expect(decide(tiles, self, [beside, holder], at).kind).toBe('wait');
});

test('a barrier is broken where the only gap is past the corner of a raised one (#1147)', () => {
  const tiles = ['###E#', '#...#', '#...#', '#...#', '#####'];
  const raised = barrier(2, 1, { raisedBy: 'w' });
  const self = walker(['exploring'], 'corrode:push', { x: 2, y: 2 });
  const actors = [self, barrier(3, 2), raised];
  const kinds = [[1, 1, 1, 1, 1], [1, 0, 2, 0, 1], [1, 0, 1, 1, 1], [1, 0, 0, 0, 1], [1, 1, 1, 1, 1]];
  const observation = { actors, tiles: { baseTiles: tiles, kinds }, exit: { x: 3, y: 1 } };
  expect(decide(tiles, self, actors.slice(1), { observation, exitApproach: { x: 3, y: 1 } })).toMatchObject(breaks(3, 2));
});

// ## TODO: Test Permutations
// - a barrier beside the way that shuts nothing is left alone
// - a trap on the way is walked over, not attacked
