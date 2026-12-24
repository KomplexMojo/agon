import { createActorRegistry } from '../../../core-ts/src/state/actor-registry.ts';
import { createActorTurn } from '../../../core-ts/src/rules/actor-turn.ts';
import { INITIAL_STATE_SCHEMA, SIM_CONFIG_SCHEMA, ACTOR_PRESENTATION_CATEGORIES, MINION_ROLES } from '../contracts/artifacts.ts';
import { createAllocatorPersona } from '../personas/allocator/persona.js';
import { UNUSED_CLOCK } from '../personas/_shared/require-clock.js';

// Legacy cast-price tables are translated by the Allocator, which owns prices (#279).
const allocator = createAllocatorPersona({ clock: UNUSED_CLOCK });

function plain(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && [Object.prototype, null].includes(Object.getPrototypeOf(value));
}

function artifact(value, schema) {
  if (!plain(value) || value.schema !== schema || value.schemaVersion !== 1
    || typeof value.meta?.id !== 'string' || !value.meta.id.trim()) {
    throw new Error(`invalid artifact envelope: expected ${schema} version 1 with metadata ID`);
  }
}

/** Load normalized artifacts only. Authoring, defaults and placement belong to Configurator. */
export function initializeCoreFromArtifacts({ simConfig, initialState } = {}) {
  artifact(simConfig, SIM_CONFIG_SCHEMA);
  artifact(initialState, INITIAL_STATE_SCHEMA);
  const ref = initialState.simConfigRef;
  if (ref?.id !== simConfig.meta.id || ref?.schema !== SIM_CONFIG_SCHEMA || ref?.schemaVersion !== 1) {
    throw new Error('initial-state simConfigRef does not identify the supplied config');
  }
  const layout = simConfig.layout;
  const data = layout?.data;
  if (layout?.kind !== 'grid' || !plain(data)
    || ['hazards', 'resources', 'actors', 'tiles', 'kinds'].some(key => Object.hasOwn(data, key))) {
    throw new Error('expected normalized grid terrain without category storage');
  }
  if (Object.keys(initialState).some(key => !['schema', 'schemaVersion', 'meta', 'simConfigRef', 'actors', 'presentation', 'strategies', 'escorts', 'leaders', 'temperaments', 'baits'].includes(key))) {
    throw new Error('unexpected initial-state fields');
  }
  const registry = createActorRegistry({ dimensions: { width: data.width, height: data.height },
    terrain: data.terrain, actors: initialState.actors });
  const actors = registry.snapshot().actors;
  const presentation = initialState.presentation;
  if (!plain(presentation) || Object.keys(presentation).length !== actors.length
    || actors.some(actor => !Object.hasOwn(presentation, actor.id)
      || !plain(presentation[actor.id])
      || Object.keys(presentation[actor.id]).some(key => !['category', 'tokenCost', 'minionRole'].includes(key))
      || !ACTOR_PRESENTATION_CATEGORIES.includes(presentation[actor.id].category))) {
    throw new Error('presentation must contain exactly one valid category per actor ID');
  }
  // #976: what the level paid for an actor, when it is known. Display only; core never reads it.
  for (const [id, entry] of Object.entries(presentation)) {
    if (Object.hasOwn(entry, 'tokenCost') && (!Number.isSafeInteger(entry.tokenCost) || entry.tokenCost < 0)) {
      throw new Error(`presentation of ${id}: tokenCost must be a whole number, 0 or more`);
    }
    // #977: display only too; a role belongs to an actor that follows a leader.
    if (Object.hasOwn(entry, 'minionRole') && (!MINION_ROLES.includes(entry.minionRole)
      || actors.find(actor => actor.id === id)?.minionOf === undefined)) {
      throw new Error(`presentation of ${id}: minionRole must be one of ${MINION_ROLES.join(', ')}, on a minion`);
    }
  }
  // Strategies (Phase 2b) are the Actor's to read; the loader only checks whose they are.
  // What a strategy means, and its shape, are checked by the Actor (normalizeActorStrategy).
  const strategies = initialState.strategies;
  if (strategies !== undefined && (!plain(strategies)
    || Object.keys(strategies).some(id => !actors.some(actor => actor.id === id) || !plain(strategies[id])))) {
    throw new Error('strategies must map actor IDs in this level to strategy objects');
  }
  // Escorts (#251), likewise the Actor's to read: the loader checks only whose they are.
  const escorts = initialState.escorts;
  if (escorts !== undefined && (!plain(escorts)
    || Object.keys(escorts).some(id => !actors.some(actor => actor.id === id) || !plain(escorts[id])))) {
    throw new Error('escorts must map actor IDs in this level to escort objects');
  }
  // #408: what a leader pays per minion per turn is the Allocator's rate, never the artifact's.
  // #408: the bonds, likewise; core reads `minionOf` on the records, so the map must agree with them.
  const leaders = initialState.leaders;
  if (leaders !== undefined && (!plain(leaders)
    || Object.entries(leaders).some(([id, leader]) => actors.find(actor => actor.id === id)?.minionOf !== leader)
    || actors.some(actor => actor.minionOf !== undefined && leaders[actor.id] !== actor.minionOf))) {
    throw new Error('leaders must map each minion in this level to the leader on its record');
  }
  // #1097: ambush baits, the Actor's to read: the loader checks only that everyone named is in the level.
  const baits = initialState.baits;
  const present = new Set(actors.map(actor => actor.id));
  if (baits !== undefined && (!plain(baits) || Object.entries(baits).some(([id, resources]) =>
    !present.has(id) || !Array.isArray(resources) || resources.some(resource => !present.has(resource))))) {
    throw new Error('baits must map guards in this level to lists of resources in it');
  }
  const costs = { ...allocator.castPricesFromLegacyTiers(simConfig.actionCosts),
    minionUpkeep: allocator.pricing.minionUpkeepMana() };
  const castPrices = plain(costs) ? costs.castManaBase : undefined;
  if (!plain(costs) || !plain(castPrices) || !plain(costs.movementStamina)) {
    throw new Error('missing normalized action costs');
  }
  // Validate authored cost values with core without resolving any action/field phase.
  createActorTurn(registry, 0, costs);
  for (const actor of actors) {
    if (actor.capabilities.canMove && !Object.hasOwn(costs.movementStamina, actor.id)) {
      throw new Error(`missing movement stamina cost for actor ${actor.id}`);
    }
    for (const pair of actor.affinities) {
      const key = `${pair.kind}:${pair.expression}`;
      if (!Object.hasOwn(castPrices, key)) throw new Error(`missing authored cast costs for ${key}`);
    }
  }
  return { registry, costs: structuredClone(costs), presentation: structuredClone(presentation) };
}
