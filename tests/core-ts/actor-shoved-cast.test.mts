import { expect, test } from 'vitest';
import { createActorRegistry } from '../../packages/core-ts/src/state/actor-registry.ts';
import { createActorTurn, type ActorTurnSnapshot } from '../../packages/core-ts/src/rules/actor-turn.ts';
import type { ActorRecord, AffinityKind, AffinityExpression, TerrainKind } from '../../packages/core-ts/src/state/actor-types.ts';

// #1164 (Darren, 2026-12-24): a cast whose target was in reach when the turn began is not wasted
// because another's cast moved its caster first. Every kind alike.

const KINDS: AffinityKind[] = ['fire', 'water', 'earth', 'wind', 'growth', 'decay', 'corrode', 'fortify', 'light', 'dark'];
const neutral = (kind: AffinityKind) => KINDS[(KINDS.indexOf(kind) + 2) % KINDS.length];

function actor(id: string, x: number, y: number, kind: AffinityKind, expression: AffinityExpression = 'push', stacks = 2): ActorRecord {
  const vital = () => ({ current: 20, max: 40, regen: 0 });
  return { id, alignment: id === 'me' ? 'external' : 'dungeon', lifecycle: 'alive', position: { x, y }, defeatVital: 'health',
    vitals: { health: vital(), mana: { current: 100, max: 200, regen: 0 }, stamina: vital(), durability: vital() },
    capabilities: { canMove: true, canCast: true, canEquip: true, canTake: true, canExit: true, blocksMovement: true, blocksSight: false },
    motivations: [], affinities: [{ kind, expression, stacks, intensity: 1 }], activeAffinityKey: `${kind}:${expression}`, holdings: [] } as ActorRecord;
}
const costs = { castManaBase: Object.fromEntries(KINDS.flatMap(kind => [[`${kind}:pull`, 1], [`${kind}:push`, 1]])),
  movementStamina: { me: 1, foe: 1, third: 1 } };
function board(rows: string[], actors: ActorRecord[]) {
  const terrain: TerrainKind[] = rows.flatMap(row => [...row].map(cell => (cell === '#' ? 'wall' : 'floor')));
  return createActorRegistry({ dimensions: { width: rows[0].length, height: rows.length }, terrain, actors });
}
const at = (actorId: string, targetId: string) => ({ actorId, tick: 0, kind: 'cast_affinity' as const, params: { targetId } });
const castOf = (turn: { snapshot(): ActorTurnSnapshot }, id: string) => turn.snapshot().casts?.find(cast => cast.sourceId === id);

// As in sweep-duel-water-fire: `foe` pushes `me` down a diagonal, and the wall then cuts the line back.
const CORNER = ['.....', '.....', '...#.', '.....'];
const corner = (mine: AffinityKind, theirs = neutral(mine)) =>
  board(CORNER, [actor('foe', 1, 1, theirs), actor('me', 2, 2, mine)]);

for (const kind of KINDS) {
  test(`a ${kind} caster shoved behind a corner still strikes its target`, () => {
    const registry = corner(kind);
    const turn = createActorTurn(registry, 0, costs);
    expect(turn.apply(at('foe', 'me'))).toBe(true);
    expect(registry.getActor('me')!.position).toEqual({ x: 3, y: 3 });
    const before = registry.getActor('foe')!.vitals;
    expect(turn.apply(at('me', 'foe'))).toBe(true);
    expect(castOf(turn, 'me')).toMatchObject({ targetId: 'foe', path: [{ x: 1, y: 1 }] });
    expect(registry.getActor('foe')!.vitals).not.toEqual(before);
    // Its own push still carries the target away from where the cast left.
    expect(registry.getActor('foe')!.position).toEqual({ x: 0, y: 0 });
  });

  test(`a ${kind} caster shoved out of its own range still strikes its target`, () => {
    const registry = board(['......'], [actor('foe', 1, 0, neutral(kind), 'push', 3), actor('me', 2, 0, kind, 'push', 1)]);
    const turn = createActorTurn(registry, 0, costs);
    expect(turn.apply(at('foe', 'me'))).toBe(true);
    expect(registry.getActor('me')!.position.x).toBeGreaterThan(2);
    expect(turn.apply(at('me', 'foe'))).toBe(true);
    expect(castOf(turn, 'me')?.targetId).toBe('foe');
  });
}

test('a cast aimed at the tile lands the same way', () => {
  const registry = corner('fire');
  const turn = createActorTurn(registry, 0, costs);
  turn.apply(at('foe', 'me'));
  expect(turn.apply({ actorId: 'me', tick: 0, kind: 'cast_affinity', params: { target: { x: 1, y: 1 } } })).toBe(true);
  expect(castOf(turn, 'me')?.targetId).toBe('foe');
});

test('a caster pulled closer casts from where it now stands', () => {
  const registry = board(['.....'], [actor('foe', 0, 0, 'earth', 'pull', 3), actor('me', 2, 0, 'fire', 'push', 1)]);
  const turn = createActorTurn(registry, 0, costs);
  expect(turn.apply(at('foe', 'me'))).toBe(true);
  expect(registry.getActor('me')!.position).toEqual({ x: 1, y: 0 });
  expect(turn.apply(at('me', 'foe'))).toBe(true);
  expect(castOf(turn, 'me')?.path).toEqual([{ x: 0, y: 0 }]);
});

test('a target that got out of reach by itself is still out of reach', () => {
  const registry = board(['.......', '.......'], [actor('foe', 3, 0, 'wind'), actor('me', 2, 0, 'fire', 'push', 1), actor('third', 2, 1, 'earth', 'push', 3)]);
  const turn = createActorTurn(registry, 0, costs);
  expect(turn.apply({ actorId: 'foe', tick: 0, kind: 'move', params: { target: { x: 4, y: 0 } } })).toBe(true);
  expect(turn.apply(at('third', 'me'))).toBe(true);
  expect(turn.apply(at('me', 'foe'))).toBe(false);
  expect(turn.lastRejection()).toBe('TargetOutOfRange');
});

test('a caster nobody moved still casts from where it stands, wall and all', () => {
  const registry = board(CORNER, [actor('foe', 1, 1, 'earth'), actor('me', 3, 3, 'fire')]);
  const turn = createActorTurn(registry, 0, costs);
  expect(turn.apply(at('me', 'foe'))).toBe(true);
  expect(castOf(turn, 'me')?.targetId).toBeUndefined();
});

test('a caster downed by the shove still loses its cast (#165)', () => {
  const registry = corner('fire', 'decay');
  registry.changeVital('me', 'health', -19);
  const turn = createActorTurn(registry, 0, costs);
  expect(turn.apply(at('foe', 'me'))).toBe(true);
  expect(registry.getActor('me')!.lifecycle).toBe('defeated');
  expect(turn.apply(at('me', 'foe'))).toBe(false);
  expect(turn.lastRejection()).toBe('WrongActor');
});

test('a turn saved after the shove keeps the cast, and the next turn forgets the shove', () => {
  const registry = corner('fire');
  const turn = createActorTurn(registry, 0, costs);
  turn.apply(at('foe', 'me'));
  const resumed = createActorTurn(registry, 0, costs, turn.snapshot());
  expect(resumed.apply(at('me', 'foe'))).toBe(true);
  expect(castOf(resumed, 'me')?.targetId).toBe('foe');

  const other = corner('fire');
  createActorTurn(other, 0, costs).apply(at('foe', 'me'));
  const next = createActorTurn(other, 1, costs);
  expect(next.apply({ ...at('me', 'foe'), tick: 1 })).toBe(true);
  expect(castOf(next, 'me')?.targetId).toBeUndefined();
});

test('a tile cast keeps the line it was aimed along: past the target, or at the tile its caster is shoved onto', () => {
  // `foe` pushes `me` out of range of the tile behind `foe`.
  const past = board(['......'], [actor('foe', 1, 0, 'earth', 'push', 3), actor('me', 2, 0, 'fire')]);
  const turn = createActorTurn(past, 0, costs);
  turn.apply(at('foe', 'me'));
  expect(turn.apply({ actorId: 'me', tick: 0, kind: 'cast_affinity', params: { target: { x: 0, y: 0 } } })).toBe(true);
  expect(castOf(turn, 'me')).toMatchObject({ targetId: 'foe', from: { x: 2, y: 0 } });

  const onto = board(['......'], [actor('foe', 1, 0, 'earth', 'push', 3), actor('me', 2, 0, 'fire')]);
  const other = createActorTurn(onto, 0, costs);
  other.apply(at('foe', 'me'));
  const before = onto.getActor('me')!.vitals.durability;
  expect(other.apply({ actorId: 'me', tick: 0, kind: 'cast_affinity', params: { target: { x: 3, y: 0 } } })).toBe(true);
  expect(castOf(other, 'me')?.targetId).toBeUndefined();
  expect(onto.getActor('me')!.vitals.durability).toEqual(before);
});

test('a pull that leaves from the old cell stops its target short of that cell', () => {
  const caster = { ...actor('me', 2, 0, 'fire', 'pull', 1), affinities: [{ kind: 'fire', expression: 'pull', stacks: 1, intensity: 3 }] } as ActorRecord;
  const registry = board(['......'], [actor('foe', 1, 0, 'earth', 'push', 3), caster]);
  const turn = createActorTurn(registry, 0, costs);
  turn.apply(at('foe', 'me'));
  expect(turn.apply(at('me', 'foe'))).toBe(true);
  expect(castOf(turn, 'me')?.targetId).toBe('foe');
  expect(registry.getActor('foe')!.position).toEqual({ x: 1, y: 0 });
});

test('a caster shoved twice casts from where it first stood', () => {
  const registry = board(['.....', '.....', '.....'], [actor('foe', 1, 1, 'earth', 'push', 3), actor('me', 2, 1, 'fire', 'push', 1),
    actor('third', 3, 2, 'earth', 'push', 3)]);
  const turn = createActorTurn(registry, 0, costs);
  expect(turn.apply(at('foe', 'me'))).toBe(true);
  expect(turn.apply(at('third', 'me'))).toBe(true);
  expect(registry.getActor('me')!.position).toEqual({ x: 3, y: 0 });
  expect(turn.apply(at('me', 'foe'))).toBe(true);
  expect(castOf(turn, 'me')).toMatchObject({ targetId: 'foe', from: { x: 2, y: 1 } });
});

test('a target now standing on the old cell is struck there, and the ember stays there', () => {
  const registry = board(['......'], [actor('third', 0, 0, 'decay', 'push', 3), actor('foe', 1, 0, 'wind', 'push', 5), actor('me', 2, 0, 'fire', 'push', 1)]);
  const turn = createActorTurn(registry, 0, costs);
  expect(turn.apply(at('foe', 'me'))).toBe(true);
  expect(turn.apply(at('third', 'foe'))).toBe(true);
  expect(registry.getActor('foe')!.position).toEqual({ x: 2, y: 0 });
  expect(registry.getActor('me')!.position).toEqual({ x: 4, y: 0 });
  expect(turn.apply(at('me', 'foe'))).toBe(true);
  expect(castOf(turn, 'me')?.targetId).toBe('foe');
  expect(registry.snapshot().spreadEmbers?.map(ember => ember.position)).toEqual([{ x: 2, y: 0 }]);
});

test('a saved turn with a broken shove record is refused', () => {
  const registry = corner('fire');
  const saved = createActorTurn(registry, 0, costs).snapshot();
  for (const shovedFrom of [null, [], { me: { x: 'a', y: 0 } }]) {
    expect(() => createActorTurn(registry, 0, costs, { ...saved, shovedFrom } as unknown as ActorTurnSnapshot)).toThrow('invalid turn snapshot');
  }
});

// ## TODO: Test Permutations
// - an actor standing in the line from the new cell but not from the old one
