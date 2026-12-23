import { expect, test } from 'vitest';
import { createActorRegistry } from '../../packages/core-ts/src/state/actor-registry.ts';
import type { ActorRecord } from '../../packages/core-ts/src/state/actor-types.ts';
import {
  readActorRegistryDarkCells,
  readActorRegistryObservation,
  readActorRegistryRevealLevels,
  readActorRegistryVisibleCells,
} from '../../packages/core-ts/src/rules/actor-observation.ts';

// #937 (Darren): light makes the space it lights visible, walls included; dark puts the fog back
// on the space it covers, walls included. No field enters a wall, so a wall reads the floor it faces.

function actor(id: string, x: number, y: number, field?: { kind: 'light' | 'fire' | 'dark'; stacks: number; intensity?: number }): ActorRecord {
  return { id, position: { x, y }, alignment: 'dungeon', lifecycle: 'alive', defeatVital: 'health',
    vitals: { health: { current: 10, max: 10, regen: 0 }, mana: { current: 90, max: 90, regen: 0 } },
    capabilities: { canMove: true, canCast: true, canEquip: true, canTake: true, canExit: true,
      blocksMovement: false, blocksSight: false }, motivations: [],
    affinities: field ? [{ expression: 'emit', ...field }] : [],
    activeAffinityKey: field ? `${field.kind}:emit` : null, holdings: [] };
}

function observe(map: string[], actors: ActorRecord[]) {
  const registry = createActorRegistry({ dimensions: { width: map[0].length, height: map.length },
    terrain: map.flatMap(row => [...row].map(tile => (tile === '#' ? 'wall' : 'floor'))), actors });
  return readActorRegistryObservation(registry, 0);
}
const rows = (grid: number[][]) => grid.map(row => row.join(''));

const HALL = ['############', '#..........#', '############'];

test('a far lamp shows the walls around the floor it lights, not only the floor', () => {
  const seen = rows(readActorRegistryVisibleCells(observe(HALL, [actor('self', 1, 1), actor('lamp', 7, 1, { kind: 'light', stacks: 1 })]), 'self'));
  // Self sees the cells beside it; the lamp lights x=6..8, and the walls that floor faces are x=5..9.
  expect(seen).toEqual(['010001111100', '111000111000', '010001111100']);
});

test('light behind a wall does not show that wall from the dark side', () => {
  const map = ['#########', '#.......#', '#########', '#.......#', '#########'];
  const seen = readActorRegistryVisibleCells(observe(map, [actor('self', 1, 1), actor('lamp', 6, 3, { kind: 'light', stacks: 2 })]), 'self');
  expect(rows(seen)).toEqual(['010000000', '111000000', '010000000', '000000000', '000000000']);
});

test('the observer\'s own light shows the sides of a corridor, not only its floor', () => {
  const seen = rows(readActorRegistryVisibleCells(observe(HALL, [actor('self', 2, 1, { kind: 'light', stacks: 3 })]), 'self'));
  expect(seen).toEqual(['111111100000', '111111100000', '111111100000']);
});

test('dark fogs the walls of the floor it covers, inside the observer\'s own light', () => {
  const self = () => actor('self', 1, 1, { kind: 'light', stacks: 6 });
  const lit = rows(readActorRegistryVisibleCells(observe(HALL, [self()]), 'self'));
  expect(lit[0].slice(0, 8)).toBe('11111111');
  const dark = rows(readActorRegistryVisibleCells(observe(HALL, [self(), actor('shade', 6, 1, { kind: 'dark', stacks: 1, intensity: 3 })]), 'self'));
  expect(dark[1].slice(5, 8)).toBe('000');
  // x=6 faces x=5..7, all dark; x=4 also faces lit floor.
  expect(dark[0][6]).toBe('0');
  expect(dark[0][4]).toBe('1');
});

test('equal light and dark cancel for walls as for floor', () => {
  const observation = observe(HALL, [actor('self', 1, 1), actor('lamp', 7, 1, { kind: 'light', stacks: 2 }), actor('shade', 7, 1, { kind: 'dark', stacks: 2 })]);
  expect(rows(readActorRegistryVisibleCells(observation, 'self'))).toEqual(['010000000000', '111000000000', '010000000000']);
  expect(readActorRegistryDarkCells(observation).flat().every(cell => cell === 0)).toBe(true);
});

test('a dark map reading covers a wall only when every open neighbour is dark', () => {
  const observation = observe(HALL, [actor('self', 1, 1), actor('shade', 7, 1, { kind: 'dark', stacks: 1 })]);
  expect(rows(readActorRegistryDarkCells(observation))).toEqual(['000000010000', '000000111000', '000000010000']);
});

// #991: a field reaches a sight-blocking barrier, but for sight the barrier is still a wall: as lit as the floor it faces.
const barrier = (x: number): ActorRecord => ({ ...actor('barrier', x, 1), defeatVital: 'durability',
  vitals: { durability: { current: 50, max: 50, regen: 0 } },
  capabilities: { ...actor('barrier', x, 1).capabilities, canMove: false, blocksMovement: true, blocksSight: true } });
const sees = (actors: ActorRecord[], x: number) => readActorRegistryVisibleCells(observe(HALL, [actor('self', 1, 1), ...actors]), 'self')[1][x];

test('light behind a barrier does not show it from the unlit side; light in front does', () => {
  for (const kind of ['light', 'fire'] as const) {
    expect(sees([barrier(5), actor('lamp', 7, 1, { kind, stacks: 3, intensity: 3 })], 5), `${kind} behind`).toBe(0);
    expect(sees([barrier(5), actor('lamp', 3, 1, { kind, stacks: 3, intensity: 3 })], 5), `${kind} in front`).toBe(1);
  }
});

test('light that reaches a barrier does not reveal its properties', () => {
  for (const x of [3, 7]) {
    const observation = observe(HALL, [actor('self', 1, 1), barrier(5), actor('lamp', x, 1, { kind: 'light', stacks: 3, intensity: 3 })]);
    expect(observation.affinityFields.some(cell => cell.position.x === 5), 'the field reaches it').toBe(true);
    expect(readActorRegistryRevealLevels(observation, 'self').barrier).toBe(0);
  }
});

test('dark behind a barrier does not hide its lit face', () => {
  const lamp = actor('lamp', 3, 1, { kind: 'light', stacks: 3, intensity: 2 });
  for (const intensity of [3, 4]) {
    expect(sees([lamp, barrier(5), actor('shade', 7, 1, { kind: 'dark', stacks: 3, intensity })], 5)).toBe(1);
  }
});

// ## TODO: Test Permutations
// - a sight-blocking barrier in a lit room is seen; in a dark one it is not
// - fire lights walls as light does
