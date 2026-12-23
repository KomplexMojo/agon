/**
 * Small hand-drawn levels for the winnable check (#304), as the artifacts core loads:
 * `#` wall, `.` floor, `S` spawn terrain, `E` exit terrain, `@` the delver on floor.
 */
import { createConfiguratorPersona } from "../../packages/runtime/src/personas/configurator/persona.js";
import { UNUSED_CLOCK } from "../../packages/runtime/src/personas/_shared/require-clock.js";

export const configurator = createConfiguratorPersona({ clock: UNUSED_CLOCK });

const TERRAIN = { "#": "wall", ".": "floor", "@": "floor", S: "spawn", E: "exit" };
const META = { runId: "winnable", createdAt: "2026-12-23T00:00:00.000Z", producedBy: "configurator" };
const pool = (current, regen = 0, max = current) => ({ current, max, regen });

export const hazard = (id, x, y, kind, { stacks = 1, intensity = 1, expression = "emit", mana = pool(999, 999), durability = pool(20) } = {}) => ({
  category: "hazard", id, position: { x, y }, vitals: { durability, mana },
  affinities: [{ kind, expression, stacks, intensity }], activeAffinityKey: `${kind}:${expression}`,
});
export const blocker = (id, x, y, durability = 4, regen = 0) => ({
  category: "barrier", id, position: { x, y }, vitals: { durability: pool(durability, regen) }, affinities: [],
});
export const potion = (id, x, y, key, delta) => ({
  category: "resource", id, position: { x, y }, vitals: { durability: pool(1) }, affinities: [],
  holdings: [{ id: `${id}-holding`, kind: "vital", permanenceMode: "consumable", claimedBy: null, vitals: [{ key, delta }] }],
});

/** `{ simConfig, initialState }` for a drawn map; `delver` overrides the delver's vitals and affinities. */
export function drawnLevel(rows, { delver = {}, others = [], objectives } = {}) {
  const width = rows[0].length;
  const height = rows.length;
  const terrain = rows.flatMap((row) => [...row].map((glyph) => TERRAIN[glyph]));
  const at = rows.join("").search(/[@S]/);
  const { vitals = {}, ...rest } = delver;
  const { actors, presentation } = configurator.normalizeActorRoster({
    dimensions: { width, height }, terrain,
    actors: [{
      category: "delver", id: "hero", position: { x: at % width, y: Math.floor(at / width) },
      motivations: ["user_controlled"],
      vitals: { health: pool(10), durability: pool(0), mana: pool(10), stamina: pool(20, 2), ...vitals },
      affinities: [], ...rest,
    }, ...others],
  });
  const simConfig = {
    schema: "agon/SimConfigArtifact", schemaVersion: 1, meta: { id: "sim", ...META }, seed: 0,
    layout: { kind: "grid", data: { width, height, terrain } },
    actionCosts: configurator.resolveActorTurnCosts({ movementStamina: configurator.assembleMovementStamina({ actors }) }),
    ...(objectives ? { objectives } : {}),
  };
  const initialState = {
    schema: "agon/InitialStateArtifact", schemaVersion: 1, meta: { id: "state", ...META },
    simConfigRef: { id: "sim", schema: "agon/SimConfigArtifact", schemaVersion: 1 }, actors, presentation,
  };
  return { simConfig, initialState };
}

export { pool };
