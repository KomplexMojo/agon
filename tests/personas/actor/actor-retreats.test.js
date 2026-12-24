import { expect, test } from 'vitest';
import { createActorPersona } from '../../../packages/runtime/src/personas/actor/controller.js';
import { TickPhases } from '../../../packages/runtime/src/personas/_shared/tick-state-machine.mts';
import { createActorRegistry } from '../../../packages/core-ts/src/state/actor-registry.ts';
import { createActorTurn } from '../../../packages/core-ts/src/rules/actor-turn.ts';
import { readActorDealtCasts, readActorReceivedHits, readActorRegistryObservation, scopeActorRegistryObservation } from '../../../packages/core-ts/src/rules/actor-observation.ts';

// #1119 (Darren, 2026-12-24): at a quarter of its health or less, an actor that fights and can leave
// goes for the exit instead; one that cannot steps away and rests. Cornered, it fights: it never paces.
const TILES = ['##########', 'E........#', '#........#', '#........#', '##########'];
const pool = (current, max = 20, regen = 1) => ({ current, max, regen });
const record = (id, alignment, x, y, { health = 20, regen = 1, ...overrides } = {}) => ({ id, alignment, lifecycle: 'alive', position: { x, y },
  defeatVital: 'health', vitals: { health: pool(health, 20, regen), mana: pool(20), stamina: pool(20), durability: pool(20) },
  capabilities: { canMove: true, canCast: true, canEquip: true, canTake: true, canExit: alignment === 'external', blocksMovement: true, blocksSight: false },
  motivations: ['attacking'], affinities: [{ kind: 'fire', expression: 'push', stacks: 1 }], activeAffinityKey: 'fire:push', holdings: [], ...overrides });
const delver = (x, y, overrides) => record('self', 'external', x, y, { health: 5, ...overrides });
const warden = (x, y, overrides) => record('self', 'dungeon', x, y, { health: 5, ...overrides });
const foeOf = (self, x, y, overrides) => record('foe', self.alignment === 'dungeon' ? 'external' : 'dungeon', x, y, { motivations: ['stationary'], ...overrides });

/** Several turns of one persona: `turns` lists the self record and the others it may see, per turn. */
function play(turns, extra = {}, tiles = TILES) {
  const persona = createActorPersona({ clock: () => 'fixed' });
  return turns.map(([self, ...others], tick) => {
    const registry = createActorRegistry({ dimensions: { width: tiles[0].length, height: tiles.length },
      terrain: tiles.flatMap((row) => [...row].map((cell) => (cell === '#' ? 'wall' : cell === 'E' ? 'exit' : 'floor'))), actors: [self, ...others] });
    const payload = { actorId: 'self', observation: scopeActorRegistryObservation(readActorRegistryObservation(registry, tick), 'self'),
      baseTiles: tiles, exitApproach: { x: 1, y: 1 }, initialState: { actors: [self, ...others] },
      simConfig: { layout: { data: { rooms: [{ x: 1, y: 1, width: 8, height: 3 }] } } }, ...extra };
    persona.advance({ phase: TickPhases.OBSERVE, event: 'observe', payload, tick });
    persona.advance({ phase: TickPhases.DECIDE, event: 'decide', payload, tick });
    const [action] = persona.advance({ phase: TickPhases.DECIDE, event: 'propose', payload, tick }).actions;
    persona.advance({ phase: TickPhases.DECIDE, event: 'cooldown', payload, tick });
    return { action, view: persona.view() };
  });
}
const act = (self, ...others) => play([[self, ...others]])[0].action;

for (const motivations of [['attacking'], ['exploring', 'attacking'], ['exploring', 'defending'], ['patrolling', 'attacking'], ['attacking', 'goal_oriented'], ['attacking', 'strategy_focused']]) {
  test(`a badly hurt delver leaves the fight for the exit: ${motivations.join('+')}`, () => {
    const self = delver(4, 1, { motivations });
    expect(act(self, foeOf(self, 5, 1))).toMatchObject({ kind: 'move', params: { target: { x: 3 } } });
  });
  test(`above a quarter it fights: ${motivations.join('+')}`, () => {
    const self = delver(4, 1, { motivations, health: 6 });
    expect(act(self, foeOf(self, 5, 1)).kind).toBe('cast_affinity');
  });
}

test('with the foe between it and the exit, it fights', () => {
  const self = delver(5, 1);
  const corridor = ['##########', 'E........#', '##########'];
  expect(play([[self, foeOf(self, 4, 1)]], {}, corridor)[0].action.kind).toBe('cast_affinity');
});

test('it walks past a foe beside the way, which gains nothing for the foe', () => {
  const self = delver(5, 2);
  expect(act(self, foeOf(self, 5, 3))).toMatchObject({ kind: 'move', params: { target: { x: 4 } } });
});

for (const motivations of [['attacking'], ['patrolling', 'attacking'], ['patrolling', 'defending'], ['attacking', 'goal_oriented']]) {
  const label = motivations.join('+');
  test(`a badly hurt warden steps away, then rests out of sight until half healed: ${label}`, () => {
    const at = (x, health) => warden(x, 2, { motivations, health });
    const first = act(at(5, 5), foeOf(at(5, 5), 4, 2));
    expect(first).toMatchObject({ kind: 'move', params: { target: { x: 6 } } });
    const hidden = foeOf(at(5, 5), 2, 2);
    const seen = play([[at(4, 5), foeOf(at(4, 5), 3, 2)], [at(5, 6), hidden], [at(5, 9), hidden], [at(5, 10), hidden]]);
    expect(seen.slice(1, 3).map(({ action }) => action.kind)).toEqual(['wait', 'wait']);
    expect(seen[2].view.context.retreats.self.dangers).toEqual({ foe: { x: 3, y: 2 } });
    expect(seen[3].view.context.retreats).toBeUndefined();
  });
}

test('a cornered warden fights', () => {
  const self = warden(1, 3);
  expect(act(self, foeOf(self, 2, 3)).kind).toBe('cast_affinity');
});

test('a warden that does not regenerate has nothing to rest for, so it fights', () => {
  const self = warden(5, 2, { regen: 0 });
  expect(act(self, foeOf(self, 4, 2)).kind).toBe('cast_affinity');
});

test('a guard that holds its position stays and fights', () => {
  for (const motivations of [['defending'], ['stationary', 'defending']]) {
    const self = warden(5, 2, { motivations });
    expect(act(self, foeOf(self, 4, 2)).kind).toBe('cast_affinity');
  }
});

test('struck by someone it cannot see, a resting warden moves on', () => {
  const at = (x) => warden(x, 2);
  const persona = play([[at(4), foeOf(at(4), 3, 2)], [at(5), foeOf(at(5), 2, 2)]],
    { receivedHits: [{ tick: 0, sourceId: null, event: 'cast', kind: 'decay', expression: 'push' }] });
  expect(persona[1].action).toMatchObject({ kind: 'move', params: { target: { x: 6 } } });
});

test('shot twice in a corner from out of sight, it goes back to the fight and stays with it', () => {
  const at = (x, y) => warden(x, y, { motivations: ['patrolling', 'attacking'] });
  const hits = { receivedHits: [{ tick: 0, sourceId: null, event: 'cast', kind: 'decay', expression: 'push' }] };
  const seen = play([[at(7, 3), foeOf(at(7, 3), 6, 3)], [at(8, 3), foeOf(at(8, 3), 6, 3)], [at(8, 3), foeOf(at(8, 3), 6, 3)], [at(7, 3), foeOf(at(7, 3), 6, 3)]], hits);
  expect(seen.map(({ action }) => action.kind)).toEqual(['move', 'wait', 'move', 'cast_affinity']);
});

test('without the stamina to step it fights', () => {
  const self = warden(5, 2);
  self.vitals.stamina = pool(0);
  const [{ action }] = play([[self, foeOf(self, 4, 2)]], { simConfig: { actionCosts: { movementStamina: { self: 1 } } } });
  expect(action.kind).toBe('cast_affinity');
});

test('an order comes first', () => {
  const self = delver(4, 1, { motivations: ['attacking', 'goal_oriented'] });
  const foe = foeOf(self, 5, 1);
  const [{ action }] = play([[self, foe]], { initialState: { actors: [self, foe], strategies: { self: { goals: [{ kind: 'defeat', target: 'foe' }] } } } });
  expect(action.kind).toBe('cast_affinity');
});

test('a trap does not chase anyone, so nobody flees one', () => {
  const self = warden(5, 2);
  const trap = foeOf(self, 4, 2, { motivations: [], capabilities: { canMove: false, canCast: true, canEquip: false, canTake: false, canExit: false, blocksMovement: false, blocksSight: false } });
  expect(act(self, trap).kind).toBe('cast_affinity');
});

test('a field that harms it is not someone shooting at it', () => {
  const at = (x, y) => warden(x, y);
  const hits = { receivedHits: [{ tick: 0, sourceId: null, event: 'field', kind: 'decay', expression: 'emit' }] };
  const seen = play([[at(7, 3), foeOf(at(7, 3), 6, 3)], ...[1, 2, 3].map(() => [at(8, 3), foeOf(at(8, 3), 6, 3)])], hits);
  expect(seen.slice(1).map(({ action }) => action.kind)).toEqual(['wait', 'wait', 'wait']);
});

/** The persona's own moves through real core turns; `foes` act by script. Returns the cells it stood on, turn by turn. */
function run(tiles, self, foes, { turns = 24, script = {} } = {}) {
  const actors = [self, ...foes];
  const costs = { castManaBase: Object.fromEntries(['fire', 'decay', 'light'].flatMap((k) => ['push', 'pull', 'emit', 'draw'].map((e) => [`${k}:${e}`, 1]))),
    movementStamina: Object.fromEntries(actors.map(({ id }) => [id, 1])) };
  const registry = createActorRegistry({ dimensions: { width: tiles[0].length, height: tiles.length },
    terrain: tiles.flatMap((row) => [...row].map((cell) => (cell === '#' ? 'wall' : cell === 'E' ? 'exit' : 'floor'))), actors });
  const persona = createActorPersona({ clock: () => 'fixed' });
  const trail = [];
  const kinds = [];
  let last = null;
  for (let tick = 0; tick < turns && registry.getActor('self').lifecycle === 'alive'; tick += 1) {
    const observation = scopeActorRegistryObservation(readActorRegistryObservation(registry, tick), 'self');
    const payload = { actorId: 'self', observation, baseTiles: tiles, exitApproach: { x: 1, y: 1 }, initialState: { actors },
      simConfig: { actionCosts: costs }, dealtCasts: readActorDealtCasts(last, 'self'), receivedHits: readActorReceivedHits(last, 'self', observation) };
    persona.advance({ phase: TickPhases.OBSERVE, event: 'observe', payload, tick });
    persona.advance({ phase: TickPhases.DECIDE, event: 'decide', payload, tick });
    const [action] = persona.advance({ phase: TickPhases.DECIDE, event: 'propose', payload, tick }).actions;
    persona.advance({ phase: TickPhases.DECIDE, event: 'cooldown', payload, tick });
    const turn = createActorTurn(registry, tick, costs);
    for (const foe of foes) { const act = script[foe.id]?.(tick); if (act) turn.apply({ actorId: foe.id, tick, ...act }); }
    turn.apply({ actorId: 'self', tick, kind: action.kind, ...(action.kind === 'wait' ? {} : { params: action.params }) });
    turn.closeActions(); turn.resolveFields(); turn.regenerate(); turn.resolveExits();
    last = turn.snapshot();
    kinds.push(action.kind);
    trail.push(`${registry.getActor('self').position.x}`);
  }
  return { trail, kinds, end: registry.getActor('self').lifecycle };
}
/** Whether it ever went back and forth between two cells for four moves. */
const paces = (trail) => trail.some((cell, index) => index >= 4 && cell === trail[index - 2] && cell === trail[index - 4]
  && trail[index - 1] === trail[index - 3] && cell !== trail[index - 1]);
const HALL = ['########', '#......#', '########'];
const lit = { vitals: { health: pool(4, 20), mana: pool(60, 60, 9), stamina: pool(20), durability: pool(20) },
  affinities: [{ kind: 'fire', expression: 'push', stacks: 1 }, { kind: 'light', expression: 'emit', stacks: 6 }],
  equippedAffinityKeys: ['fire:push', 'light:emit'], affinitySlots: 2 };

for (const motivations of [['attacking'], ['patrolling', 'attacking'], ['attacking', 'goal_oriented']]) {
  const label = motivations.join('+');
  test(`with a foe in sight but out of reach at the end of a hall, it does not pace: ${label}`, () => {
    const self = warden(1, 1, { ...lit, motivations });
    expect(paces(run(HALL, self, [foeOf(self, 4, 1)]).trail)).toBe(false);
  });
  test(`between two foes it does not pace: ${label}`, () => {
    const self = warden(3, 1, { ...lit, motivations });
    expect(paces(run(HALL, self, [foeOf(self, 1, 1), foeOf(self, 6, 1, { id: 'foe-2' })]).trail)).toBe(false);
  });
}

test('a delver with its way out held turns on the other foe and stays with it', () => {
  const hall = ['##########', 'E........#', '##########'];
  const self = delver(4, 1, { ...lit, vitals: { health: pool(10, 60), mana: pool(400, 400, 99), stamina: pool(20), durability: pool(0) } });
  const spent = { vitals: { health: pool(20, 20, 0), mana: pool(20), stamina: pool(20), durability: pool(0) } };
  const armed = (kind) => ({ ...spent, affinities: [{ kind, expression: 'push', stacks: 1 }], activeAffinityKey: `${kind}:push` });
  const { trail, kinds } = run(hall, self, [foeOf(self, 2, 1, armed('fire')), foeOf(self, 6, 1, { id: 'foe-2', ...armed('decay') })]);
  expect(paces(trail)).toBe(false);
  expect(kinds.filter((kind) => kind === 'cast_affinity').length).toBeGreaterThan(2);
});

test('on the exit it leaves, though it had turned to fight before', () => {
  const at = (x, y) => delver(x, y, { ...lit });
  const seen = play([[at(3, 1), foeOf(at(3, 1), 1, 1)], [at(0, 1), foeOf(at(0, 1), 3, 1)]], {}, HALL.map((row, y) => (y === 1 ? `E${row.slice(1)}` : row)));
  expect(seen[0].view.context.retreats.self.stands).toBe(true);
  expect(seen[1].action.kind).toBe('wait');
});

test('shot every second turn from out of sight, it goes after the shooter', () => {
  const self = warden(5, 1);
  self.vitals.health = pool(14, 60);
  const shooter = foeOf(self, 4, 1, { affinities: [{ kind: 'decay', expression: 'push', stacks: 3 }], activeAffinityKey: 'decay:push' });
  const { kinds } = run(HALL, self, [shooter], { script: { foe: (tick) => (tick % 2 === 0 ? { kind: 'cast_affinity', params: { targetId: 'self' } } : null) } });
  expect(kinds.join(' ')).toMatch(/^move .*move.*cast_affinity/);
  // Each shot knocks it back a cell and it comes on again, so its trail repeats without it pacing.
});

test('once the only foe is down there is nothing to flee', () => {
  const at = (x) => delver(x, 1, { motivations: ['patrolling', 'defending'] });
  const fallen = foeOf(at(4), 5, 1, { lifecycle: 'defeated' });
  fallen.vitals.health = pool(0);
  const seen = play([[at(4), foeOf(at(4), 5, 1)], [at(4), fallen]]);
  expect(seen[1].view.context.retreats).toBeUndefined();
});

// ## TODO: Test Permutations
// - an escort or a minion keeps to its leader however hurt it is
// - an actor whose defeat vital is durability
