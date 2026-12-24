import type { createActorRegistry } from '../state/actor-registry.ts';
import type { ActorPosition, ActorAffinityEntry, ActorRecord, ActorRegistrySnapshot } from '../state/actor-types.ts';
import { affinityIntensity, affinityKey, equippedActorAffinities } from '../state/actor-inventory.ts';
import { AFFINITY_KIND_BY_CODE, AFFINITY_EXPRESSION_BY_CODE } from '../affinity-readers.ts';
import { getOppositeAffinityKind } from '../state/affinity.ts';
import { computeAffinityFalloff, computeAffinityRadius, cancelAffinityOverlap } from '../state/affinity-spatial.ts';
import { actorAffinityMagnitude, evaluateActorAffinityReceiver, getActorAffinityEffect, type ActorVitalChange } from './actor-affinity.ts';
import { changeActorVital } from '../state/actor-vitals.ts';
import { resolveActorExposures, type ActorExposureSource } from './actor-exposure.ts';
import { receiverAbsorbedAmount, receiverAffinityAmount } from './actor-receiver.ts';
import { litActorAffinities } from './actor-upkeep.ts';
import { soakTurns } from './actor-cast.ts';
import { lineOfSightSteps } from '../state/visibility.ts';

const KIND_CODES = Object.fromEntries(Object.entries(AFFINITY_KIND_BY_CODE).map(([code, name]) => [name, Number(code)]));
const EXPRESSION_CODES = Object.fromEntries(Object.entries(AFFINITY_EXPRESSION_BY_CODE).map(([code, name]) => [name, Number(code)]));
/**
 * One source's field on one tile. `stacks` is the range it was cast at and
 * `intensity` its strength (after any opposite cancellation); `falloff` is the
 * distance shape, 1 at the source easing to 0 at the edge.
 */
export interface ActorFieldCell extends ActorAffinityEntry { sourceId: string; position: ActorPosition; intensity: number; falloff: number;
  /** The field arrives from elsewhere at a sight-blocking actor (#991): it acts on that actor, and no sight rule reads it. */
  atSightBlocker?: true }
type Registry = ReturnType<typeof createActorRegistry>;

/** One field per lit slot: exposures are keyed by source and affinity. */
export function fieldSlotKey(sourceId: string, pair: Pick<ActorAffinityEntry, 'kind' | 'expression'>): string {
  return `${sourceId}|${pair.kind}:${pair.expression}`;
}

/** Receiver-local exposure, receiver rules applied, before vital routing. No mutation.
 * Vitals are whole numbers (#283): falloff and cancellation make the raw exposure
 * fractional, so it rounds to the nearest point here, the one place every field
 * affinity's exposure passes through. Half rounds up, so the weakest field still lands 1.
 */
export function actorFieldExposureAmount(receiver: ActorRecord, cell: ActorFieldCell, localCells: readonly ActorFieldCell[]): number {
  return Math.round(rawFieldExposureAmount(receiver, cell, localCells));
}

function rawFieldExposureAmount(receiver: ActorRecord, cell: ActorFieldCell, localCells: readonly ActorFieldCell[]): number {
  if (receiver.lifecycle !== 'alive' || receiver.id === cell.sourceId) return 0;
  const amount = cell.falloff * actorAffinityMagnitude(cell.expression, cell.intensity);
  return receiverAffinityAmount(receiver, cell, amount);
}

/** Receiver-local forecast from projected cells. Other receivers do not change it (#347).
 * A slot counts once however often its cell is listed. Does not project new fields.
 * A restoring steal is forecast whole: the receiver cannot see how much its source lacks (#537).
 */
export function previewActorFieldChanges(receiver: ActorRecord, localCells: readonly ActorFieldCell[]): ActorVitalChange[] {
  const actor: ActorRecord = JSON.parse(JSON.stringify(receiver));
  const counted = new Set<string>();
  const changes: ActorVitalChange[] = [];
  const change = (vital: ActorVitalChange['vital'], delta: number): number => {
    const actual = changeActorVital(actor, vital, delta);
    if (actual !== 0) changes.push({ actorId: actor.id, vital, delta: actual });
    return actual;
  };
  // Registry snapshots order sources by stable ID; forecasts preserve that order.
  const ordered = [...localCells].sort((left, right) => left.sourceId < right.sourceId ? -1 : left.sourceId > right.sourceId ? 1 : 0);
  for (const cell of ordered) {
    const slot = fieldSlotKey(cell.sourceId, cell);
    if (counted.has(slot)) continue;
    counted.add(slot);
    const amount = actorFieldExposureAmount(actor, cell, localCells);
    if (amount <= 0) continue;
    // #900: a lit draw takes up to its own magnitude into mana; the rest lands.
    const absorbed = cell.expression === 'emit' ? receiverAbsorbedAmount(actor, cell, amount) : 0;
    if (absorbed > 0) change('mana', absorbed);
    if (amount - absorbed > 0) {
      evaluateActorAffinityReceiver(cell.kind, cell.expression, amount - absorbed, actor.defeatVital, change);
    }
  }
  return changes;
}

/** What stops a field: `wall` gets none itself; `opaque` (walls and living sight-blockers) lets none past. */
interface FieldOcclusion { wall(cell: ActorPosition): boolean; opaque(cell: ActorPosition): boolean }

/**
 * Whether an emit/draw reaches `target` from `origin`: same supercover ray as sight and
 * casts. A wall gets no field, and cells behind a wall or sight-blocking actor get none
 * either (AK-10: light must not paint through a wall). The sight-blocker's own cell does
 * (#991, Darren, 2026-12-23): the field reaches the actor it meets and stops there, as a cast does.
 */
function fieldHasLineOfSight(origin: ActorPosition, target: ActorPosition, { wall, opaque }: FieldOcclusion): boolean {
  if (origin.x === target.x && origin.y === target.y) return true;
  if (wall(target)) return false;
  return lineOfSightSteps(origin, target).every(({ cell, corner }) => {
    if (corner && (opaque(corner[0]) || opaque(corner[1]))) return false;
    if (cell.x === target.x && cell.y === target.y) return true;
    return !opaque(cell);
  });
}

/** Walls and living sight-blockers on a registry snapshot: the field's occlusion map. */
function snapshotFieldOcclusion(snapshot: ActorRegistrySnapshot): FieldOcclusion {
  const { width, height } = snapshot.dimensions;
  const blockers = new Set(
    snapshot.actors
      .filter((actor) => actor.lifecycle === 'alive' && actor.capabilities.blocksSight)
      .map((actor) => `${actor.position.x},${actor.position.y}`),
  );
  const wall = (cell: ActorPosition) => cell.x < 0 || cell.y < 0 || cell.x >= width || cell.y >= height
    || snapshot.terrain[cell.y * width + cell.x] === 'wall';
  return { wall, opaque: (cell) => wall(cell) || blockers.has(`${cell.x},${cell.y}`) };
}

function projectedFalloff(
  actor: ActorRecord,
  pair: ActorAffinityEntry,
  position: ActorPosition,
  occlusion?: FieldOcclusion,
): number {
  const distance = Math.abs(actor.position.x - position.x) + Math.abs(actor.position.y - position.y);
  const expression = EXPRESSION_CODES[pair.expression];
  if (distance > computeAffinityRadius(expression, pair.stacks)) return 0;
  if (occlusion && !fieldHasLineOfSight(actor.position, position, occlusion)) return 0;
  return distance === 0 ? 1 : computeAffinityFalloff(distance, pair.stacks, expression);
}

type FieldSource = { actor: ActorRecord; pair: ActorAffinityEntry };
function activeFieldSources(actors: readonly ActorRecord[]): FieldSource[] {
  return [...actors].sort((left, right) => left.id < right.id ? -1 : left.id > right.id ? 1 : 0)
    .flatMap(actor => litActorAffinities(actor).map(pair => ({ actor, pair })));
}

/** Project a cell from the supplied actors, including hypothetical active equipment.
 * Reads only those actors; it cannot infer unobserved sources or apply a field pulse.
 * Without terrain, occlusion is not applied (open-floor forecast).
 */
export function projectActorFieldsAt(actors: readonly ActorRecord[], position: ActorPosition): ActorFieldCell[] {
  return projectSourcesAt(activeFieldSources(actors), position);
}

/** One cell's lasting fields on this board, stopped by its walls as the tick's own projection is (#1014). */
export function projectLastingFieldsAt(snapshot: ActorRegistrySnapshot, position: ActorPosition): ActorFieldCell[] {
  const actors = snapshot.actors.filter(actor => actor.lifecycle === 'alive');
  return projectSourcesAt(activeFieldSources(actors), position, snapshotFieldOcclusion(snapshot));
}

function sourceContributionsAt(
  sources: readonly FieldSource[],
  position: ActorPosition,
  occlusion?: FieldOcclusion,
): ActorFieldCell[] {
  return sources.flatMap(({ actor, pair }) => {
    const falloff = projectedFalloff(actor, pair, position, occlusion);
    return falloff > 0 ? [{ ...pair, sourceId: actor.id, position: { ...position }, intensity: affinityIntensity(pair), falloff }] : [];
  });
}

function projectSourcesAt(
  sources: readonly FieldSource[],
  position: ActorPosition,
  occlusion?: FieldOcclusion,
): ActorFieldCell[] {
  return resolveFieldOverlap(sourceContributionsAt(sources, position, occlusion));
}

/** Replace only this actor's contribution; other sources need not be visible actors. */
export function projectActorEquipmentFields(actor: ActorRecord, position: ActorPosition,
  contributions: readonly ActorFieldCell[]): ActorFieldCell[] {
  const others = contributions.filter(cell => cell.sourceId !== actor.id
    && cell.position.x === position.x && cell.position.y === position.y);
  return resolveFieldOverlap([...others, ...sourceContributionsAt(activeFieldSources([actor]), position)]);
}

/** One cell's fields from raw source contributions, opposite pairs cancelled: the tick's own rule. Pure. */
export function resolveActorFieldOverlap(contributions: readonly ActorFieldCell[]): ActorFieldCell[] {
  return resolveFieldOverlap(contributions);
}

function resolveFieldOverlap(contributions: readonly ActorFieldCell[]): ActorFieldCell[] {
  const emitters = new Map<number, ActorFieldCell>();
  const draws: ActorFieldCell[] = [];
  const ordered = [...contributions].sort((a, b) => a.sourceId < b.sourceId ? -1 : a.sourceId > b.sourceId ? 1 : 0);
  for (const contribution of ordered) {
    const cell = { ...contribution, position: { ...contribution.position } };
    const code = KIND_CODES[cell.kind];
    if (cell.expression === 'draw') draws.push(cell);
    else if (!emitters.has(code) || strongerField(cell, emitters.get(code)!)) emitters.set(code, cell);
  }
  for (const [code, source] of emitters) {
    const opposite = getOppositeAffinityKind(code);
    const target = emitters.get(opposite);
    if (!target || opposite <= code) continue;
    const net = cancelAffinityOverlap(source.intensity, target.intensity);
    source.intensity = net.sourceIntensity; target.intensity = net.targetIntensity;
  }
  return [...emitters.values(), ...draws].filter(cell => cell.intensity > 0 && cell.falloff > 0);
}

/** The stronger of two same-kind fields on a tile: more intensity, then less falloff lost. */
function strongerField(cell: ActorFieldCell, current: ActorFieldCell): boolean {
  return cell.intensity !== current.intensity ? cell.intensity > current.intensity : cell.falloff > current.falloff;
}

/**
 * #461: the one-turn fields of push casts that met no actor this tick, as push cells at full
 * strength on every cell they crossed, from casters still alive; and #421's creeping fields,
 * one cell each. They resolve with the lasting fields: same overlap, same receiver rules,
 * the push's own effect.
 */
function trailContributions(snapshot: ActorRegistrySnapshot, actors: readonly ActorRecord[]): ActorFieldCell[] {
  const alive = new Set(actors.map(actor => actor.id));
  const cells = [
    ...(snapshot.castTrails ?? []).flatMap(trail => trail.cells.map(cell => ({ ...trail, cell }))),
    ...(snapshot.spreadEmbers ?? []).filter(ember => !ember.fresh).map(ember => ({ ...ember, cell: ember.position })),
  ];
  return cells.filter(entry => alive.has(entry.sourceId)).map(entry => ({
    kind: entry.kind, expression: 'push' as const, stacks: entry.stacks, intensity: entry.intensity,
    sourceId: entry.sourceId, position: { x: entry.cell.x, y: entry.cell.y }, falloff: 1,
  }));
}

/**
 * Project lasting fields from an already-detached registry snapshot.
 * Iterates each source's Manhattan diamond (and cast trails), not the whole board —
 * O(sources · r²) instead of O(width · height · sources). Occlusion unchanged (AK-10).
 */
export function projectActorFieldsFromSnapshot(snapshot: ActorRegistrySnapshot): {
  fields: ActorFieldCell[]; contributions: ActorFieldCell[]; sources: ActorExposureSource[];
} {
  const { width, height } = snapshot.dimensions;
  const actors = snapshot.actors.filter(actor => actor.lifecycle === 'alive');
  const sources = activeFieldSources(actors);
  const occlusion = snapshotFieldOcclusion(snapshot);
  const trails = trailContributions(snapshot, actors);
  const exposures = new Map(sources.map(({ actor, pair }) => [fieldSlotKey(actor.id, pair), {
    sourceId: actor.id, affinityKey: affinityKey(pair), budget: actorAffinityMagnitude(pair.expression, affinityIntensity(pair)), targets: [],
  } as ActorExposureSource]));
  for (const trail of trails) {
    // One caster's trails and embers share a slot; each receiver takes the one it stands in at its own strength (#1014).
    const slot = fieldSlotKey(trail.sourceId, trail);
    const budget = actorAffinityMagnitude(trail.expression, trail.intensity);
    const shared = exposures.get(slot);
    if (shared) shared.budget = Math.max(shared.budget, budget);
    else exposures.set(slot, { sourceId: trail.sourceId, affinityKey: affinityKey(trail), budget, targets: [],
      cast: { kind: trail.kind, expression: trail.expression, stacks: trail.stacks, intensity: trail.intensity } });
  }

  const actorsByCell = new Map<string, ActorRecord[]>();
  for (const actor of actors) {
    const key = `${actor.position.x},${actor.position.y}`;
    const at = actorsByCell.get(key);
    if (at) at.push(actor);
    else actorsByCell.set(key, [actor]);
  }

  const contribByCell = new Map<string, ActorFieldCell[]>();
  const addContribution = (cell: ActorFieldCell) => {
    const key = `${cell.position.x},${cell.position.y}`;
    const at = contribByCell.get(key);
    if (at) at.push(cell);
    else contribByCell.set(key, [cell]);
  };

  for (const { actor, pair } of sources) {
    const expression = EXPRESSION_CODES[pair.expression];
    const radius = computeAffinityRadius(expression, pair.stacks);
    const ox = actor.position.x;
    const oy = actor.position.y;
    for (let dy = -radius; dy <= radius; dy += 1) {
      for (let dx = -radius; dx <= radius; dx += 1) {
        if (Math.abs(dx) + Math.abs(dy) > radius) continue;
        const x = ox + dx;
        const y = oy + dy;
        if (x < 0 || y < 0 || x >= width || y >= height) continue;
        const position = { x, y };
        const falloff = projectedFalloff(actor, pair, position, occlusion);
        if (falloff > 0) {
          addContribution({
            ...pair, sourceId: actor.id, position, intensity: affinityIntensity(pair), falloff,
            ...((dx !== 0 || dy !== 0) && occlusion.opaque(position) ? { atSightBlocker: true as const } : {}),
          });
        }
      }
    }
  }
  for (const trail of trails) addContribution(trail);

  const fields: ActorFieldCell[] = [];
  const contributions: ActorFieldCell[] = [];
  // Board order (y-major, then x) keeps contribution/field order deterministic for tests.
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const local = contribByCell.get(`${x},${y}`);
      if (!local || local.length === 0) continue;
      contributions.push(...local);
      const cells = resolveFieldOverlap(local);
      fields.push(...cells);
      for (const receiver of actorsByCell.get(`${x},${y}`) ?? []) {
        for (const cell of cells) {
          const slot = fieldSlotKey(cell.sourceId, cell);
          let amount = actorFieldExposureAmount(receiver, cell, cells);
          if (cell.expression === 'push') {
            const strongest = Math.max(...local.filter(from => fieldSlotKey(from.sourceId, from) === slot).map(from => from.intensity));
            amount = Math.min(amount, actorAffinityMagnitude('push', strongest));
          }
          if (amount > 0) exposures.get(slot)!.targets.push({ targetId: receiver.id, amount });
        }
      }
    }
  }
  return { fields, contributions, sources: [...exposures.values()] };
}

/** Current-position projection. No equipment, vitality, or historical field mutation.
 * Walls and sight-blocking actors stop reach (same supercover ray as sight/casts).
 */
export function projectActorFields(registry: Pick<Registry, 'snapshot'>): {
  fields: ActorFieldCell[]; contributions: ActorFieldCell[]; sources: ActorExposureSource[];
} {
  return projectActorFieldsFromSnapshot(registry.snapshot());
}

/**
 * #420: who stands in a `soak`-trait emit field and takes something from it (the exposure the
 * tick's own rule computes, after opposite cancellation and receiver rules), and for how many
 * turns: the field's net intensity on that cell. A source never soaks itself. Read-only.
 */
export function readActorFieldSoaks(registry: Pick<Registry, 'snapshot'>, fields: readonly ActorFieldCell[]): { actorId: string; turns: number }[] {
  const soaks = new Map<string, number>();
  for (const receiver of registry.snapshot().actors.filter(actor => actor.lifecycle === 'alive')) {
    const local = fields.filter(cell => cell.position.x === receiver.position.x && cell.position.y === receiver.position.y);
    for (const cell of local) {
      const turns = cell.expression === 'emit' ? soakTurns(cell, Math.round(cell.intensity)) : 0;
      if (turns > 0 && actorFieldExposureAmount(receiver, cell, local) > 0) {
        soaks.set(receiver.id, Math.max(soaks.get(receiver.id) ?? 0, turns));
      }
    }
  }
  return [...soaks].map(([actorId, turns]) => ({ actorId, turns }));
}

/** One field pass; Moderator remains responsible for calling once after ordered actions. */
export function resolveActorFields(registry: Registry) {
  const projection = projectActorFields(registry);
  const pending = new Map(projection.sources.map(source => [`${source.sourceId}|${source.affinityKey}`, source]));
  const result = resolveActorExposures(registry, projection.sources);
  // Re-observe after immediate defeats; this projects state without applying a second pulse. A cell
  // opened by a barrier that fell in this pass (#991) was not reached by it, so it reports nothing yet.
  const cellKey = (field: ActorFieldCell) => `${fieldSlotKey(field.sourceId, field)}@${field.position.x},${field.position.y}`;
  const reached = new Set(projection.fields.map(cellKey));
  return { ...result, fields: projectActorFields(registry).fields.filter(field => reached.has(cellKey(field))
    && (pending.get(fieldSlotKey(field.sourceId, field))?.budget ?? 0) > 0) };
}

/** Net intensity one side of an opposed pair must win by on an actor's tile to overwhelm it (#289, #340). */
export const OVERWHELM_NET_INTENSITY = 2;
/** Regen multiplier when a harmful (damaging) affinity overwhelms: regen of its vital stops. */
export const OVERWHELM_HARM_REGEN_SCALE = 0;
/** Regen multiplier when a restoring affinity overwhelms: regen of its vital doubles. */
export const OVERWHELM_RESTORE_REGEN_SCALE = 2;

export interface ActorOverwhelm { actorId: string; kind: string; vital: string; regenScale: number }

/**
 * Overwhelm (maintainer, 2026-10-15, #289), one rule for every opposed pair: when an
 * emitted affinity from OTHER sources beats its opposite on an actor's tile by
 * `OVERWHELM_NET_INTENSITY` or more (the opposite counted from every source, the actor's
 * own included), the actor's regen of that affinity's vital is scaled for this turn:
 * stopped when the affinity's emit damages (`MATRIX`), doubled when it restores. Each
 * side is the strongest single source's intensity of that kind reaching the tile, as in
 * cancellation (#290). An actor's own emission never overwhelms it. Read-only.
 */
export function readActorOverwhelms(registry: Pick<Registry, 'snapshot'>): ActorOverwhelm[] {
  const snapshot = registry.snapshot();
  const actors = snapshot.actors.filter(actor => actor.lifecycle === 'alive');
  const sources = activeFieldSources(actors).filter(({ pair }) => pair.expression === 'emit');
  const occlusion = snapshotFieldOcclusion(snapshot);
  const out: ActorOverwhelm[] = [];
  for (const actor of actors) {
    const local = sourceContributionsAt(sources, actor.position, occlusion);
    const strongest = (kind: string, includeSelf: boolean) => Math.max(0, ...local
      .filter(cell => cell.kind === kind && (includeSelf || cell.sourceId !== actor.id)).map(cell => cell.intensity));
    for (const kind of new Set(local.map(cell => cell.kind))) {
      const opposite = AFFINITY_KIND_BY_CODE[getOppositeAffinityKind(KIND_CODES[kind])];
      if (!opposite || strongest(kind, false) - strongest(opposite, true) < OVERWHELM_NET_INTENSITY) continue;
      const effect = getActorAffinityEffect(kind as ActorAffinityEntry['kind'], 'emit');
      out.push({ actorId: actor.id, kind, vital: effect.vital,
        regenScale: effect.operation === 'restore' ? OVERWHELM_RESTORE_REGEN_SCALE : OVERWHELM_HARM_REGEN_SCALE });
    }
  }
  return out;
}
