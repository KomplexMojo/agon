import { expect, test } from 'vitest';
import { createActorRegistry } from '../../packages/core-ts/src/state/actor-registry.ts';
import { createActorTurn } from '../../packages/core-ts/src/rules/actor-turn.ts';
import { projectActorFields } from '../../packages/core-ts/src/rules/actor-fields.ts';
import { readActorRegistryLightByCell } from '../../packages/core-ts/src/rules/actor-observation.ts';
import { getActorAffinityEffect } from '../../packages/core-ts/src/rules/actor-affinity.ts';
import { lineOfSightSteps } from '../../packages/core-ts/src/state/visibility.ts';
import type { ActorRecord, AffinityKind, AffinityExpression, TerrainKind } from '../../packages/core-ts/src/state/actor-types.ts';

// #461 (free aim, part 2 of #414; Darren, 2026-10-18): a push or pull cast at a tile travels the
// line sight uses and stops at the first actor (hit as a cast at it is, friendly fire stays) or a
// wall. A push that meets no actor leaves a one-turn field of its kind and intensity on its path
// and landing cell. The price is the same whether it hits or not. Every kind alike.

const KINDS: AffinityKind[] = ['fire', 'water', 'earth', 'wind', 'growth', 'decay', 'corrode', 'fortify', 'light', 'dark'];

function actor(id: string, x: number, y: number, kind: AffinityKind, expression: AffinityExpression,
  stacks = 3, intensity = 1, alignment = 'external'): ActorRecord {
  // Every vital starts below max, so a restoring kind shows as clearly as a harmful one.
  const vital = () => ({ current: 20, max: 40, regen: 0 });
  return { id, alignment, lifecycle: 'alive', position: { x, y }, defeatVital: 'health',
    vitals: { health: vital(), mana: { current: 100, max: 200, regen: 0 }, stamina: vital(), durability: vital() },
    capabilities: { canMove: true, canCast: true, canEquip: true, canTake: true, canExit: true, blocksMovement: true, blocksSight: false },
    motivations: [], affinities: [{ kind, expression, stacks, intensity }], activeAffinityKey: `${kind}:${expression}`, holdings: [] } as ActorRecord;
}
const costs = {
  castManaBase: Object.fromEntries(KINDS.flatMap(kind => [[`${kind}:pull`, 1], [`${kind}:push`, 1]])),
  movementStamina: { me: 1, walker: 1 },
};
// A receiver of another opposed pair, so neither same-kind nor opposite receiver rules apply.
const neutral = (kind: AffinityKind) => KINDS[(KINDS.indexOf(kind) + 2) % KINDS.length];
const PUSH_PRICE = 6; // base 1 × intensity 1 × range 3·4/2
function corridor(actors: ActorRecord[], walls: number[] = [], width = 6) {
  const terrain: TerrainKind[] = Array.from({ length: width }, (_, x) => walls.includes(x) ? 'wall' : 'floor');
  return createActorRegistry({ dimensions: { width, height: 1 }, terrain, actors });
}
const cast = (x: number) => ({ actorId: 'me', tick: 0, kind: 'cast_affinity' as const, params: { target: { x, y: 0 } } });
const vitals = (record: ActorRecord | null) => record && Object.fromEntries(['health', 'mana', 'stamina', 'durability']
  .map(key => [key, record.vitals[key as 'health']?.current]));
const trailCells = (registry: ReturnType<typeof corridor>) =>
  (registry.snapshot().castTrails ?? []).flatMap(trail => trail.cells.map(cell => cell.x));

for (const kind of KINDS) {
  test(`a ${kind} push at an empty tile leaves a one-turn ${kind} field on its path, for the push's price`, () => {
    const registry = corridor([actor('me', 0, 0, kind, 'push')]);
    const turn = createActorTurn(registry, 0, costs);
    expect(turn.apply(cast(3))).toBe(true);
    expect(registry.snapshot().castTrails).toEqual([{ sourceId: 'me', kind, stacks: 3, intensity: 1,
      cells: [{ x: 1, y: 0 }, { x: 2, y: 0 }, { x: 3, y: 0 }] }]);
    expect(projectActorFields(registry).fields.filter(field => field.sourceId === 'me')
      .map(field => [field.kind, field.expression, field.position.x])).toEqual([[kind, 'push', 1], [kind, 'push', 2], [kind, 'push', 3]]);
    expect(registry.getActor('me')!.vitals.mana!.current).toBe(100 - PUSH_PRICE);
    // The next tick begins without it.
    turn.closeActions(); turn.resolveFields(); turn.regenerate(); turn.resolveExits();
    createActorTurn(registry, 1, costs);
    expect(registry.snapshot().castTrails).toBeUndefined();
  });

  test(`whoever steps into a ${kind} push's path that turn takes what the push would have done`, () => {
    // Free aim: the push lands on an empty tile, then the walker steps onto its path.
    const registry = corridor([actor('me', 0, 0, kind, 'push'), actor('walker', 3, 0, neutral(kind), 'pull', 1)]);
    const turn = createActorTurn(registry, 0, costs);
    expect(turn.apply(cast(2))).toBe(true);
    const stepped = turn.apply({ actorId: 'walker', tick: 0, kind: 'move', params: { target: { x: 2, y: 0 } } }); expect(turn.lastRejection()).toBe(null); expect(stepped).toBe(true);
    turn.closeActions(); turn.resolveFields();
    // The same push aimed straight at the walker standing there.
    const aimed = corridor([actor('me', 0, 0, kind, 'push'), actor('walker', 2, 0, neutral(kind), 'pull', 1)]);
    const direct = createActorTurn(aimed, 0, costs);
    expect(direct.apply({ actorId: 'walker', tick: 0, kind: 'wait' })).toBe(true);
    expect(direct.apply({ actorId: 'me', tick: 0, kind: 'cast_affinity', params: { targetId: 'walker' } })).toBe(true);
    direct.closeActions(); direct.resolveFields();
    const walked = vitals(registry.getActor('walker'))!;
    expect({ ...walked, stamina: undefined }).toEqual({ ...vitals(aimed.getActor('walker'))!, stamina: undefined });
    const effect = getActorAffinityEffect(kind, 'push');
    const before = 20;
    const moved = effect.vital === 'mana' ? 100 : effect.vital === 'stamina' ? before - 1 : before;
    expect(Math.sign(walked[effect.vital]! - moved)).toBe(effect.operation === 'restore' ? 1 : -1);
  });

  test(`a ${kind} push stops at a wall and lands on the last free cell`, () => {
    const registry = corridor([actor('me', 0, 0, kind, 'push')], [2]);
    const turn = createActorTurn(registry, 0, costs);
    expect(turn.apply(cast(3))).toBe(true);
    expect(trailCells(registry)).toEqual([1]);
    expect(registry.getActor('me')!.vitals.mana!.current).toBe(100 - PUSH_PRICE);
  });

  test(`a ${kind} push hits the first actor on its path, a friendly one too, and goes no further`, () => {
    const friend = actor('friend', 1, 0, neutral(kind), 'pull', 1, 1, 'external');
    const beyond = actor('beyond', 3, 0, neutral(kind), 'pull', 1, 1, 'dungeon');
    const registry = corridor([actor('me', 0, 0, kind, 'push'), friend, beyond]);
    const turn = createActorTurn(registry, 0, costs);
    expect(turn.apply(cast(3))).toBe(true);
    expect(vitals(registry.getActor('friend'))).not.toEqual(vitals(friend));
    expect(vitals(registry.getActor('beyond'))).toEqual(vitals(beyond));
    expect(registry.snapshot().castTrails).toBeUndefined();
    expect(registry.getActor('me')!.vitals.mana!.current).toBe(100 - PUSH_PRICE);
  });

  test(`a ${kind} pull at an empty tile leaves nothing and costs its price; it still hits an actor on its path`, () => {
    const registry = corridor([actor('me', 0, 0, kind, 'pull')]);
    let turn = createActorTurn(registry, 0, costs);
    expect(turn.apply(cast(3))).toBe(true);
    expect(registry.snapshot().castTrails).toBeUndefined();
    expect(registry.getActor('me')!.vitals.mana!.current).toBe(100 - PUSH_PRICE);
    const target = actor('target', 2, 0, neutral(kind), 'push', 1);
    const withTarget = corridor([actor('me', 0, 0, kind, 'pull'), target]);
    turn = createActorTurn(withTarget, 0, costs);
    expect(turn.apply(cast(3))).toBe(true);
    expect(vitals(withTarget.getActor('target'))).not.toEqual(vitals(target));
  });
}

test('a light push lights its path for the turn; a water push does not', () => {
  const lit = corridor([actor('me', 0, 0, 'light', 'push', 3, 2)]);
  createActorTurn(lit, 0, costs).apply(cast(3));
  expect(readActorRegistryLightByCell(lit.snapshot())).toEqual({ '1,0': 2, '2,0': 2, '3,0': 2 });
  const water = corridor([actor('me', 0, 0, 'water', 'push', 3, 2)]);
  createActorTurn(water, 0, costs).apply(cast(3));
  expect(readActorRegistryLightByCell(water.snapshot())).toEqual({});
});

test('a cast at a tile is refused out of range and without the mana, and pays nothing', () => {
  const registry = corridor([actor('me', 0, 0, 'fire', 'push', 2)]);
  const turn = createActorTurn(registry, 0, costs);
  expect(turn.apply(cast(3))).toBe(false);
  expect(turn.lastRejection()).toBe('TargetOutOfRange');
  const poor = actor('me', 0, 0, 'water', 'push');
  poor.vitals.mana!.current = PUSH_PRICE - 1;
  const broke = corridor([poor]);
  const next = createActorTurn(broke, 0, costs);
  expect(next.apply(cast(2))).toBe(false);
  expect(next.lastRejection()).toBe('InsufficientMana');
  expect(broke.snapshot().castTrails).toBeUndefined();
});

test('the cast path is the line sight uses, and a corner between walls stops it', () => {
  expect(lineOfSightSteps({ x: 0, y: 0 }, { x: 2, y: 1 }).map(step => step.cell)).toEqual([{ x: 1, y: 0 }, { x: 1, y: 1 }, { x: 2, y: 1 }]);
  expect(lineOfSightSteps({ x: 0, y: 0 }, { x: 1, y: 1 })).toEqual([{ cell: { x: 1, y: 1 }, corner: [{ x: 1, y: 0 }, { x: 0, y: 1 }] }]);
  const terrain: TerrainKind[] = ['floor', 'wall', 'floor', 'floor'];
  const registry = createActorRegistry({ dimensions: { width: 2, height: 2 }, terrain, actors: [actor('me', 0, 0, 'decay', 'push')] });
  const turn = createActorTurn(registry, 0, costs);
  expect(turn.apply({ actorId: 'me', tick: 0, kind: 'cast_affinity', params: { target: { x: 1, y: 1 } } })).toBe(true);
  expect(registry.snapshot().castTrails).toBeUndefined();
});

test('a cast at the caster\'s own tile is a cast at itself', () => {
  const registry = corridor([actor('me', 0, 0, 'growth', 'push')]);
  const turn = createActorTurn(registry, 0, costs);
  expect(turn.apply(cast(0))).toBe(true);
  expect(registry.getActor('me')!.vitals.health!.current).toBeGreaterThan(20);
});

// #999: traps and resources do not block movement, so an actor can share a tile with one. A cast that
// names its target strikes that actor, whatever the ids sort like.
const trapAt = (id: string, x: number) => ({ ...actor(id, x, 0, 'water', 'push', 1, 1, 'dungeon'), defeatVital: 'durability',
  capabilities: { canMove: false, canCast: true, canEquip: false, canTake: false, canExit: false, blocksMovement: false, blocksSight: false } }) as ActorRecord;
const castAt = (targetId: string) => ({ actorId: 'me', tick: 0, kind: 'cast_affinity' as const, params: { targetId } });

for (const expression of ['push', 'pull'] as const) {
  for (const trapId of ['a_trap', 'z_trap']) {
    test(`a ${expression} at the ${trapId} under the caster strikes the trap, not the caster`, () => {
      const registry = corridor([actor('me', 1, 0, 'fire', expression), trapAt(trapId, 1)]);
      const turn = createActorTurn(registry, 0, costs);
      expect([turn.apply(castAt(trapId)), turn.lastRejection()]).toEqual([true, null]);
      const [recorded] = turn.snapshot().casts!;
      expect([recorded.targetId, recorded.path]).toEqual([trapId, []]);
      expect(registry.getActor(trapId)!.vitals.durability!.current).toBeLessThan(20);
      expect(registry.getActor('me')!.vitals.durability!.current).toBeGreaterThanOrEqual(20);
    });

    test(`a ${expression} at whoever stands on the ${trapId}, and at the trap itself, strikes the one named`, () => {
      for (const [named, other] of [['foe', trapId], [trapId, 'foe']]) {
        const registry = corridor([actor('me', 0, 0, 'fire', expression), actor('foe', 2, 0, 'wind', 'push', 1, 1, 'dungeon'), trapAt(trapId, 2)]);
        const turn = createActorTurn(registry, 0, costs);
        expect(turn.apply(castAt(named))).toBe(true);
        expect(turn.snapshot().casts![0].targetId).toBe(named);
        expect(registry.getActor(named)!.vitals.durability!.current).toBeLessThan(20);
        expect(registry.getActor(other)!.vitals.durability!.current).toBe(20);
      }
    });
  }
}

test('someone met on an earlier cell is still struck first, and a cast at oneself still strikes oneself', () => {
  const registry = corridor([actor('me', 0, 0, 'fire', 'push'), trapAt('early', 1), actor('foe', 2, 0, 'wind', 'push', 1, 1, 'dungeon')]);
  const turn = createActorTurn(registry, 0, costs);
  expect(turn.apply(castAt('foe'))).toBe(true);
  expect(turn.snapshot().casts![0].targetId).toBe('early');
  const alone = corridor([actor('me', 1, 0, 'fire', 'push'), trapAt('a_trap', 1)]);
  const own = createActorTurn(alone, 0, costs);
  expect(own.apply(castAt('me'))).toBe(true);
  expect(own.snapshot().casts![0].targetId).toBe('me');
});

test('a fire push underfoot leaves its creeping field on that tile', () => {
  const registry = corridor([actor('me', 1, 0, 'fire', 'push'), trapAt('a_trap', 1)]);
  createActorTurn(registry, 0, costs).apply(castAt('a_trap'));
  expect(registry.spreadEmbers().map(ember => ember.position)).toEqual([{ x: 1, y: 0 }]);
});

// #1014 (Darren, 2026-12-23): a trail was paid for when it was cast, so it harms after its caster puts the affinity away.
for (const kind of KINDS) {
  test(`a ${kind} trail does the same when its caster has unequipped it, or spent its last charge on it`, () => {
    const after = (change: 'none' | 'unequip' | 'charge') => {
      const me = actor('me', 0, 0, kind, 'push');
      if (change === 'charge') Object.assign(me.affinities[0], { mana: PUSH_PRICE, manaMax: PUSH_PRICE, manaRegen: 0 });
      const registry = corridor([me, actor('walker', 4, 0, neutral(kind), 'push')]);
      const turn = createActorTurn(registry, 0, costs);
      expect(turn.apply(cast(3))).toBe(true);
      expect(turn.apply({ actorId: 'walker', tick: 0, kind: 'move', params: { target: { x: 3, y: 0 } } })).toBe(true);
      if (change === 'unequip') expect(registry.unequipAffinity('me', `${kind}:push`)).toBe(true);
      const before = vitals(registry.getActor('walker'));
      turn.closeActions(); turn.resolveFields();
      if (change === 'charge') expect(registry.getActor('me')!.affinities).toEqual([]);
      return [before, vitals(registry.getActor('walker'))];
    };
    const [before, struck] = after('none');
    expect(struck).not.toEqual(before);
    expect(after('unequip')).toEqual([before, struck]);
    expect(after('charge')).toEqual([before, struck]);
  });
}

// ## TODO: Test Permutations
// - two casters' trails of opposite kinds on one cell cancel like lasting fields
// - a trail from a caster defeated later the same tick does nothing
// - a diagonal cast's trail follows the supercover line through open corners
// - a registry restored from a snapshot with castTrails keeps them until the next tick
