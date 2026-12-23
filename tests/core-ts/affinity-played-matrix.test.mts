/**
 * #336: every affinity kind × expression × target type, played through a real turn. The rows in
 * affinity-table.test.mts feed `resolveActorAffinity` an amount; here a push or pull is a cast the
 * turn accepts, and an emit or draw is a field it resolves, so the breach doubling and the
 * field's falloff run on the way. The targets hold no slots, except where a test says so. What each kind should do is written out
 * below from Darren's rulings (#336, 2026-10-18), not read back from AFFINITY_TABLE.
 */
import { expect, test } from 'vitest';
import { createActorRegistry } from '../../packages/core-ts/src/state/actor-registry.ts';
import { createActorTurn } from '../../packages/core-ts/src/rules/actor-turn.ts';
import type { ActorRecord, ActorVitalKind, AffinityExpression, AffinityKind } from '../../packages/core-ts/src/state/actor-types.ts';

const KINDS: Record<AffinityKind, { vital: ActorVitalKind; harms: boolean; structureScale: number }> = {
  fire: { vital: 'durability', harms: true, structureScale: 1 },
  water: { vital: 'stamina', harms: true, structureScale: 1 },
  earth: { vital: 'durability', harms: true, structureScale: 1 },
  wind: { vital: 'stamina', harms: true, structureScale: 1 },
  growth: { vital: 'health', harms: false, structureScale: 1 },
  decay: { vital: 'health', harms: true, structureScale: 1 },
  corrode: { vital: 'durability', harms: true, structureScale: 2 }, // breach (#535)
  fortify: { vital: 'durability', harms: false, structureScale: 1 },
  light: { vital: 'mana', harms: false, structureScale: 1 },
  dark: { vital: 'mana', harms: true, structureScale: 1 },
};

const OPPOSITE: Record<AffinityKind, AffinityKind> = {
  fire: 'water', water: 'fire', earth: 'wind', wind: 'earth', growth: 'decay',
  decay: 'growth', corrode: 'fortify', fortify: 'corrode', light: 'dark', dark: 'light',
};

type Pools = Partial<Record<ActorVitalKind, number>>;
// Two points in each vital a delver or warden can spill from, so every harmful hit of three or
// more plays its spill. Hazards, resources and barriers hold only the vitals they are authored with.
const TARGETS: Record<string, { defeatVital: ActorVitalKind; structure: boolean; pools: Pools; capabilities: Partial<ActorRecord['capabilities']> }> = {
  delver: { defeatVital: 'health', structure: false, pools: { health: 100, durability: 2, mana: 2, stamina: 2 }, capabilities: { canMove: true, blocksMovement: true } },
  warden: { defeatVital: 'health', structure: false, pools: { health: 100, durability: 2, mana: 2, stamina: 2 }, capabilities: { canMove: true, blocksMovement: true } },
  hazard: { defeatVital: 'durability', structure: true, pools: { durability: 100, mana: 2 }, capabilities: {} },
  resource: { defeatVital: 'durability', structure: true, pools: { durability: 100 }, capabilities: {} },
  barrier: { defeatVital: 'durability', structure: true, pools: { durability: 100, mana: 2 }, capabilities: { blocksMovement: true, blocksSight: true } },
};
const POOL_MAX = 200;
const SOURCE_POOLS: Pools = { health: 50, durability: 50, mana: 50, stamina: 50 };
const INTENSITIES = [1, 2, 3, 4];
const RANGE = 3;
const isCast = (expression: AffinityExpression) => expression === 'push' || expression === 'pull';
/** A field weakens by an equal step per tile, from whole at its source to nothing one past its range. */
const falloffAt = (range: number, distance: number) => distance > range ? 0 : 1 - distance / (range + 1);

function record(id: string, x: number, alignment: string, defeatVital: ActorVitalKind, pools: Pools,
  capabilities: Partial<ActorRecord['capabilities']>, affinities: ActorRecord['affinities'] = []): ActorRecord {
  return { id, alignment, lifecycle: 'alive', position: { x, y: 0 }, defeatVital,
    vitals: Object.fromEntries(Object.entries(pools).map(([vital, current]) => [vital, { current, max: POOL_MAX, regen: 0 }])) as ActorRecord['vitals'],
    capabilities: { canMove: false, canCast: true, canEquip: false, canTake: false, canExit: false,
      blocksMovement: false, blocksSight: false, ...capabilities },
    motivations: [], affinities, activeAffinityKey: affinities[0] ? `${affinities[0].kind}:${affinities[0].expression}` : null,
    holdings: [] } as ActorRecord;
}

type Setup = { range?: number; distance?: number; slots?: ActorRecord['affinities']; targetPools?: Pools; sourcePools?: Pools; base?: number };
/** One turn of `kind:expression` against a target, adjacent and without a price unless `setup` says so. */
function play(kind: AffinityKind, expression: AffinityExpression, type: string, intensity: number,
  { range = RANGE, distance = 1, slots = [], targetPools, sourcePools = SOURCE_POOLS, base = 0 }: Setup = {}) {
  const spec = TARGETS[type];
  const registry = createActorRegistry({ dimensions: { width: 8, height: 1 }, terrain: Array(8).fill('floor'), actors: [
    record('source', 0, 'external', 'health', sourcePools, { canMove: true, blocksMovement: true }, [{ kind, expression, stacks: range, intensity }]),
    record('target', distance, type === 'delver' ? 'external' : 'dungeon', spec.defeatVital, targetPools ?? spec.pools, spec.capabilities, slots),
  ] });
  // A lasting slot is priced from its matching cast: emit from push, draw from pull (#901).
  const priced = `${kind}:${expression === 'emit' || expression === 'push' ? 'push' : 'pull'}`;
  const turn = createActorTurn(registry, 0, { castManaBase: { [priced]: base }, movementStamina: { source: 1 } });
  const accepted = isCast(expression)
    && turn.apply({ actorId: 'source', tick: 0, kind: 'cast_affinity', params: { targetId: 'target' } });
  turn.closeActions(); turn.resolveFields(); turn.regenerate();
  const read = (id: string) => Object.fromEntries(Object.entries(registry.getActor(id)!.vitals).map(([vital, pool]) => [vital, pool!.current]));
  return { target: read('target'), source: read('source'), accepted, lifecycle: registry.getActor('target')!.lifecycle };
}

/** The ruling, written out: own vital first, the rest into the defeat vital; restorers never spill. */
function ruled(kind: AffinityKind, expression: AffinityExpression, type: string, amount: number) {
  const { vital, harms } = KINDS[kind];
  const { pools, defeatVital } = TARGETS[type];
  const target = { ...pools }; const source = { ...SOURCE_POOLS };
  const outward = expression === 'push' || expression === 'emit';
  if (!harms && outward) {
    if (target[vital] !== undefined) target[vital] = target[vital]! + amount;
    return { target, source };
  }
  const taken = Math.min(amount, target[vital] ?? 0);
  if (target[vital] !== undefined) target[vital] = target[vital]! - taken;
  if (harms) target[defeatVital] = target[defeatVital]! - (amount - taken);
  if (!outward) source[vital] = source[vital]! + (harms ? Math.floor(taken / 2) : taken);
  return { target, source };
}

for (const kind of Object.keys(KINDS) as AffinityKind[]) {
  for (const expression of ['push', 'pull', 'emit', 'draw'] as AffinityExpression[]) {
    for (const [type, spec] of Object.entries(TARGETS)) {
      test(`${kind} ${expression} played on a ${type}`, () => {
        for (const intensity of INTENSITIES) {
          const { target, source, accepted } = play(kind, expression, type, intensity);
          const label = `intensity ${intensity}`;
          expect(accepted, label).toBe(isCast(expression));
          if (type === 'barrier' && expression === 'pull') {
            // #413: a pull of any kind takes a barrier down whole, and steals nothing.
            expect({ target, source }, label).toEqual({ target: { ...spec.pools, durability: 0 }, source: SOURCE_POOLS });
            continue;
          }
          if (type === 'barrier' && !isCast(expression)) {
            // A field stops at whatever blocks sight, the barrier's own cell included (#991).
            expect({ target, source }, label).toEqual({ target: spec.pools, source: SOURCE_POOLS });
            continue;
          }
          const scale = KINDS[kind].harms && spec.structure ? KINDS[kind].structureScale : 1;
          const magnitude = (isCast(expression) ? 2 : 1) * intensity * intensity;
          // A field delivers at most its own strength, so it loses part of the breach doubling (#990).
          const amount = isCast(expression) ? magnitude * scale
            : Math.min(magnitude, Math.round(magnitude * falloffAt(RANGE, 1) * scale));
          expect({ target, source }, label).toEqual(ruled(kind, expression, type, amount));
        }
      });
    }
  }
}

for (const kind of Object.keys(KINDS) as AffinityKind[]) {
  const { vital, harms } = KINDS[kind];
  const EVEN: Pools = { health: 100, durability: 100, mana: 100, stamina: 100 };
  const moved = (played: ReturnType<typeof play>) => Math.abs(played.target[vital] - 100);

  test(`${kind} reaches by range and hits by intensity, with the falloff only fields have`, () => {
    for (const range of [1, 2, 3, 4]) {
      for (let distance = 1; distance <= range + 1; distance += 1) {
        for (const intensity of [2, 3]) {
          for (const expression of ['push', 'pull', 'emit', 'draw'] as const) {
            const played = play(kind, expression, 'warden', intensity, { range, distance, targetPools: EVEN });
            const want = isCast(expression) ? (distance <= range ? 2 * intensity * intensity : 0)
              : Math.round(intensity * intensity * falloffAt(range, distance));
            expect(moved(played), `${expression} range ${range} intensity ${intensity} at ${distance}`).toBe(want);
          }
        }
      }
    }
  });

  test(`${kind} costs base x intensity squared x the triangular range, twice that a turn for a field`, () => {
    for (const range of [1, 2, 3]) {
      for (const intensity of [1, 2]) {
        for (const expression of ['push', 'pull', 'emit', 'draw'] as const) {
          // A stolen vital would hide the price on a mana kind, so the target stands out of reach
          // of a field, and a cast's gain is taken from what a free cast leaves.
          const setup = { range, distance: isCast(expression) ? 1 : range + 1, targetPools: EVEN,
            sourcePools: { ...SOURCE_POOLS, mana: 150 } };
          const free = play(kind, expression, 'warden', intensity, setup).source.mana;
          const paid = play(kind, expression, 'warden', intensity, { ...setup, base: 2 }).source.mana;
          const cast = 2 * intensity * intensity * (range * (range + 1) / 2);
          expect(free - paid, `${expression} range ${range} intensity ${intensity}`).toBe(isCast(expression) ? cast : 2 * cast);
        }
      }
    }
  });

  test(`${kind} against an opposite slot: a cast's harm doubles, a field's is capped at its own strength`, () => {
    const slots: ActorRecord['affinities'] = [{ kind: OPPOSITE[kind], expression: 'push', stacks: 1, intensity: 1 }];
    const versus = (expression: AffinityExpression) => moved(play(kind, expression, 'warden', 4, { targetPools: EVEN, slots }));
    // A restoring kind's push is not harm, so it is never doubled; its pull is a steal, and is.
    expect([versus('push'), versus('pull')]).toEqual([harms ? 64 : 32, 64]);
    // At 0.75 falloff 12 arrives; doubled it would be 24, but the slot's strength of 16 caps it (#990).
    expect([versus('emit'), versus('draw')]).toEqual([harms ? 16 : 12, 16]);
  });

  if (!harms) {
    test(`${kind} restores up to max, and steals only what its source lacks (#537)`, () => {
      const nearlyFull = { ...EVEN, [vital]: POOL_MAX - 1 };
      for (const expression of ['push', 'emit'] as const) {
        expect(play(kind, expression, 'warden', 3, { targetPools: nearlyFull }).target[vital], expression).toBe(POOL_MAX);
      }
      for (const expression of ['pull', 'draw'] as const) {
        const { target, source } = play(kind, expression, 'warden', 3, { targetPools: EVEN, sourcePools: nearlyFull });
        expect([target[vital], source[vital]], expression).toEqual([99, POOL_MAX]);
      }
    });
  }
}

test('water, wind and decay can defeat a hazard, though it has no stamina or health', () => {
  for (const kind of ['water', 'wind', 'decay'] as const) {
    for (const expression of ['push', 'pull', 'emit', 'draw'] as const) {
      const { target, lifecycle } = play(kind, expression, 'hazard', 3, { targetPools: { durability: 5, mana: 2 } });
      expect({ target, lifecycle }, `${kind} ${expression}`).toEqual({ target: { durability: 0, mana: 2 }, lifecycle: 'defeated' });
    }
  }
});

// ## TODO: Test Permutations
// - the same matrix with a same-kind slot on the target (resist, and a lit draw absorbing)
// - where a landed push or pull leaves each target type
