/**
 * Sandbox MCP tools — M2 + M3
 *
 * agon_sandbox_create: Create a SandboxSessionArtifact with budget enforcement.
 *   Produces a session envelope that indexes the BudgetReceiptArtifact and
 *   establishes room configuration. Foundation for Phaser rendering.
 *
 * agon_sandbox_place: Place and configure an entity in an existing sandbox session.
 *   Builds or updates SimConfig, InitialState, and ResourceBundle artifacts.
 *   Reuses the existing session's room dimensions for bounds checking.
 */

import { readFile, writeFile, mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { resolve, join, dirname } from "node:path";
import {
  validateSandboxSession,
  SANDBOX_SESSION_SCHEMA,
} from "../../../../runtime/src/contracts/sandbox-session.mjs";
import { createDefaultResourceBundleArtifact } from "../../../../runtime/src/render/resource-bundle.js";
import {
  booleanSchema,
  createHandlerTool,
  integerSchema,
  pathSchema,
  stringArraySchema,
  stringSchema,
  withCommonOutput,
} from "./shared.mjs";
import {
  ACTION_SCHEMA,
  ACTION_SEQUENCE_SCHEMA,
  BUDGET_ARTIFACT_SCHEMA,
} from "../../../../runtime/src/contracts/artifacts.ts";
import { createConfiguratorPersona } from "../../../../runtime/src/personas/configurator/persona.js";
import { createAllocatorPersona, evaluateConfiguratorSpend } from "../../../../runtime/src/personas/allocator/persona.js";

// ---------------------------------------------------------------------------
// Local I/O helpers (self-contained — no dependency on agon-impl.mjs)
// ---------------------------------------------------------------------------

async function readJson(filePath) {
  const text = await readFile(filePath, "utf8");
  return JSON.parse(text);
}

async function writeJson(filePath, value) {
  await mkdir(dirname(filePath), { recursive: true });
  await writeFile(filePath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

function isNonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function makeId(prefix) {
  const rand = Math.random().toString(36).slice(2, 8);
  return `${prefix}_${Date.now().toString(36)}_${rand}`;
}

function toRef(artifact) {
  return {
    id: artifact.meta?.id || makeId("artifact"),
    schema: artifact.schema,
    schemaVersion: artifact.schemaVersion,
  };
}

// ---------------------------------------------------------------------------
// Core sandbox-create logic (shared by both MCP handler and CLI command)
// ---------------------------------------------------------------------------

/**
 * Create a SandboxSessionArtifact with budget enforcement.
 *
 * @param {object} options
 * @param {string} [options.budgetReceipt]    Absolute path to BudgetReceiptArtifact JSON.
 * @param {string} [options.budget]           Absolute path to BudgetArtifact JSON (alternative).
 * @param {number} [options.width]            Default room width in tiles (default: 10).
 * @param {number} [options.height]           Default room height in tiles (default: 10).
 * @param {string[]} [options.entityCategories] Entity categories to enable.
 * @param {string} [options.runId]            Run ID override.
 * @param {string} [options.createdAt]        ISO timestamp override.
 * @param {string} [options.outDir]           Output directory override.
 * @returns {Promise<object>} Structured result with ok, sandboxId, runId, outDir, rooms, artifacts.
 */
export async function executeSandboxCreate({
  budgetReceipt,
  budget,
  width,
  height,
  entityCategories,
  runId: runIdInput,
  createdAt: createdAtInput,
  outDir: outDirInput,
} = {}) {
  // Budget inputs are required — one of receipt or budget artifact must be present
  if (!isNonEmptyString(budgetReceipt) && !isNonEmptyString(budget)) {
    return {
      ok: false,
      command: "sandbox-create",
      error: "sandbox-create requires budgetReceipt or budget.",
      budgetRequired: true,
    };
  }

  const runId = isNonEmptyString(runIdInput) ? runIdInput.trim() : makeId("sandbox_run");
  const createdAt = isNonEmptyString(createdAtInput)
    ? createdAtInput.trim()
    : new Date().toISOString();

  // Room dimensions (default 10×10)
  const roomWidth = Number.isInteger(Number(width)) && Number(width) > 0 ? Number(width) : 10;
  const roomHeight = Number.isInteger(Number(height)) && Number(height) > 0 ? Number(height) : 10;
  const outDir = isNonEmptyString(outDirInput)
    ? outDirInput
    : resolve(process.cwd(), "artifacts", "sandbox", runId);

  // #277: receipts are the Allocator's. A supplied receipt is judged by it; a budget is spent by
  // it on the room's floor, and the receipt it issues is written and referenced.
  const allocator = createAllocatorPersona({ clock: () => createdAt });
  let budgetReceiptRef;
  let issued = null;

  if (isNonEmptyString(budgetReceipt)) {
    let receipt;
    try {
      receipt = await readJson(budgetReceipt);
    } catch (err) {
      return {
        ok: false,
        command: "sandbox-create",
        error: `Cannot read budget receipt: ${err.message}`,
      };
    }
    const verdict = allocator.assessReceiptForUse(receipt);
    if (!verdict.ok) {
      return { ok: false, command: "sandbox-create", error: verdict.error, ...(verdict.budgetInsufficient ? { budgetInsufficient: true } : {}) };
    }
    budgetReceiptRef = toRef(receipt);
  } else {
    let budgetArtifact;
    try {
      budgetArtifact = await readJson(budget);
    } catch (err) {
      return {
        ok: false,
        command: "sandbox-create",
        error: `Cannot read budget artifact: ${err.message}`,
      };
    }
    if (budgetArtifact.schema !== BUDGET_ARTIFACT_SCHEMA) {
      return {
        ok: false,
        command: "sandbox-create",
        error: `Expected agon/BudgetArtifact, got ${budgetArtifact.schema || "unknown"}`,
      };
    }
    const tokens = budgetArtifact.budget?.tokens;
    if (!Number.isInteger(tokens) || tokens <= 0) {
      return {
        ok: false,
        command: "sandbox-create",
        error: `Budget insufficient: tokens=${tokens}`,
        budgetInsufficient: true,
      };
    }
    const priceList = allocator.pricing.priceList();
    const meta = (prefix) => ({ id: `${prefix}_${runId}`, runId, createdAt, producedBy: "sandbox-create" });
    const { receipt } = evaluateConfiguratorSpend({
      budget: budgetArtifact,
      priceList,
      layout: { width: roomWidth, height: roomHeight, terrain: boxedTerrain(roomWidth, roomHeight) },
      actors: [],
      proposalMeta: meta("spend_proposal"),
      receiptMeta: meta("budget_receipt"),
    });
    if (receipt.status !== "approved") {
      return {
        ok: false,
        command: "sandbox-create",
        error: `Budget insufficient: the Allocator denied the room (cost ${receipt.totalCost}, remaining ${receipt.remaining})`,
        budgetInsufficient: true,
      };
    }
    issued = { receipt, priceList };
    budgetReceiptRef = toRef(receipt);
  }

  // Entity categories (optional)
  const cats = Array.isArray(entityCategories)
    ? entityCategories.map((c) => String(c).trim()).filter(Boolean)
    : [];

  const sandboxId = `sandbox_session_${runId}`;

  const session = {
    schema: SANDBOX_SESSION_SCHEMA,
    schemaVersion: 1,
    meta: {
      id: sandboxId,
      runId,
      createdAt,
      producedBy: "sandbox-create",
    },
    rooms: [{ id: "room_default", width: roomWidth, height: roomHeight }],
    artifacts: { budgetReceiptRef },
    ...(cats.length > 0 ? { entityCategories: cats } : {}),
  };

  // Validate before writing
  const validation = validateSandboxSession(session);
  if (!validation.ok) {
    return {
      ok: false,
      command: "sandbox-create",
      error: `Session validation failed: ${validation.errors.join("; ")}`,
    };
  }

  await mkdir(outDir, { recursive: true });
  if (issued) {
    await writeJson(join(outDir, "price-list.json"), issued.priceList);
    await writeJson(join(outDir, "budget-receipt.json"), issued.receipt);
  }
  await writeJson(join(outDir, "sandbox-session.json"), session);

  return {
    ok: true,
    command: "sandbox-create",
    sandboxId,
    runId,
    outDir,
    rooms: session.rooms,
    artifacts: session.artifacts,
    ...(cats.length > 0 ? { entityCategories: cats } : {}),
  };
}

// ---------------------------------------------------------------------------
// Entity placement helpers (M3)
// ---------------------------------------------------------------------------

const ALLOWED_ENTITY_TYPES = new Set(["delver", "warden", "hazard", "resource"]);

function boxedTerrain(width, height) {
  const terrain = [];
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      terrain.push(x === 0 || y === 0 || x === width - 1 || y === height - 1 ? "wall" : "floor");
    }
  }
  return terrain;
}

function sandboxConfigurator(createdAt) {
  return createConfiguratorPersona({ clock: () => createdAt });
}

function seedAuthoredActor(configurator, actor) {
  const request = configurator.prepareAuthoredActor(actor);
  configurator.authorCandidates.applyViabilityDerivedVitalRequirements(request);
  configurator.authorCandidates.applyMotivationDerivedVitalRequirements(request);
  configurator.authorCandidates.applyAffinityDerivedVitalRequirements(request);
  return request;
}

function authoredActorsFromState(configurator, initialState) {
  const presentation = initialState?.presentation ?? {};
  const actors = Array.isArray(initialState?.actors) ? initialState.actors : [];
  return actors.map((actor) => {
    const category = actor.category || presentation[actor.id]?.category;
    return seedAuthoredActor(configurator, category ? { ...actor, category } : actor);
  });
}

function buildSandboxActorRequest(configurator, entityType, spec, position) {
  if (spec.tier !== undefined || spec.stat !== undefined || spec.dropRate !== undefined) {
    throw new Error("invalid unified actor definition");
  }
  const request = {
    category: entityType,
    id: isNonEmptyString(spec.id) ? spec.id : `${entityType}_1`,
    position,
  };
  if (isNonEmptyString(spec.motivation)) request.motivations = [spec.motivation];
  if (isNonEmptyString(spec.affinity) && isNonEmptyString(spec.expression)) {
    const stacks = Number.isFinite(Number(spec.stacks)) ? Number(spec.stacks) : 1;
    request.affinities = [{ kind: spec.affinity, expression: spec.expression, stacks }];
    request.activeAffinityKey = `${spec.affinity}:${spec.expression}`;
  }
  const capabilities = {};
  if (spec.blocking === "true" || spec.blocking === "1") capabilities.blocksMovement = true;
  if (spec.blocking === "false" || spec.blocking === "0") capabilities.blocksMovement = false;
  if (Object.keys(capabilities).length > 0) request.capabilities = capabilities;
  if (isNonEmptyString(spec.permanenceMode) && isNonEmptyString(spec.vital)) {
    request.holdings = [
      {
        id: request.id,
        kind: "vital",
        permanenceMode: spec.permanenceMode,
        claimedBy: null,
        vitals: [{ key: spec.vital, delta: Number(spec.delta) || 0 }],
      },
    ];
  }
  const seeded = seedAuthoredActor(configurator, request);
  const hasStamina =
    spec.staminaCurrent !== undefined || spec.staminaMax !== undefined || spec.staminaRegen !== undefined;
  if (hasStamina) {
    const current = Number.isFinite(Number(spec.staminaCurrent))
      ? Number(spec.staminaCurrent)
      : seeded.vitals?.stamina?.current ?? 0;
    const max =
      spec.staminaMax !== undefined
        ? Number(spec.staminaMax)
        : Number.isFinite(Number(spec.staminaCurrent))
          ? Number(spec.staminaCurrent)
          : seeded.vitals?.stamina?.max ?? current;
    const regen = Number.isFinite(Number(spec.staminaRegen))
      ? Number(spec.staminaRegen)
      : seeded.vitals?.stamina?.regen ?? 0;
    seeded.vitals = {
      ...seeded.vitals,
      stamina: { current, max, regen },
    };
  }
  return seeded;
}

function rebuildSandboxArtifacts({
  configurator,
  runId,
  createdAt,
  width,
  height,
  actors,
  existingSimConfig,
  existingInitialState,
  movementStamina,
}) {
  const terrain = boxedTerrain(width, height);
  const simConfig = configurator.buildSimConfigArtifact({
    meta: existingSimConfig?.meta ?? {
      id: `sim-config-${runId}`,
      runId,
      createdAt,
      producedBy: "sandbox-place",
    },
    // No Director drafts a sandbox plan, so the sandbox names none (#277).
    planRef: existingSimConfig?.planRef,
    layout: { width, height, terrain },
    movementStamina: configurator.assembleMovementStamina({ actors, movementStamina }),
  });
  const initialState = configurator.buildInitialStateArtifact({
    meta: existingInitialState?.meta ?? {
      id: `initial-state-${runId}`,
      runId,
      createdAt,
      producedBy: "sandbox-place",
    },
    simConfigRef: toRef(simConfig),
    dimensions: { width, height },
    terrain,
    actors,
  });
  return { simConfig, initialState };
}

/**
 * Parse a semicolon-delimited spec string into a key-value object.
 * e.g. "id=hazard_fire;x=4;y=4;affinity=fire" → { id: "hazard_fire", x: "4", y: "4", affinity: "fire" }
 */
function parseEntitySpec(specString) {
  const spec = {};
  for (const part of String(specString).split(";")) {
    const eqIdx = part.indexOf("=");
    if (eqIdx === -1) continue;
    const key = part.slice(0, eqIdx).trim();
    const val = part.slice(eqIdx + 1).trim();
    if (key) spec[key] = val;
  }
  return spec;
}

/**
 * Build a full visual ResourceBundleArtifact for sandbox use.
 * Uses the same createDefaultResourceBundleArtifact path as the normal build
 * so icon mappings are present and the card builder palette shows real sprites.
 */
function buildVisualResourceBundle({ runId, createdAt }) {
  return createDefaultResourceBundleArtifact({
    createMeta: ({ producedBy }) => ({
      id: `resource-bundle-${runId}`,
      runId,
      createdAt,
      producedBy,
    }),
    runId,
    producedBy: "sandbox-place",
    emitVisualAssets: true,
  });
}

// ---------------------------------------------------------------------------
// executeSandboxPlace — shared logic used by MCP handler and CLI command
// ---------------------------------------------------------------------------

/**
 * Place an entity in an existing sandbox session.
 *
 * - Loads (or creates) SimConfig and InitialState artifacts in the session's directory.
 * - Performs bounds checking against the room dimensions in the session.
 * - Adds or replaces the actor in InitialState.
 * - Creates a minimal ResourceBundle placeholder if one doesn't exist.
 * - Persists all artifacts and updates the session's artifacts index.
 *
 * @param {object} options
 * @param {string} options.session      Absolute path to sandbox-session.json.
 * @param {string} options.entityType   Entity type (delver|warden|hazard|resource).
 * @param {string} options.spec         Semicolon-delimited spec string.
 * @returns {Promise<object>}
 */
export async function executeSandboxPlace({ session: sessionPath, entityType, spec } = {}) {
  // Validate required inputs
  if (!isNonEmptyString(sessionPath)) {
    return { ok: false, command: "sandbox-place", error: "sandbox-place requires session path." };
  }
  if (!isNonEmptyString(entityType) || !ALLOWED_ENTITY_TYPES.has(entityType)) {
    return {
      ok: false,
      command: "sandbox-place",
      error: `entityType must be one of: ${Array.from(ALLOWED_ENTITY_TYPES).join(", ")}`,
    };
  }
  if (!isNonEmptyString(spec)) {
    return { ok: false, command: "sandbox-place", error: "sandbox-place requires spec string." };
  }

  // Load the sandbox session
  let session;
  try {
    session = await readJson(sessionPath);
  } catch (err) {
    return {
      ok: false,
      command: "sandbox-place",
      error: `Cannot read session file: ${err.message}`,
    };
  }
  if (session.schema !== SANDBOX_SESSION_SCHEMA) {
    return {
      ok: false,
      command: "sandbox-place",
      error: `Expected ${SANDBOX_SESSION_SCHEMA}, got ${session.schema || "unknown"}`,
    };
  }

  // Parse and validate the entity spec
  const parsedSpec = parseEntitySpec(spec);
  const x = Number(parsedSpec.x);
  const y = Number(parsedSpec.y);
  if (!Number.isInteger(x) || !Number.isInteger(y)) {
    return {
      ok: false,
      command: "sandbox-place",
      error: `spec must include integer x and y fields, got x=${parsedSpec.x} y=${parsedSpec.y}`,
    };
  }

  // Bounds check against room dimensions
  const room = Array.isArray(session.rooms) ? session.rooms[0] : null;
  if (!room || !Number.isInteger(room.width) || !Number.isInteger(room.height)) {
    return { ok: false, command: "sandbox-place", error: "Session room dimensions are invalid." };
  }
  if (x < 0 || x >= room.width || y < 0 || y >= room.height) {
    return {
      ok: false,
      command: "sandbox-place",
      error: `Position ${x},${y} is out of bounds for room ${room.width}×${room.height}`,
      outOfBounds: true,
    };
  }

  // Resolve output directory from session path
  const sessionDir = dirname(sessionPath);
  const runId = session.meta?.runId || makeId("sandbox_run");
  const createdAt = new Date().toISOString();

  // Load existing artifacts for meta/roster reuse, then rebuild through Configurator.
  const simConfigPath = join(sessionDir, "sim-config.json");
  let existingSimConfig = null;
  if (existsSync(simConfigPath)) {
    try {
      existingSimConfig = await readJson(simConfigPath);
    } catch {
      existingSimConfig = null;
    }
  }

  const initialStatePath = join(sessionDir, "initial-state.json");
  let existingInitialState = null;
  if (existsSync(initialStatePath)) {
    try {
      existingInitialState = await readJson(initialStatePath);
    } catch {
      existingInitialState = null;
    }
  }

  // Load or create ResourceBundle. Upgrade minimal bundles (no icon mappings) to visual bundles
  // so the card builder palette shows real sprites instead of Unicode fallbacks.
  const resourceBundlePath = join(sessionDir, "resource-bundle.json");
  let resourceBundle;
  if (existsSync(resourceBundlePath)) {
    try {
      resourceBundle = await readJson(resourceBundlePath);
      if (!resourceBundle?.mappings?.icons) {
        resourceBundle = buildVisualResourceBundle({ runId, createdAt });
      }
    } catch {
      resourceBundle = buildVisualResourceBundle({ runId, createdAt });
    }
  } else {
    resourceBundle = buildVisualResourceBundle({ runId, createdAt });
  }

  const position = { x, y };
  const configurator = sandboxConfigurator(createdAt);
  let actor;
  let simConfig;
  let initialState;
  try {
    const prior = authoredActorsFromState(configurator, existingInitialState);
    actor = buildSandboxActorRequest(configurator, entityType, parsedSpec, position);
    const actors = prior.filter((entry) => entry.id !== actor.id);
    actors.push(actor);
    const movementStamina = {
      ...(existingSimConfig?.actionCosts?.movementStamina ?? {}),
    };
    if (parsedSpec.movementCost !== undefined) {
      const cost = Number(parsedSpec.movementCost);
      if (!Number.isSafeInteger(cost) || cost < 0) {
        throw new Error("invalid capabilities");
      }
      movementStamina[actor.id] = cost;
    }
    ({ simConfig, initialState } = rebuildSandboxArtifacts({
      configurator,
      runId,
      createdAt,
      width: room.width,
      height: room.height,
      actors,
      existingSimConfig,
      existingInitialState,
      movementStamina,
    }));
  } catch (err) {
    return {
      ok: false,
      command: "sandbox-place",
      error: err instanceof Error ? err.message : String(err),
    };
  }

  // Build and validate the updated session BEFORE writing any artifact files.
  // Writing artifacts first then failing validation leaves orphaned files on disk
  // while sandbox-session.json remains at the prior state — a partial-failure gap.
  const updatedSession = {
    ...session,
    artifacts: {
      ...session.artifacts,
      simConfigRef: toRef(simConfig),
      initialStateRef: toRef(initialState),
      resourceBundleRef: toRef(resourceBundle),
    },
  };
  const validation = validateSandboxSession(updatedSession);
  if (!validation.ok) {
    return {
      ok: false,
      command: "sandbox-place",
      error: `Session validation failed after placement: ${validation.errors.join("; ")}`,
    };
  }

  // A sibling bundle.json is what agon_run's M7-gap-3 stitching (agon-impl.mjs ~line 2165)
  // looks for to decide whether a run's output should carry a post-run GameplayBundle
  // forward for agon_push_to_ui — "identified by its pre-run bundle.json sibling". Without
  // one, a sandbox-authored run is treated the same as a bare fixture run and stays
  // bundle-free, so nothing placed/moved in a sandbox session could ever reach the UI.
  // `spec` is optional in buildGameplayBundleFromRunArtifacts (sandbox sessions have no
  // BuildSpec/cardSet to offer — they're direct entity placement, not card authoring), so
  // this placeholder omits it rather than fabricate one; the stitched bundle still carries
  // real simConfig/initialState/tickFrames once agon_run picks this up. Only written if
  // absent — later agon_sandbox_place calls in the same session must not clobber whatever
  // agon_run already upgraded this file to (see agon-impl.mjs's own "upgrade that sibling
  // bundle.json in place" comment).
  //
  // The resourceBundle DOES need to be in `artifacts` here, not left for a later step:
  // agon_run's stitching only carries forward the create-bundle's artifacts whose schema
  // isn't superseded by the run's own simConfig/initialState — ResourceBundleArtifact
  // always qualifies, but only if it was here to carry in the first place. Without it,
  // gameplay-view.js's buildBoardState() finds no ResourceBundleArtifact in the final
  // bundle, resourceBundle is undefined for the whole render, and every actor's sprite
  // asset resolves to null — the room grid draws (that only needs simConfig), but no
  // actor sprite does, with no error anywhere (confirmed by direct instrumentation of
  // gameplay-phaser-renderer.js's actor draw loop: actors.length was correct, every
  // resolveActorAssetId(...) call returned null).
  const bundlePath = join(sessionDir, "bundle.json");
  if (!existsSync(bundlePath)) {
    await writeJson(bundlePath, { schemas: [], artifacts: [resourceBundle] });
  }

  // Validation passed — write the four session files atomically (best-effort; no temp-file
  // rename on this platform, but at least validation cannot fail after a partial write).
  // bundle.json (above) is a fifth file, written conditionally before this block since it's
  // only created once per session rather than rewritten on every placement.
  await writeJson(simConfigPath, simConfig);
  await writeJson(initialStatePath, initialState);
  await writeJson(resourceBundlePath, resourceBundle);
  await writeJson(sessionPath, updatedSession);

  return {
    ok: true,
    command: "sandbox-place",
    entityType,
    entityId: actor.id,
    position,
    sessionPath,
    simConfigPath,
    initialStatePath,
    resourceBundlePath,
    bundlePath,
  };
}

// ---------------------------------------------------------------------------
// Movement helpers (M4)
// ---------------------------------------------------------------------------

/**
 * Cardinal direction map → { dx, dy, value }
 * `value` matches the Direction enum in core-ts (North=0, East=2, South=4, West=6).
 */
const DIRECTION_MAP = {
  north:     { dx:  0, dy: -1, value: 0 },
  northeast: { dx:  1, dy: -1, value: 1 },
  east:      { dx:  1, dy:  0, value: 2 },
  southeast: { dx:  1, dy:  1, value: 3 },
  south:     { dx:  0, dy:  1, value: 4 },
  southwest: { dx: -1, dy:  1, value: 5 },
  west:      { dx: -1, dy:  0, value: 6 },
  northwest: { dx: -1, dy: -1, value: 7 },
};

/**
 * Compose a single-tile cardinal move into an ActionSequence file.
 *
 * - Loads SimConfig and InitialState from the session directory.
 * - Validates that the target tile is walkable (not a wall).
 * - Appends an Action to the ActionSequence at `actionsOut` (creating it if absent).
 * - Updates the actor's position in InitialState for subsequent calls.
 *
 * @param {object} options
 * @param {string} options.session     Absolute path to sandbox-session.json.
 * @param {string} options.actorId     ID of the actor to move.
 * @param {string} options.direction   Cardinal direction: north|east|south|west.
 * @param {string} options.actionsOut  Path for the ActionSequence JSON file (created or appended).
 * @returns {Promise<object>}
 */
export async function executeSandboxMove({
  session: sessionPath,
  actorId,
  direction,
  actionsOut,
} = {}) {
  // Validate required inputs
  if (!isNonEmptyString(sessionPath)) {
    return { ok: false, command: "sandbox-move", error: "sandbox-move requires session path." };
  }
  if (!isNonEmptyString(actorId)) {
    return { ok: false, command: "sandbox-move", error: "sandbox-move requires actorId." };
  }
  if (!isNonEmptyString(direction)) {
    return { ok: false, command: "sandbox-move", error: "sandbox-move requires direction." };
  }
  if (!isNonEmptyString(actionsOut)) {
    return { ok: false, command: "sandbox-move", error: "sandbox-move requires actionsOut path." };
  }

  const dirKey = direction.toLowerCase().trim();
  const dirInfo = DIRECTION_MAP[dirKey];
  if (!dirInfo) {
    return {
      ok: false,
      command: "sandbox-move",
      error: `Unknown direction '${direction}'. Allowed: north, northeast, east, southeast, south, southwest, west, northwest.`,
      unknownDirection: true,
    };
  }

  // Load the sandbox session
  let session;
  try {
    session = await readJson(sessionPath);
  } catch (err) {
    return {
      ok: false,
      command: "sandbox-move",
      error: `Cannot read session file: ${err.message}`,
    };
  }
  if (session.schema !== SANDBOX_SESSION_SCHEMA) {
    return {
      ok: false,
      command: "sandbox-move",
      error: `Expected ${SANDBOX_SESSION_SCHEMA}, got ${session.schema || "unknown"}`,
    };
  }

  // Verify session has required artifact refs
  if (!session.artifacts?.initialStateRef) {
    return {
      ok: false,
      command: "sandbox-move",
      error: "Session has no initialStateRef — place at least one entity before moving.",
      noInitialState: true,
    };
  }
  if (!session.artifacts?.simConfigRef) {
    return {
      ok: false,
      command: "sandbox-move",
      error: "Session has no simConfigRef — place at least one entity before moving.",
      noSimConfig: true,
    };
  }

  const sessionDir = dirname(sessionPath);

  // Load SimConfig
  const simConfigPath = join(sessionDir, "sim-config.json");
  let simConfig;
  try {
    simConfig = await readJson(simConfigPath);
  } catch (err) {
    return {
      ok: false,
      command: "sandbox-move",
      error: `Cannot read sim-config.json: ${err.message}`,
    };
  }

  // Load InitialState
  const initialStatePath = join(sessionDir, "initial-state.json");
  let initialState;
  try {
    initialState = await readJson(initialStatePath);
  } catch (err) {
    return {
      ok: false,
      command: "sandbox-move",
      error: `Cannot read initial-state.json: ${err.message}`,
    };
  }

  // Find the actor
  const actors = Array.isArray(initialState.actors) ? [...initialState.actors] : [];
  const actorIdx = actors.findIndex((a) => a.id === actorId);
  if (actorIdx === -1) {
    return {
      ok: false,
      command: "sandbox-move",
      error: `Actor '${actorId}' not found in InitialState.`,
      actorNotFound: true,
    };
  }
  const actor = actors[actorIdx];

  // Guard: position coordinates must be integers — NaN or non-numeric coordinates
  // slip past bounds checks (NaN < 0 → false) and serialise as null, corrupting state.
  if (
    !Number.isInteger(actor.position?.x) ||
    !Number.isInteger(actor.position?.y)
  ) {
    return {
      ok: false,
      command: "sandbox-move",
      error: `Actor '${actorId}' has invalid position coordinates: x=${actor.position?.x}, y=${actor.position?.y}`,
    };
  }

  const from = { x: actor.position.x, y: actor.position.y };

  // Compute target position
  const to = { x: from.x + dirInfo.dx, y: from.y + dirInfo.dy };

  // Bounds check against room dimensions
  const room = Array.isArray(session.rooms) ? session.rooms[0] : null;
  const roomWidth = room?.width ?? 0;
  const roomHeight = room?.height ?? 0;
  if (to.x < 0 || to.x >= roomWidth || to.y < 0 || to.y >= roomHeight) {
    return {
      ok: false,
      command: "sandbox-move",
      error: `Move out of bounds: target ${to.x},${to.y} exceeds room ${roomWidth}×${roomHeight}.`,
      outOfBounds: true,
    };
  }

  // Wall check — target terrain cell must not be a wall
  const layout = simConfig.layout?.data;
  const terrain = layout?.terrain;
  const layoutWidth = layout?.width;
  if (Array.isArray(terrain) && Number.isInteger(layoutWidth) && layoutWidth > 0) {
    const kind = terrain[to.y * layoutWidth + to.x];
    if (kind === "wall") {
      return {
        ok: false,
        command: "sandbox-move",
        error: `Move blocked by wall tile at ${to.x},${to.y}.`,
        blockedByWall: true,
      };
    }
  }

  // ------------------------------------------------------------------
  // Stamina check — mirrors the core-ts computeMovementCost formula.
  // Only enforced when the actor has capabilities.movementCost > 0.
  // Actors without movementCost (or with 0) get free movement so that
  // un-configured sandbox entities always work out of the box.
  // ------------------------------------------------------------------
  const cardinalCost =
    typeof simConfig.actionCosts?.movementStamina?.[actorId] === "number" &&
    Number.isFinite(simConfig.actionCosts.movementStamina[actorId])
      ? simConfig.actionCosts.movementStamina[actorId]
      : 0;

  let staminaDeducted = null; // null → no stamina tracking on this actor

  if (cardinalCost > 0) {
    const isDiagonal = dirInfo.dx !== 0 && dirInfo.dy !== 0;
    const diagonalExtra = isDiagonal
      ? cardinalCost > 1
        ? Math.max(1, Math.trunc(cardinalCost / 2))
        : 1
      : 0;
    const movementCost = cardinalCost + diagonalExtra;

    const sv = actor.vitals?.stamina ?? { current: 0, max: 0, regen: 0 };
    const sc = Number.isFinite(sv.current) ? sv.current : 0;
    const sm = Number.isFinite(sv.max) ? sv.max : 0;
    const sr = Number.isFinite(sv.regen) ? sv.regen : 0;
    const staminaAfterRegen = Math.min(sc + sr, sm);

    if (staminaAfterRegen < movementCost) {
      return {
        ok: false,
        command: "sandbox-move",
        error: `Insufficient stamina: need ${movementCost}, have ${staminaAfterRegen} (after regen).`,
        insufficientStamina: true,
        movementCost,
        staminaAfterRegen,
      };
    }

    staminaDeducted = {
      remaining: staminaAfterRegen - movementCost,
      max: sm,
      regen: sr,
      movementCost,
    };
  }

  // Load or initialise ActionSequence at actionsOut
  const actionsOutAbs = resolve(actionsOut);
  let actionSequence = null;
  if (existsSync(actionsOutAbs)) {
    try {
      actionSequence = await readJson(actionsOutAbs);
    } catch {
      actionSequence = null;
    }
  }

  const existingActions = Array.isArray(actionSequence?.actions) ? actionSequence.actions : [];
  const maxTick = existingActions.reduce(
    (max, a) => Math.max(max, typeof a.tick === "number" ? a.tick : 0),
    0,
  );
  const tick = maxTick + 1;

  // Build the Action
  const action = {
    schema: ACTION_SCHEMA,
    schemaVersion: 1,
    actorId,
    tick,
    kind: "move",
    params: { target: to },
  };

  // Build the updated ActionSequence
  const runId = session.meta?.runId || "unknown";
  const updatedSequence = {
    schema: ACTION_SEQUENCE_SCHEMA,
    schemaVersion: 1,
    meta: actionSequence?.meta || {
      id: `action-sequence-${runId}`,
      runId,
      createdAt: new Date().toISOString(),
      producedBy: "sandbox-move",
    },
    simConfigRef: session.artifacts.simConfigRef,
    initialStateRef: session.artifacts.initialStateRef,
    actions: [...existingActions, action],
  };

  // Write ActionSequence
  await writeJson(actionsOutAbs, updatedSequence);

  // Update actor position (and stamina when tracked) in InitialState
  let updatedActor = { ...actor, position: to };
  if (staminaDeducted !== null) {
    updatedActor = {
      ...updatedActor,
      vitals: {
        ...(actor.vitals ?? {
          health: { current: 0, max: 0, regen: 0 },
          mana: { current: 0, max: 0, regen: 0 },
          durability: { current: 0, max: 0, regen: 0 },
        }),
        stamina: {
          current: staminaDeducted.remaining,
          max: staminaDeducted.max,
          regen: staminaDeducted.regen,
        },
      },
    };
  }
  actors[actorIdx] = updatedActor;
  initialState.actors = actors;
  await writeJson(initialStatePath, initialState);

  return {
    ok: true,
    command: "sandbox-move",
    actorId,
    direction: dirKey,
    from,
    to,
    tick,
    actionsFile: actionsOutAbs,
    ...(staminaDeducted !== null
      ? { staminaRemaining: staminaDeducted.remaining, movementCost: staminaDeducted.movementCost }
      : {}),
  };
}

// ---------------------------------------------------------------------------
// MCP tool definition
// ---------------------------------------------------------------------------

export const sandboxTools = [
  createHandlerTool({
    name: "agon_sandbox_create",
    description:
      "Create a standalone Phaser sandbox session with budget enforcement. " +
      "Produces a SandboxSessionArtifact (sandbox-session.json) referencing the " +
      "BudgetReceiptArtifact and establishing room configuration. " +
      "The sandbox is the foundation for Phaser rendering and entity placement. " +
      "Requires budgetReceipt (BudgetReceiptArtifact path) or budget (BudgetArtifact path). " +
      "Returns ok: false with budgetInsufficient: true if budget is denied or zero-token.",
    inputSchema: {
      properties: withCommonOutput({
        budgetReceipt: pathSchema(
          "Budget receipt artifact path (BudgetReceiptArtifact). " +
            "Preferred — pass this when a receipt already exists from a prior build.",
        ),
        budget: pathSchema(
          "Budget artifact path (BudgetArtifact). " +
            "Alternative to budgetReceipt — a synthetic receipt ref is generated.",
        ),
        width: integerSchema("Default room width in tiles (default: 10).", { minimum: 1 }),
        height: integerSchema("Default room height in tiles (default: 10).", { minimum: 1 }),
        entityCategories: stringArraySchema(
          "Entity categories to enable in this sandbox session " +
            "(allowed: delver, warden, hazard, resource).",
        ),
      }),
    },
    handler: (args) =>
      executeSandboxCreate({
        budgetReceipt: isNonEmptyString(args.budgetReceipt) ? args.budgetReceipt : undefined,
        budget: isNonEmptyString(args.budget) ? args.budget : undefined,
        width: args.width,
        height: args.height,
        entityCategories: args.entityCategories,
        runId: args.runId,
        createdAt: args.createdAt,
        outDir: args.outDir,
      }),
  }),

  createHandlerTool({
    name: "agon_sandbox_place",
    description:
      "Place and configure an entity in an existing Phaser sandbox session. " +
      "Builds or updates the canonical SimConfig, InitialState, and ResourceBundle artifacts " +
      "referenced by the sandbox session. Reuses existing authoring rules for entity normalization. " +
      "Supported entity types: delver, warden, hazard, resource. " +
      "The spec parameter uses semicolon-delimited key=value pairs (e.g. id=hazard_fire;x=4;y=4;affinity=fire;expression=emit;stacks=2). " +
      "Returns ok: false with outOfBounds: true when position exceeds room dimensions.",
    inputSchema: {
      required: ["session", "entityType", "spec"],
      properties: {
        session: pathSchema("Absolute path to the sandbox-session.json file created by agon_sandbox_create."),
        entityType: {
          type: "string",
          enum: ["delver", "warden", "hazard", "resource"],
          description: "Entity category to place in the sandbox.",
        },
        spec: {
          type: "string",
          minLength: 1,
          description:
            "Semicolon-delimited entity spec (e.g. id=delver_1;x=1;y=1;affinity=water;motivation=exploring). " +
            "Required fields: id, x, y. Entity-type-specific fields: " +
            "delver/warden — affinity, motivation; " +
            "hazard — affinity, expression, stacks, [blocking]; " +
            "resource — permanenceMode, vital, delta.",
        },
      },
    },
    handler: (args) =>
      executeSandboxPlace({
        session: isNonEmptyString(args.session) ? args.session : undefined,
        entityType: args.entityType,
        spec: isNonEmptyString(args.spec) ? args.spec : undefined,
      }),
  }),

  createHandlerTool({
    name: "agon_sandbox_move",
    description:
      "Compose a single-tile cardinal move for an actor in a Phaser sandbox session. " +
      "Appends an Action to the ActionSequence file at actionsOut (creating it if absent). " +
      "Updates the actor's position in InitialState so subsequent calls reflect the new position. " +
      "Supports directions: north (dy=-1), east (dx=+1), south (dy=+1), west (dx=-1). " +
      "The produced ActionSequence is a valid input for the run --actions flag, which copies it to the run's files and does not play it. " +
      "Returns ok: false with blockedByWall: true when the target tile is a wall, " +
      "actorNotFound: true when the actorId is not in InitialState, " +
      "outOfBounds: true when the target position exceeds room dimensions. " +
      "Supports all 8 directions: north, northeast, east, southeast, south, southwest, west, northwest.",
    inputSchema: {
      required: ["session", "actorId", "direction", "actionsOut"],
      properties: {
        session: pathSchema(
          "Absolute path to the sandbox-session.json file created by agon_sandbox_create.",
        ),
        actorId: stringSchema(
          "ID of the actor to move. Must match an actor id in the session's InitialState.",
        ),
        direction: {
          type: "string",
          enum: [
            "north", "northeast", "east", "southeast",
            "south", "southwest", "west", "northwest",
          ],
          description:
            "Direction to move one tile. Cardinal: north, east, south, west. " +
            "Inter-cardinal: northeast, southeast, southwest, northwest.",
        },
        actionsOut: pathSchema(
          "Path for the ActionSequence JSON file. " +
            "Created if absent; the new move action is appended if the file already exists.",
        ),
      },
    },
    handler: (args) =>
      executeSandboxMove({
        session: isNonEmptyString(args.session) ? args.session : undefined,
        actorId: isNonEmptyString(args.actorId) ? args.actorId : undefined,
        direction: isNonEmptyString(args.direction) ? args.direction : undefined,
        actionsOut: isNonEmptyString(args.actionsOut) ? args.actionsOut : undefined,
      }),
  }),
];
