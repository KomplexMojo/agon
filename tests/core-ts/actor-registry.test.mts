import { describe, expect, test } from 'vitest';
import { copyJsonState, createActorRegistry } from '../../packages/core-ts/src/state/actor-registry.ts';
import type { ActorRecord, ActorRegistrySnapshot } from '../../packages/core-ts/src/state/actor-types.ts';

function actor(id: string, x = 1, blocking = true): ActorRecord {
  return {
    id, alignment: 'dungeon', position: { x, y: 1 }, lifecycle: 'alive',
    defeatVital: 'durability', vitals: { durability: { current: 3, max: 3, regen: 0 } },
    capabilities: { canMove: false, canCast: true, canEquip: false, canTake: false,
      canExit: false, blocksMovement: blocking, blocksSight: false },
    motivations: ['stationary'], affinities: [{ kind: 'fire', expression: 'emit', stacks: 2 }],
    activeAffinityKey: 'fire:emit', holdings: [],
  };
}
function world(actors: ActorRecord[] = []): ActorRegistrySnapshot {
  return { dimensions: { width: 4, height: 3 },
    terrain: ['wall', 'wall', 'wall', 'wall', 'wall', 'spawn', 'exit', 'wall', 'wall', 'floor', 'floor', 'wall'], actors };
}

describe('actor registry', () => {
  test('stable string identity includes prototype-like IDs and ignores insertion order', () => {
    const records = [actor('z', 2), actor('__proto__')];
    const a = createActorRegistry(world(records));
    const b = createActorRegistry(world([...records].reverse()));
    expect(a.getActor('__proto__')?.id).toBe('__proto__');
    expect(a.getActor('missing')).toBeNull();
    expect(a.snapshot()).toEqual(b.snapshot());
    expect(a.snapshot().actors.map(entry => entry.id)).toEqual(['__proto__', 'z']);
  });
  test('one blocker can share a cell with multiple nonblockers', () => {
    const registry = createActorRegistry(world([actor('occupant'), actor('field', 1, false), actor('loot', 1, false)]));
    expect(registry.getActorsAt({ x: 1, y: 1 }).map(a => a.id)).toEqual(['field', 'loot', 'occupant']);
    expect(registry.isMovementBlocked({ x: 1, y: 1 })).toBe(true);
    expect(() => createActorRegistry(world([actor('a'), actor('b')]))).toThrow(/blocking occupancy/);
  });
  test('sight and movement capabilities are independent of alignment or label', () => {
    const screen = actor('screen', 1, false); screen.capabilities.blocksSight = true;
    const registry = createActorRegistry(world([screen]));
    expect(registry.isMovementBlocked(screen.position)).toBe(false);
    expect(registry.isSightBlocked(screen.position)).toBe(true);
    expect(registry.isMovementBlocked({ x: 2, y: 1 })).toBe(false);
    expect(registry.isSightBlocked({ x: 2, y: 1 })).toBe(false);
  });
  test('defeated actors remain discoverable but defeated/exited actors never block', () => {
    const defeated = actor('defeated'); defeated.lifecycle = 'defeated'; defeated.vitals.durability!.current = 0;
    const exited = actor('exited'); exited.lifecycle = 'exited';
    defeated.capabilities.blocksSight = exited.capabilities.blocksSight = true;
    const registry = createActorRegistry(world([defeated, exited]));
    expect(registry.getActorsAt(defeated.position).map(a => a.id)).toEqual(['defeated']);
    expect(registry.isMovementBlocked(defeated.position)).toBe(false);
    expect(registry.isSightBlocked(defeated.position)).toBe(false);
    expect(registry.getActor('exited')?.lifecycle).toBe('exited');
  });
  test('input, query and snapshot mutations cannot alter owned state; JSON restores exactly', () => {
    const input = world([actor('a')]);
    const registry = createActorRegistry(input);
    const baseline = registry.snapshot();
    input.actors[0].affinities[0].stacks = 90; input.terrain[5] = 'wall';
    registry.getActor('a')!.position.x = 2;
    registry.getActorsAt({ x: 1, y: 1 })[0].capabilities.blocksMovement = false;
    const copy = registry.snapshot(); copy.actors[0].holdings.push({
      id: 'loot', kind: 'affinity', affinity: 'fire', expression: 'emit', claimedBy: null,
    });
    expect(registry.snapshot()).toEqual(baseline);
    expect(createActorRegistry(JSON.parse(JSON.stringify(baseline))).snapshot()).toEqual(baseline);
  });
  test.each([{ x: -1, y: 1 }, { x: 4, y: 1 }, { x: 1.5, y: 1 }, { x: NaN, y: 1 }, { x: 0, y: 0 }])(
    'walls and invalid positions block both movement and sight: %j', (point) => {
      const registry = createActorRegistry(world());
      expect(registry.isMovementBlocked(point)).toBe(true);
      expect(registry.isSightBlocked(point)).toBe(true);
      expect(registry.getActorsAt(point)).toEqual([]);
    },
  );
  test('rejects malformed identity and geometry rather than silently dropping actors', () => {
    expect(() => createActorRegistry(world([actor('a'), actor('a', 2)]))).toThrow(/duplicate actor id/);
    expect(() => createActorRegistry(world([actor('')]))).toThrow(/actor id/);
    expect(() => createActorRegistry(world([actor('wall', 0)]))).toThrow(/position/);
    const short = world(); short.terrain.pop();
    expect(() => createActorRegistry(short)).toThrow(/terrain/);
    const invalid = world(); invalid.dimensions.width = 0;
    expect(() => createActorRegistry(invalid)).toThrow(/dimensions/);
    const barrier = world(); (barrier.terrain as string[])[5] = 'barrier';
    expect(() => createActorRegistry(barrier)).toThrow(/terrain/);
  });
  test('movement updates common occupancy without pickup or coordinate aliases', () => {
    const mobile = actor('mobile', 1, false); mobile.capabilities.canMove = true;
    const remnant = actor('remnant', 2, false); remnant.lifecycle = 'defeated'; remnant.vitals.durability!.current = 0;
    const registry = createActorRegistry(world([mobile, remnant, actor('blocker', 2)]));
    const holdings = registry.getActor('remnant')!.holdings;
    const target = { x: 2, y: 1 };
    expect(registry.moveActor('mobile', target)).toBe(true);
    target.x = 1;
    expect(registry.getActorsAt({ x: 1, y: 1 })).toEqual([]);
    expect(registry.getActorsAt({ x: 2, y: 1 }).map(a => a.id)).toEqual(['blocker', 'mobile', 'remnant']);
    expect(registry.getActor('remnant')!.holdings).toEqual(holdings);
    expect(registry.getActor('mobile')!.position).toEqual({ x: 2, y: 1 });
    expect(createActorRegistry(registry.snapshot()).snapshot()).toEqual(registry.snapshot());
  });
  test('movement rejects illegal geometry, blockers and inactive or incapable actors atomically', () => {
    const mobile = actor('mobile'); mobile.capabilities.canMove = true;
    const registry = createActorRegistry(world([mobile, actor('blocker', 2)]));
    const before = registry.snapshot();
    for (const target of [{ x: 2, y: 1 }, { x: 1, y: 1 }, { x: 0, y: 0 },
      { x: 3, y: 2 }, { x: 1.5, y: 2 }, { x: NaN, y: 2 }]) {
      expect(registry.moveActor('mobile', target)).toBe(false);
    }
    expect(registry.moveActor('blocker', { x: 2, y: 2 })).toBe(false);
    expect(registry.moveActor('missing', { x: 2, y: 2 })).toBe(false);
    expect(registry.snapshot()).toEqual(before);
    registry.changeVital('mobile', 'durability', -3);
    expect(registry.moveActor('mobile', { x: 1, y: 2 })).toBe(false);
  });
  test('refuses presentation leakage and non-JSON state', () => {
    const extra = { ...actor('a'), category: 'hazard' };
    expect(() => createActorRegistry(world([extra]))).toThrow(/actor field/);
    const invalid = actor('a'); invalid.affinities[0].stacks = Infinity;
    expect(() => createActorRegistry(world([invalid]))).toThrow(/JSON/);
    const hidden = world(); Object.defineProperty(hidden, 'toJSON', { value: () => ({}) });
    expect(() => createActorRegistry(hidden)).toThrow(/JSON/);
    const accessor = world(); Object.defineProperty(accessor, 'actors', { get: () => { throw new Error('getter executed'); }, enumerable: true });
    expect(() => createActorRegistry(accessor)).toThrow(/JSON/);
    const cyclic = world(); (cyclic as unknown as { cycle: unknown }).cycle = cyclic;
    expect(() => createActorRegistry(cyclic)).toThrow(/JSON/);
  });
  test('persist-or-spawn hazard uses only supplied quantities', () => {
    const registry = createActorRegistry(world([actor('flame', 1, false)]));
    expect(registry.persistOrSpawnHazardAt({ x: 1, y: 1 }, {
      kind: 'water', expression: 'emit', stacks: 3, manaReserve: 4,
    })).toBe(true);
    const flame = registry.getActor('flame')!;
    expect(flame.affinities).toEqual([{ kind: 'water', expression: 'emit', stacks: 3 }]);
    expect(flame.activeAffinityKey).toBe('water:emit');
    expect(flame.vitals.mana).toEqual({ current: 4, max: 4, regen: 0 });
    expect(flame.vitals.durability).toEqual({ current: 3, max: 3, regen: 0 });
    expect(registry.persistOrSpawnHazardAt({ x: 2, y: 2 }, {
      kind: 'fire', expression: 'emit', stacks: 1, manaReserve: 2,
    })).toBe(false);
    expect(registry.getActor('hazard:2:2')).toBeNull();
    expect(registry.persistOrSpawnHazardAt({ x: 2, y: 2 }, {
      kind: 'fire', expression: 'emit', stacks: 1, manaReserve: 2,
      durability: { current: 5, max: 5, regen: 0 },
    })).toBe(true);
    const spawned = registry.getActor('hazard:2:2')!;
    expect(spawned.vitals.durability).toEqual({ current: 5, max: 5, regen: 0 });
    expect(spawned.vitals.mana).toEqual({ current: 2, max: 2, regen: 0 });
    expect(spawned.capabilities.blocksMovement).toBe(false);
    expect(registry.persistOrSpawnHazardAt({ x: 0, y: 0 }, {
      kind: 'fire', expression: 'emit', stacks: 1, manaReserve: 2,
      durability: { current: 5, max: 5, regen: 0 },
    })).toBe(false);
  });
});

// #933 (H3): an element a harness injects arrives at a tick boundary as an ordinary actor, and one
// it added can be taken off again. Core admits it exactly as the loader admits an actor.
describe('actor registry: arrivals and withdrawals', () => {
  test('an actor arrives on an open cell and is then an ordinary actor', () => {
    const registry = createActorRegistry(world([actor('a')]));
    expect(registry.addActor(actor('newcomer', 2))).toBe(true);
    expect(registry.getActor('newcomer')?.position).toEqual({ x: 2, y: 1 });
    expect(registry.isMovementBlocked({ x: 2, y: 1 })).toBe(true);
    expect(registry.snapshot().actors.map(entry => entry.id)).toEqual(['a', 'newcomer']);
    // The snapshot loads as it is, as any level would.
    expect(createActorRegistry(registry.snapshot()).snapshot()).toEqual(registry.snapshot());
  });
  test('an arrival is refused, and nothing changes, where the loader would refuse it or the cell is taken', () => {
    const registry = createActorRegistry(world([actor('a')]));
    const before = registry.snapshot();
    const wall = actor('w'); wall.position = { x: 0, y: 0 };
    const outside = actor('o'); outside.position = { x: 9, y: 9 };
    const defeated = actor('d', 2); defeated.lifecycle = 'defeated'; defeated.vitals.durability!.current = 0;
    const minion = actor('m', 2); minion.minionOf = 'a';
    const escort = actor('e', 2); escort.escortOf = 'a';
    const raised = actor('r', 2); raised.raisedBy = 'a';
    const broken = actor('b', 2); broken.vitals.durability!.current = 9;
    const unknown = { ...actor('u', 2), sparkle: true } as unknown as ActorRecord;
    for (const record of [wall, outside, actor('a', 2), actor('taken', 1, false), defeated, minion, escort, raised, broken, unknown]) {
      expect(registry.addActor(record), record.id).toBe(false);
    }
    expect(registry.snapshot()).toEqual(before);
  });
  test('the arrival is a copy: the caller cannot reach into the registry through it', () => {
    const registry = createActorRegistry(world());
    const record = actor('n', 2);
    registry.addActor(record);
    record.position.x = 1;
    expect(registry.getActor('n')?.position).toEqual({ x: 2, y: 1 });
  });
  test('a living actor is withdrawn: it leaves as one that exits does, and blocks nothing', () => {
    const registry = createActorRegistry(world([actor('a')]));
    expect(registry.withdrawActor('a')).toBe(true);
    expect(registry.getActor('a')?.lifecycle).toBe('exited');
    expect(registry.isMovementBlocked({ x: 1, y: 1 })).toBe(false);
    expect(registry.getActorsAt({ x: 1, y: 1 })).toEqual([]);
    expect(registry.withdrawActor('a')).toBe(false);
    expect(registry.withdrawActor('missing')).toBe(false);
    expect(createActorRegistry(registry.snapshot()).snapshot()).toEqual(registry.snapshot());
  });
});

describe('copyJsonState (#361)', () => {
  test('gives what a JSON round trip gives, detached at every depth', () => {
    const state = { ...actor('a'), exitDwell: undefined, position: { x: -0, y: 1 }, nested: [[1, null], { deep: ['x', false] }] };
    const copied = copyJsonState(state);
    expect(copied).toStrictEqual(JSON.parse(JSON.stringify(state)));
    expect(Object.keys(copied)).toEqual(Object.keys(JSON.parse(JSON.stringify(state))));
    copied.vitals.durability!.current = 0;
    (copied.nested[1] as { deep: unknown[] }).deep.push('y');
    expect(state.vitals.durability!.current).toBe(3);
    expect(state.nested[1]).toEqual({ deep: ['x', false] });
  });

  test('keeps an own __proto__ key, so the loader still refuses it', () => {
    const vitals = JSON.parse('{"durability":{"current":3,"max":3,"regen":0},"__proto__":{"current":1,"max":1,"regen":0}}');
    expect(Object.keys(copyJsonState(vitals))).toEqual(['durability', '__proto__']);
    expect(() => createActorRegistry(world([{ ...actor('a'), vitals }]))).toThrow();
  });
});

// ## TODO: Test Permutations
// - Equipment/holdings milestones: reject duplicate pairs, missing active keys, repeated claims.
