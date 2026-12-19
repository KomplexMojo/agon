import { expect, test } from 'vitest';
import { createActorRegistry } from '../../packages/core-ts/src/state/actor-registry.ts';
import { resolveActorExposures } from '../../packages/core-ts/src/rules/actor-exposure.ts';
import type { ActorRecord, ActorAffinityEntry } from '../../packages/core-ts/src/state/actor-types.ts';
function actor(id: string, affinity?: ActorAffinityEntry): ActorRecord {
  return { id, alignment: 'external', lifecycle: 'alive', position: { x: 0, y: 0 },
    defeatVital: 'health', vitals: { health: { current: 10, max: 10, regen: 0 },
      durability: { current: 3, max: 3, regen: 0 }, mana: { current: 0, max: 10, regen: 0 } },
    capabilities: { canMove: false, canCast: true, canEquip: true, canTake: false,
      canExit: false, blocksMovement: false, blocksSight: false }, motivations: [],
    affinities: affinity ? [affinity] : [], activeAffinityKey: affinity ? `${affinity.kind}:${affinity.expression}` : null,
    holdings: [] };
}
const emit = { kind: 'fire', expression: 'emit', stacks: 8 } as const;
// #900: a draw absorbs up to its own magnitude (intensity squared), so these draws are sized to take the whole exposure.
const draw = { kind: 'fire', expression: 'draw', stacks: 2, intensity: 3 } as const;
function registry(actors: ActorRecord[]) {
  return createActorRegistry({ dimensions: { width: 1, height: 1 }, terrain: ['floor'], actors });
}
// #347: the emit's strength is no longer a pool its receivers share in id order. Each draw
// receiver absorbs its own exposure, capped by that strength; this used to give `b` the 2 left over.
test('each draw receiver absorbs its own exposure, not a share of one pool', () => {
  const state = registry([actor('source', emit), actor('a', draw), actor('b', draw)]);
  const result = resolveActorExposures(state, [{ sourceId: 'source', budget: 5,
    targets: [{ targetId: 'b', amount: 5 }, { targetId: 'a', amount: 3 }] }]);
  expect(result.absorptions).toEqual([{ sourceId: 'source', receiverId: 'a', amount: 3, mana: 3 },
    { sourceId: 'source', receiverId: 'b', amount: 5, mana: 5 }]);
  expect(state.getActor('a')!.vitals.health!.current).toBe(10);
  expect(state.getActor('b')!.vitals.durability!.current).toBe(3);
});
test('absorption caps mana without healing or crediting excess', () => {
  const receiver = actor('receiver', draw); receiver.vitals.mana!.current = 9; receiver.vitals.health!.current = 4;
  const state = registry([actor('source', emit), receiver]);
  const result = resolveActorExposures(state, [{ sourceId: 'source', budget: 5, targets: [{ targetId: 'receiver', amount: 5 }] }]);
  expect(result.absorptions[0]).toEqual({ sourceId: 'source', receiverId: 'receiver', amount: 5, mana: 1 });
  expect(state.getActor('receiver')!.vitals.health!.current).toBe(4);
});
// #354: a harmful pull steals the primary vital and spills into the defeat vital. It no
// longer suppresses the source's emit, so the order of the two passes changes nothing.
test('a harmful pull steals durability, spills into health, and leaves the emit alone', () => {
  for (const first of [true, false]) {
    const puller = actor('puller', { ...draw, expression: 'pull' }); puller.vitals.durability!.current = 1;
    const state = registry([actor('source', emit), puller, actor('target')]);
    const source = { sourceId: 'source', budget: 5, targets: [{ targetId: 'target', amount: 5 }] };
    const pull = { sourceId: 'puller', budget: 5, targets: [{ targetId: 'source', amount: 5 }] };
    resolveActorExposures(state, first ? [pull, source] : [source, pull]);
    expect(state.getActor('target')!.vitals.health!.current).toBe(8);
    expect(state.getActor('target')!.vitals.durability!.current).toBe(0);
    expect(state.getActor('source')!.vitals.durability!.current).toBe(0);
    expect(state.getActor('source')!.vitals.health!.current).toBe(8);
    // The puller gains half of what durability gave up, rounded down (#832); the spill is not credited.
    expect(state.getActor('puller')!.vitals.durability!.current).toBe(2);
    expect(state.getActor('puller')!.vitals.health!.current).toBe(10);
  }
});
test('only active pairs apply; defeated sources stop within a pass', () => {
  const source = actor('source', emit); source.affinities.push(draw); source.activeAffinityKey = null;
  const state = registry([source, actor('target')]); const before = state.snapshot();
  resolveActorExposures(state, [{ sourceId: 'source', budget: 5, targets: [{ targetId: 'target', amount: 5 }] }]);
  expect(state.snapshot()).toEqual(before);
  const killer = actor('killer', { kind: 'water', expression: 'push', stacks: 5 });
  const live = registry([killer, actor('source', emit), actor('target')]);
  resolveActorExposures(live, [{ sourceId: 'killer', budget: 10, targets: [{ targetId: 'source', amount: 10 }] },
    { sourceId: 'source', budget: 5, targets: [{ targetId: 'target', amount: 5 }] }]);
  expect(live.getActor('source')!.lifecycle).toBe('defeated');
  expect(live.getActor('target')!.vitals.health!.current).toBe(10);
});
test('prevalidates the complete batch before mutating and uses shared transfer routing', () => {
  // A growth draw takes only what its source lacks (#537), so the source is hurt first.
  const source = actor('source', { kind: 'growth', expression: 'draw', stacks: 5 }); source.vitals.health!.current = 5;
  const state = registry([source, actor('target')]);
  const before = state.snapshot();
  expect(() => resolveActorExposures(state, [{ sourceId: 'source', budget: 5, targets: [{ targetId: 'target', amount: 5 }] },
    { sourceId: 'source', budget: -1, targets: [] }])).toThrow();
  expect(state.snapshot()).toEqual(before);
  const result = resolveActorExposures(state, [{ sourceId: 'source', budget: 5, targets: [{ targetId: 'target', amount: 5 }] }]);
  expect(result.changes).toEqual([{ actorId: 'target', vital: 'health', delta: -5 },
    { actorId: 'source', vital: 'health', delta: 5 }]);
});

test('draw cannot harvest a source incapable of producing exposure', () => {
  const source = actor('source', emit); source.capabilities.canCast = false;
  const state = registry([source, actor('receiver', draw)]);
  const before = state.snapshot();
  const result = resolveActorExposures(state, [
    { sourceId: 'receiver', budget: 5, targets: [{ targetId: 'source', amount: 5 }] },
    { sourceId: 'source', budget: 5, targets: [{ targetId: 'receiver', amount: 5 }] },
  ]);
  expect(result.absorptions).toEqual([]);
  expect(state.getActor('receiver')).toEqual(before.actors.find(a => a.id === 'receiver'));
  // #354: the receiver's own draw still steals from the source, durability then health.
  expect(result.changes).toEqual([{ actorId: 'source', vital: 'durability', delta: -3 },
    { actorId: 'source', vital: 'health', delta: -2 }]);
});

// AK-12: contacts name only fields that actually took a vital; an idle restoring draw next to a
// damaging emit is not listed, so the battle log cannot blame the draw for the emit's hit.
test('contacts omit a full-source growth draw that sits with a fire emit', () => {
  const hero = actor('hero', { kind: 'growth', expression: 'draw', stacks: 2 });
  hero.affinities.push({ kind: 'fire', expression: 'emit', stacks: 1 });
  hero.affinitySlots = 2;
  hero.equippedAffinityKeys = ['fire:emit', 'growth:draw'];
  hero.activeAffinityKey = 'fire:emit';
  hero.vitals.health!.current = 10;
  const target = actor('target');
  const state = registry([hero, target]);
  const result = resolveActorExposures(state, [
    { sourceId: 'hero', affinityKey: 'growth:draw', budget: 4, targets: [{ targetId: 'target', amount: 4 }] },
    { sourceId: 'hero', affinityKey: 'fire:emit', budget: 4, targets: [{ targetId: 'target', amount: 4 }] },
  ]);
  expect(result.contacts.map(c => `${c.kind}:${c.expression}`)).toEqual(['fire:emit']);
  expect(result.contacts[0].changes.some(change => change.delta < 0)).toBe(true);
  // Fire took durability (and maybe health spill); growth at full HP transferred nothing.
  expect(state.getActor('hero')!.vitals.health!.current).toBe(10);
});

// ## TODO: Test Permutations
// - Projection/tick integration must exercise opposition, occlusion and equipment changing before one field pass.
// - light draw with room in the source's mana produces a mana contact; full mana produces none

