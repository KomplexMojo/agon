/**
 * play-session.js — a single-player, step-at-a-time driver an interactive UI uses.
 *
 * Every other driver in the repo runs to completion and hands back recorded
 * frames (`createPlaybackRuntime`); a UI then scrubs them. An interactive
 * surface needs the opposite: one player command, one tick, one fresh frame.
 * This module is that seam, so a UI (`packages/ui-ascii`) never has to reach
 * into `core-ts` itself — the charter keeps UI code on runtime helpers.
 *
 * Each `act(command)` is one `runtime.step({ actorCommands })`: the player's actor
 * does the command and every other actor takes its own Actor-persona turn in the
 * same tick. A rejected move still costs the turn (maintainer ruling, 2026-10-10).
 *
 * The level is a unified-actor level: terrain plus one actor list, where traps
 * are hazard actors and barriers are barrier actors. It is glue, not rules:
 *   - **What a command means is the Actor's** (`normalizeActorCommand`); the
 *     Actor turns it into the player's proposal.
 *   - **Legality is core's.** Rejections carry core's ValidationError name
 *     (`BlockedByWall`, `ActorCollision`, ...), never second-guessed.
 *   - **Leaving the level is core's** exit-dwell rule (two ends of tick on exit
 *     terrain), read back through the runtime; `atExit` is "standing on exit
 *     terrain and not yet gone".
 *   - **The board is the registry's terrain** drawn with the level's own render
 *     legend (`ASCII_TERRAIN_GLYPHS` by default), barriers as `B` and the player
 *     as `@`; `view().actors` and `view().hazards` carry everyone else.
 *   - **Which actors are traps is presentation**, the level's `presentation`
 *     category, read through the runtime; core never dispatches on it.
 *   - **HUD semantics are runtime render's** (`render/actor-hud-model.js`).
 *   - **Sight is core's** (`readActorRegistryVisibleCells`, read through the
 *     runtime). This session only REMEMBERS: a cell the player has seen stays
 *     explored until dark covers it out of sight (core's `readDarkCells`), which
 *     forgets it. view() then applies fog: a never-seen cell is the fog
 *     glyph, an explored cell out of sight shows its base tile (no actors), and
 *     `sight` tells the UI which cells to dim.
 *
 * The view is built by `buildPlayView`, a pure function of one registry snapshot,
 * so `runner/run-viewer.js` draws a recorded run's ticks in the same shape.
 *
 * **AI control (2026-11-02).** An actor authored `ai_controlled` (any role, hazards too) may be seated,
 * commanded, ordered and inspect like a party member, so an AI drives it through the same legal list;
 * it is not the player's party, and its sight is not shared into the seated actor's fog.
 *
 * **Party control (Phase 2).** The party is every actor authored `user_controlled`
 * (Darren, 2026-10-13), plus the seated actor when a caller names another. One is
 * active: `act` commands it (or the party member `actorId` names), `switchTo` moves
 * the seat for free (no tick), and fog follows the active actor while each party
 * member keeps its own explored memory. A companion or warden is never seated by a
 * switch (`not_playable`). Every actor in a view carries a short stable label (`D1`,
 * `W2`, `H3`: role letter, then its place in id order) a caller may use in place of
 * an id, for a switch, an `actorId` or a cast's `targetId`.
 *
 * **Orders (Phase 2b).** `order(actor, strategy)` gives a party member or a companion
 * (a `friendly` actor on the seated actor's side, #311) a new strategy: goals and tactics the Actor
 * follows on that actor's own turns, as deep as its thinking motivation reaches. Giving
 * it is the seated actor's turn and taking it is the ordered actor's (decision 8), so
 * one tick runs with both waiting. A strategy's targets may be labels. `strategies()`
 * and `view().orders` read each actor's progress back from the Actor.
 *
 * **Replay (#204).** Every command that runs a tick is logged as
 * `{ tick, seat, actorId, command }`; `captureInput({ meta })` returns the log as a
 * CapturedInputArtifact (`source.adapter: "player"`), and `replayPlaySession`
 * re-runs it on the same level. The simulation is deterministic, so a replay
 * reaches the same state. Writing the artifact to disk is the caller's job.
 */
import { floorVariantAt, floorDecorAt } from "../render/floor-variants.js";
import { AFFINITY_TABLE, affinityRole } from "../../../core-ts/src/state/affinity-table.ts";
import { ACTOR_COMMAND_KINDS, normalizeActorCommand, normalizeActorStrategy } from "../personas/actor/persona.js";
import { createConfiguratorPersona } from "../personas/configurator/persona.js";
import { createAllocatorPersona } from "../personas/allocator/persona.js";
import { evaluateLevelObjectives, seatEndedBy } from "../personas/moderator/controller.js";
import { createObjectiveFacts, recordObjectiveFacts } from "./objective-facts.js";
import { UNUSED_CLOCK } from "../personas/_shared/require-clock.js";
import { EIGHT_WAY_DELTAS } from "../personas/_shared/movement-directions.js";
import { buildActorHudModel } from "../render/actor-hud-model.js";
import { battleLogLine, battleLogMessage } from "../render/battle-log-lines.js";
import { soundCueOf } from "../render/sound-cues.js";
import { ASCII_FOG_GLYPH, ASCII_TERRAIN_GLYPHS, asciiCastPathDirection, asciiCastPathGlyph } from "../render/visualization-snapshot.js";
import { wallGlyphAt, wallBlobMaskAt, wallGlyphChars, wallMaskAt } from "../render/wall-glyphs.js";
import { actorGlyphs } from "../render/actor-glyphs.js";
import { createPlaybackRuntime, createRuntimeCore } from "./core-facade.js";
import { CAPTURED_INPUT_SCHEMA, PLAY_SAVE_SCHEMA } from "../contracts/artifacts.ts";
import { ENGINE_VERSION } from "../contracts/engine-version.js";
import { toTurnEvent } from "../contracts/turn-events.js";
import { DEFAULT_FACING, facingOfStep } from "../contracts/facing.js";
import { playSaveError, playStateDigest, validatePlaySave } from "./play-save.js";
import { equippedActorAffinityKeys, exhaustedActorAffinityKeys, MAX_AFFINITY_SLOTS } from "../../../core-ts/src/state/actor-inventory.ts";
import { unpayableActorAffinities } from "../../../core-ts/src/rules/actor-upkeep.ts";
import { minionBonds } from "../../../core-ts/src/rules/minion-upkeep.ts";
import { actorCastableAffinities } from "../../../core-ts/src/rules/actor-cast.ts";
import { computeActorMoveStaminaCost } from "../../../core-ts/src/rules/move.ts";
import { actorHoldingsClaimableBy, actorHoldingsOpen } from "../../../core-ts/src/state/actor-holdings.ts";
import { revealedValue } from "../../../core-ts/src/rules/actor-observation.ts";
import { ACTOR_CONDITION_FADE_TICKS } from "../../../core-ts/src/rules/actor-condition.ts";

export const PLAY_COMMAND_KINDS = ACTOR_COMMAND_KINDS;

/** Per-cell sight in `view().sight`: seen now, seen before, never seen. */
// #905: `fogMemory` also takes "structure", the hybrid between false and true.
export const FOG_MEMORY = Object.freeze({ STRUCTURE: "structure" });
export const PLAY_SIGHT = Object.freeze({ VISIBLE: "v", REMEMBERED: "r", UNKNOWN: "u" });

// Whether a loaded level's actors meet the viability floor is the Configurator's question.
const sessionConfigurator = createConfiguratorPersona({ clock: UNUSED_CLOCK });
const reportActorViabilityFloor = sessionConfigurator.authorCandidates.reportActorViabilityFloor;

export const PLAY_DIRECTIONS = Object.freeze(EIGHT_WAY_DELTAS.map((delta) => delta.direction));
/** Each direction's step, for a UI moving an aim cursor over the board (#413). */
export const PLAY_DIRECTION_STEPS = Object.freeze(Object.fromEntries(EIGHT_WAY_DELTAS.map(({ direction, dx, dy }) =>
  [direction, Object.freeze({ dx, dy })])));

/** An absent command is a wait; everything else is the Actor's vocabulary. */
export function normalizePlayCommand(command) {
  return normalizeActorCommand(command ?? { kind: "wait" });
}

function isGameplayAction(action) {
  return Boolean(action) && action.kind !== "emit_log" && action.kind !== "emit_telemetry";
}

function toPlayAction(action) {
  return { actorId: action.actorId, tick: action.tick, kind: action.kind, params: { ...action.params } };
}

// runtime-fsm prefixes core's ValidationError name ("actor_action_rejected_by_core:BlockedByWall").
function toPlayRejection({ action, reason }) {
  const text = String(reason || "");
  return { ...toPlayAction(action), reason: text.slice(text.lastIndexOf(":") + 1) || text };
}

const HAZARD_CATEGORY = "hazard";
const BARRIER_CATEGORY = "barrier";
const RESOURCE_CATEGORY = "resource";
export const PLAYER_MOTIVATION = "user_controlled";
/** An actor an AI drives through the same seat (any role, hazards included). */
export const AI_MOTIVATION = "ai_controlled";

// The level's presentation names what each authored actor is; a barrier raised in play
// (#413) is not in it, and core marks it by its owner.
function categoryOf(actor, presentation) {
  return presentation[actor.id]?.category ?? (actor.raisedBy !== undefined ? BARRIER_CATEGORY : null);
}

/** Actor id -> role (its presentation category), for the actors that have one: what objectives name targets by. */
export function actorRoles(actors, presentation) {
  return Object.fromEntries(actors.map((actor) => [actor.id, categoryOf(actor, presentation)])
    .filter(([, role]) => typeof role === "string"));
}

// #976: absent when the level does not say (a raised barrier, a level built without a receipt).
function tokenCostOf(actor, presentation) {
  const tokenCost = presentation[actor.id]?.tokenCost;
  return tokenCost === undefined ? {} : { tokenCost };
}

// #977: the role the retinue tactic gave a minion; absent on everyone else.
function minionRoleOf(actor, presentation) {
  const minionRole = presentation[actor.id]?.minionRole;
  return minionRole === undefined ? {} : { minionRole };
}
/** The motivation that makes an actor on your side a companion you may order (Darren, #311). */
export const COMPANION_MOTIVATION = "friendly";

/**
 * @param {object} args
 * @param {object} args.simConfig      agon/SimConfigArtifact (unified terrain)
 * @param {object} args.initialState   agon/InitialStateArtifact (unified actors)
 * @param {string} [args.playerActorId] any configured actor; defaults to the first (by id)
 *                                     `user_controlled` actor, else the first delver, else the first
 *                                     actor that is not a barrier, hazard or resource
 * @param {object} [args.core]         a core to drive; a fresh one by default
 * @param {Function} [args.clock]      injected clock for the runtime
 * @param {object}   [args.personas]   persona registry override (ablation tests); the real one by default
 * @param {boolean}  [args.fog]        apply fog of war to view(); off by default so a
 *                                     caller opts in when it draws `sight`
 * @param {"proximity"|"room_enter"} [args.torchActivation] #906: light fixtures (torches) start dormant and light
 *                                     when a delver comes within 3 tiles (`proximity`) or enters their room
 *                                     (`room_enter`); omitted keeps today's always-on behaviour.
 * @param {boolean|"structure"} [args.fogMemory] with fog, keep the cells seen before on the board as
 *                                     `REMEMBERED` (default). false (#858): only what is in sight
 *                                     now shows, every other cell is `UNKNOWN`, so fog returns when
 *                                     the player leaves. The session still keeps what was seen for
 *                                     the rooms notebook; it just never reaches the board.
 *                                     "structure" (#905, `FOG_MEMORY.STRUCTURE`): hybrid. Walls stay
 *                                     `REMEMBERED` out of sight, every other cell (floor, start, exit)
 *                                     is `UNKNOWN`, so the layout is kept without a dim dungeon underfoot.
 * @param {string}   [args.glyphSet]   "unicode" (default) or "ascii": the wall glyph set (#574)
 * @param {object}   [args.arrivingCharacter] an agon/CharacterState carried in from the last level
 *                                     (#868): the Configurator seats it as the player (holdings carry,
 *                                     vitals full) and the Allocator's price of it joins `pricingReport`
 */
export async function createPlaySession({
  simConfig,
  initialState,
  playerActorId,
  core = createRuntimeCore(),
  clock,
  adapters = {},
  personas,
  fog = false,
  fogMemory = true,
  costing = null,
  glyphSet = "unicode",
  hibernationRadius,
  arrivingCharacter,
  torchActivation,
} = {}) {
  if (!simConfig || !initialState) {
    throw new Error("createPlaySession: simConfig and initialState are required");
  }
  // #868: a character carried in from the last level takes the player's seat. The level as
  // authored is kept for the Allocator's comparison; everything below plays the seated one.
  const authoredInitialState = initialState;
  if (arrivingCharacter) {
    initialState = sessionConfigurator.seatArrivingCharacter({ initialState, characterState: arrivingCharacter,
      seatId: playerActorId ?? defaultPlayerActorId(initialState) });
  }
  // #906: light fixtures wait dark for a delver (`proximity`) or the room's entry (`room_enter`); omitted keeps them always on.
  if (torchActivation) {
    initialState = sessionConfigurator.applyTorchActivation({ initialState, layout: simConfig?.layout, mode: torchActivation });
  }
  const sourceActors = (Array.isArray(initialState.actors) ? initialState.actors : [])
    .filter((actor) => typeof actor?.id === "string" && actor.id);
  const configuredIds = sourceActors.map((actor) => actor.id);
  const playerId = playerActorId ?? defaultPlayerActorId(initialState);
  if (playerId === undefined && configuredIds.length > 0) {
    throw new Error("createPlaySession: no playable actor in this level (only barriers, hazards or resources); "
      + "author a delver with motivation=user_controlled");
  }
  if (playerId !== undefined && !configuredIds.includes(playerId)) {
    throw new Error(`createPlaySession: playerActorId "${playerId}" is not an actor in this level`);
  }

  const runtime = createPlaybackRuntime({
    core, adapters, clock,
    ...(personas ? { personas } : {}),
    ...(hibernationRadius !== undefined ? { hibernationRadius } : {}),
  });
  try {
    await runtime.init({ seed: simConfig.seed ?? 0, simConfig, initialState });
  } catch (error) {
    throw new Error(`createPlaySession: level did not load (${error?.message || "unknown"})`);
  }
  if (!runtime.getActorSnapshot()) {
    throw new Error("createPlaySession: level did not load (no unified actors)");
  }
  const presentation = runtime.getActorPresentation() || {};
  // A hand-written level is played as written; actors below the floor are only reported.
  const viabilityReport = Object.freeze(reportActorViabilityFloor(initialState).map((finding) => Object.freeze(finding)));
  // A level the Allocator never priced is played too, and reported (#279).
  const allocator = createAllocatorPersona({ clock: UNUSED_CLOCK, normalizeMotivations: sessionConfigurator.normalizeMotivations });
  const pricingReport = Object.freeze([
    ...allocator.reportLevelPricing(simConfig),
    ...(arrivingCharacter ? [allocator.priceArrivingCharacter({
      authoredActor: authoredInitialState.actors.find((actor) => actor.id === playerId),
      arrivingActor: initialState.actors.find((actor) => actor.id === playerId),
    })] : []),
  ].map((finding) => Object.freeze(finding)));
  // The cast prices core charges this level, as the Allocator reads them, so each slot can show its cast's mana.
  const castManaBase = allocator.castPricesFromLegacyTiers(simConfig.actionCosts ?? null)?.castManaBase;
  const castPrices = castManaBase && typeof castManaBase === "object" ? { castManaBase } : undefined;
  // #408: what a leader pays per minion per turn, the Allocator's rate core charges.
  const minionUpkeep = allocator.pricing.minionUpkeepMana();
  const legend = playLegend(simConfig);
  const labels = playActorLabels(sourceActors, presentation);
  // The party: every playable actor, and the seated one even when it is not (a caller's choice).
  const partyIds = seatedPartyIds(initialState, playerId);
  // `ai_controlled` actors take seat, commands, orders and inspection like the party, but are not
  // the player's party: their sight is not shared into the seated actor's fog.
  const aiIds = aiControlledActorIds(initialState).filter((id) => !partyIds.includes(id));
  const controlIds = [...partyIds, ...aiIds];
  // A party member's escorts (its minions) report to it: their events are its to read.
  const escortsOf = (pid) => Object.entries(initialState?.escorts ?? {})
    .filter(([, escort]) => escort?.target === pid).map(([id]) => id);
  let activeId = playerId;

  // Explored memory, per party member: a cell stays explored once that actor has seen it.
  const explored = new Map();
  // Every command that ran a tick, in order (#204).
  const commandLog = [];

  /** An actor id, or a label standing for one; undefined when it names nobody. */
  function resolveActorRef(ref) {
    if (typeof ref !== "string" || !ref) return undefined;
    if (configuredIds.includes(ref)) return ref;
    const upper = ref.toUpperCase();
    for (const [id, label] of labels) if (label === upper) return id;
    return undefined;
  }

  function readVisible(actorId = activeId) {
    const grid = runtime.readVisibleCells(actorId);
    return Array.isArray(grid) && grid.length > 0 ? grid : null;
  }

  // Dark invalidates memory (#203): a remembered cell that dark covers and the
  // actor cannot see right now is forgotten, back to fog until seen again.
  function rememberVisible(actorId) {
    if (runtime.hasActorExited(actorId)) return;
    const visible = readVisible(actorId);
    if (!visible) return;
    if (!explored.has(actorId)) explored.set(actorId, visible.map((row) => row.map(() => 0)));
    const memory = explored.get(actorId);
    const dark = runtime.readDarkCells(actorId);
    visible.forEach((row, y) => row.forEach((cell, x) => {
      if (cell) memory[y][x] = 1;
      else if (dark[y]?.[x]) memory[y][x] = 0;
    }));
  }

  // The notebook (Darren, 2026-10-30): which authored rooms exist, and what the party has seen in
  // each. A room's "cleared" pie counts only things seen there, never the room's true contents.
  const rooms = (simConfig?.layout?.data?.rooms ?? []).filter((room) => Number.isInteger(room?.x) && Number.isInteger(room?.y)
    && Number.isInteger(room?.width) && Number.isInteger(room?.height) && typeof room?.id === "string");
  const roomIdAt = (position) => rooms.find((room) => position.x >= room.x && position.x < room.x + room.width
    && position.y >= room.y && position.y < room.y + room.height)?.id ?? null;
  const seenThings = new Map();
  const NOTEBOOK_ROLES = new Set(["delver", "warden", "hazard", "resource"]);
  function noteSeenThings() {
    if (rooms.length === 0) return;
    const side = new Set([...partyIds, ...partyIds.flatMap(escortsOf)]);
    const grids = partyIds.filter((id) => !runtime.hasActorExited(id)).map((id) => readVisible(id)).filter(Boolean);
    for (const actor of readSnapshot().actors) {
      if (seenThings.has(actor.id) || side.has(actor.id) || actor.raisedBy !== undefined || actor.lifecycle !== "alive") continue;
      if (!NOTEBOOK_ROLES.has(categoryOf(actor, presentation))) continue;
      const roomId = roomIdAt(actor.position);
      if (roomId && (!fog || grids.some((grid) => grid[actor.position.y]?.[actor.position.x]))) seenThings.set(actor.id, roomId);
    }
  }

  const rememberParty = () => { partyIds.forEach(rememberVisible); noteSeenThings(); };
  rememberParty();

  // Who left the level during the last command (#428): `{ id, label?, role, how }`, `how`
  // being "exited" or "defeated" (core's lifecycle verdict). Watched are the actors on the
  // seated actor's side, wherever they are, and any other the seat could see before the tick,
  // so the fog leaks nothing.
  let departures = [];
  // #490: where a defeat happened stays marked for a few ticks: `{ x, y, role, age }`.
  const DEFEAT_MARK_TICKS = 3;
  let defeatMarks = [];
  function watchedIds() {
    const actors = readSnapshot().actors;
    const seat = actors.find((actor) => actor.id === activeId);
    const visible = fog && !runtime.hasActorExited(activeId) ? readVisible() : null;
    return actors.filter((actor) => actor.lifecycle === "alive" && actor.id !== activeId
      && ((seat && actor.alignment === seat.alignment) || !visible || visible[actor.position.y]?.[actor.position.x]))
      .map((actor) => actor.id);
  }

  // #933: actors a harness injected join the session as the level's own: a role, a label after the
  // level's (labels never change, so a new one takes the next number of its role), and a name the
  // session's commands and views resolve.
  let injectionsSeen = 0;
  function admitArrivals() {
    const outcomes = typeof runtime.readInjections === "function" ? runtime.readInjections() : [];
    for (const outcome of outcomes.slice(injectionsSeen)) {
      if (outcome.op !== "add" || outcome.status !== "applied" || configuredIds.includes(outcome.actorId)) continue;
      presentation[outcome.actorId] = { category: outcome.category, ...(outcome.tokenCost !== undefined ? { tokenCost: outcome.tokenCost } : {}) };
      const letter = LABEL_LETTERS[outcome.category] ?? "A";
      const taken = [...labels.values()].filter((label) => label.replace(/\d+$/, "") === letter).length;
      labels.set(outcome.actorId, `${letter}${taken + 1}`);
      configuredIds.push(outcome.actorId);
    }
    injectionsSeen = outcomes.length;
  }

  /**
   * #933: queue a harness injection for the next tick boundary (the Moderator applies it there).
   * Plays nothing and costs no turn; it is kept in the capture, so a save and a replay reproduce it.
   * Who may inject, and whether it is fair and paid for, is the harness session's (and its personas').
   */
  function inject(injection) {
    if (!injection || !["add", "remove"].includes(injection.op)) throw new Error("inject needs { op: \"add\", actor, category } or { op: \"remove\", actorId }.");
    if (injection.op === "add" && configuredIds.includes(injection.actor?.id)) {
      throw new Error(`inject: ${injection.actor?.id} is already an actor in this game.`);
    }
    runtime.queueInjection(injection);
    commandLog.push({ tick: currentTick(), inject: structuredClone(injection) });
    return { tick: currentTick(), queued: true };
  }

  // One turn in the log, once its tick has run. Who was seated goes with it: a seat change is free
  // and not logged itself, and the tick depends on the seat (who waits, who hibernates, whose sight).
  function logTurn(entry) {
    commandLog.push({ tick: currentTick(), seat: activeId, ...entry });
  }

  // One tick of the world, then the party's memory and the departures it caused.
  async function stepWorld(args) {
    const watched = watchedIds();
    const stocked = readSnapshot().actors.filter((actor) => watched.includes(actor.id) && categoryOf(actor, presentation) === RESOURCE_CATEGORY
      && hasLoot(actor)).map((actor) => actor.id);
    const before = readSnapshot().actors.map((actor) => [actor.id, actor.lifecycle, runtime.hasActorExited(actor.id)]);
    // Hibernation focuses on the seated/controlled actor — not fog or camera (AK-21 follow-up).
    await runtime.step({ focusActorId: activeId, ...args });
    admitArrivals();
    recordEvents(before);
    rememberParty();
    noteSight();
    recordBattleLog();
    const actors = readSnapshot().actors;
    defeatMarks = defeatMarks.map((mark) => ({ ...mark, age: mark.age + 1 })).filter((mark) => mark.age < DEFEAT_MARK_TICKS);
    for (const id of watched) {
      const actor = actors.find((entry) => entry.id === id);
      if (!actor || actor.lifecycle === "alive") continue;
      const role = categoryOf(actor, presentation) ?? null;
      const defeat = actor.lifecycle === "defeated" ? { position: { ...actor.position }, by: defeatedBy(actor, actors) } : {};
      departures.push({ id, ...(labels.has(id) ? { label: labels.get(id) } : {}), role, how: actor.lifecycle, ...defeat });
      if (defeat.position) defeatMarks.push({ ...defeat.position, role, age: 0 });
    }
    // A resource emptied this tick leaves a spent mark where it stood (Darren, 2026-10-30).
    for (const id of stocked) {
      const actor = actors.find((entry) => entry.id === id);
      if (actor?.lifecycle === "alive" && !hasLoot(actor)) defeatMarks.push({ ...actor.position, role: RESOURCE_CATEGORY, spent: true, age: 0 });
    }
  }

  // #500: every cast, take, defeat and exit of every actor, whoever could see it. It feeds
  // `debugView()` only; no player-facing view reads it.
  const eventLog = [];
  // #867: the facts the Moderator judges objectives from. Kept whole (the event log above is
  // trimmed), each written once, so status() reads the same at any tick of a replay.
  const objectiveFacts = createObjectiveFacts();
  // #868: the vital holdings the player took that last one level, taken back off when it leaves.
  const seatLevelGrants = [];
  function recordEvents(before) {
    const tick = currentTick();
    const apply = runtime.getTickFrames().filter((frame) => frame?.phaseDetail === "apply").at(-1) || {};
    for (const cast of rawCasts()) {
      eventLog.push({ tick, event: "cast", sourceId: cast.sourceId, targetId: cast.targetId ?? null, kind: cast.kind,
        expression: cast.expression, changes: (cast.changes || []).map((change) => ({ ...change })) });
    }
    for (const action of apply.acceptedActions || []) {
      if (action?.kind === "take") eventLog.push({ tick, event: "take", actorId: action.actorId, params: { ...action.params } });
    }
    const actors = readSnapshot().actors;
    for (const action of apply.acceptedActions || []) {
      if (action?.kind !== "take" || !partyIds.includes(action.actorId)) continue;
      const holding = actors.find((entry) => entry.id === action.params?.targetId)?.holdings?.find((entry) => entry.id === action.params?.holdingId);
      if (action.actorId === playerId && holding?.kind === "vital" && holding.permanenceMode === "level") {
        seatLevelGrants.push({ vitals: structuredClone(holding.vitals) });
      }
    }
    for (const [id, lifecycle, exited] of before) {
      const actor = actors.find((entry) => entry.id === id);
      if (!actor) continue;
      if (lifecycle === "alive" && actor.lifecycle === "defeated") {
        eventLog.push({ tick, event: "defeat", actorId: id, by: defeatedBy(actor, actors) });
      }
      if (!exited && runtime.hasActorExited(id)) {
        eventLog.push({ tick, event: "exit", actorId: id });
      }
    }
    recordObjectiveFacts(objectiveFacts, { tick, before, actors, acceptedActions: apply.acceptedActions, partyIds });
    if (eventLog.length > 1000) eventLog.splice(0, eventLog.length - 1000);
  }

  // #554: the Annotator's battle-log entries, each with the party members who may read it. The
  // session only keeps and filters what the Annotator derived (it words and derives nothing).
  const battleLog = [];
  let battleLogTick = -1;
  // #757: a running count of battle-log rows, so a turn result can hand out the cues of its own ticks.
  let battleLogSeq = 0;
  // #864: the Annotator's move and vital entries, numbered on the same count. They feed turn events
  // only, never the worded battle log or the cues.
  const motionLog = [];
  // #898: which way each actor last stepped, and in which numbered entry (a replay rebuilds both from
  // the same `move` entries). `turnStartSeq` is the count when the latest command began, so an actor
  // whose last step is after it moved on this turn.
  const facings = new Map();
  const lastStepSeq = new Map();
  let turnStartSeq = 0;
  const beginTurn = () => { turnStartSeq = battleLogSeq; return battleLogSeq; };
  const withFacing = (actor) => ({ ...actor, facing: facings.get(actor.id) ?? DEFAULT_FACING,
    moved: (lastStepSeq.get(actor.id) ?? 0) > turnStartSeq });
  // #692: the last band our side's hits read on each other actor, `{ band, tick }`. Shared by the party,
  // like the battle log it comes from; it ages and reads as unknown after ACTOR_CONDITION_FADE_TICKS.
  const conditions = new Map();
  function conditionOf(id, tick) {
    const known = conditions.get(id);
    if (!known) return null;
    const age = Math.max(0, tick - known.tick);
    if (age > ACTOR_CONDITION_FADE_TICKS) return { band: "unknown", age };
    return { band: known.band, age, ...(known.struckVital ? { struckVital: known.struckVital, struckBand: known.struckBand } : {}) };
  }
  const withCondition = (actor, tick) => {
    const condition = partyIds.includes(actor.id) ? null : conditionOf(actor.id, tick);
    return condition ? { ...actor, condition } : actor;
  };
  function recordBattleLog() {
    const emit = runtime.getTickFrames().filter((frame) => frame?.phaseDetail === "emit").at(-1);
    const entries = [emit?.telemetry].flat().filter(Boolean).flatMap((telemetry) => telemetry.battleLog ?? [])
      .filter((entry, index, all) => entry.tick > battleLogTick && all.findIndex((other) => other.meta.id === entry.meta.id) === index);
    if (entries.length === 0) return;
    battleLogTick = Math.max(...entries.map((entry) => entry.tick));
    const actors = readSnapshot().actors;
    const vitalChanges = runtime.getTickFrames().filter((frame) => frame?.phaseDetail === "apply").at(-1)?.emittedSnapshot?.view?.turn?.vitalChanges ?? [];
    for (const entry of entries) {
      const involved = [entry.sourceId, entry.targetId].filter(Boolean);
      const cells = involved.map((id) => actors.find((actor) => actor.id === id)?.position).filter(Boolean);
      // Fog hides what no one on the party saw or was part of (#497).
      const sees = (pid, cell) => !fog || Boolean(readVisible(pid)?.[cell.y]?.[cell.x]);
      const readers = partyIds.filter((pid) => involved.includes(pid) || !fog
        || escortsOf(pid).some((id) => involved.includes(id))
        || cells.some((cell) => sees(pid, cell)));
      // #573: a party member's (or its minion's) field or cast that hurts one of its own side.
      const side = new Set([...partyIds, ...partyIds.flatMap(escortsOf)]);
      // #933: the whole party hears that something arrived or left (no silent changes); what and
      // where, only the members who see its cell.
      if (entry.event === "arrive" || entry.event === "withdraw") {
        const cell = entry.at ?? actors.find((actor) => actor.id === entry.targetId)?.position;
        battleLogSeq += 1;
        battleLog.push({ seq: battleLogSeq, entry, readers: partyIds.slice(), ally: false,
          seenBy: cell ? partyIds.filter((pid) => sees(pid, cell)) : [] });
        continue;
      }
      if (entry.event === "move" || entry.event === "vital") {
        battleLogSeq += 1;
        // Numbers only for our own side (Darren, #864); a move's start only where the reader saw it.
        const motionReaders = entry.event === "vital" ? (side.has(entry.targetId) ? partyIds.slice() : []) : readers;
        const fromSeenBy = entry.event === "move"
          ? motionReaders.filter((pid) => involved.includes(pid) || side.has(entry.sourceId) || sees(pid, entry.from)) : [];
        motionLog.push({ seq: battleLogSeq, entry, readers: motionReaders, fromSeenBy });
        if (entry.event === "move") {
          const facing = facingOfStep(entry.to.x - entry.from.x, entry.to.y - entry.from.y);
          if (facing) facings.set(entry.sourceId, facing);
          lastStepSeq.set(entry.sourceId, battleLogSeq);
        }
        continue;
      }
      const ally = entry.sourceId !== entry.targetId && side.has(entry.sourceId) && side.has(entry.targetId);
      // #582 / AK-12: amount and net after regen when the party may read the target (own side),
      // or when the field is the party's own (so an enemy field hit names the vital it took —
      // light draw steals MP, not HP; a bare "hurting" looked like a no-op).
      const row = entry.event === "field" ? AFFINITY_TABLE.find((candidate) => candidate.kind === entry.kind) : null;
      const change = row && (side.has(entry.targetId) || side.has(entry.sourceId))
        ? vitalChanges.find((candidate) => candidate.actorId === entry.targetId && candidate.vital === row.primaryVital) : null;
      // #692: a cast from our side that struck someone outside it tells us how hurt it looks (words only).
      const ours = side.has(entry.sourceId) && !side.has(entry.targetId);
      if (entry.event === "cast" && entry.struck && ours && entry.condition) {
        conditions.set(entry.targetId, { band: entry.condition, tick: entry.tick,
          ...(entry.struckVital && entry.struckCondition ? { struckVital: entry.struckVital, struckBand: entry.struckCondition } : {}) });
      }
      battleLogSeq += 1;
      battleLog.push({ seq: battleLogSeq, entry, readers, ally, ...(ours ? { ours: true } : {}),
        ...(change ? { effect: { vital: change.vital, hit: change.hit, regen: change.regen } } : {}) });
    }
    if (battleLog.length > 500) battleLog.splice(0, battleLog.length - 500);
    if (motionLog.length > 500) motionLog.splice(0, motionLog.length - 500);
  }

  /**
   * #864: what happened after `since` that the seat may read, as turn events (`contracts/turn-events.js`),
   * oldest first. Same reader filter as the cues; a move from an unseen cell carries no `from`.
   */
  function eventsSince(since) {
    const rows = [...battleLog, ...motionLog].filter(({ seq, readers }) => seq > since && readers.includes(activeId))
      .sort((left, right) => left.seq - right.seq);
    return rows.map(({ seq, entry, ours, fromSeenBy, seenBy }) => toTurnEvent(entry, seq, {
      words: Boolean(ours),
      fromSeen: entry.event === "move" ? fromSeenBy.includes(activeId) : (seenBy ? seenBy.includes(activeId) : true) }));
  }

  /** #757: the sound cues of the battle-log rows after `since` that the seat may read, oldest first. */
  function cuesSince(since) {
    return battleLog.filter(({ seq, readers }) => seq > since && readers.includes(activeId))
      .map(({ entry, ally }) => soundCueOf(entry, { seatId: activeId, friendly: ally })).filter(Boolean);
  }

  /** The last `limit` battle-log lines the seat may read, oldest first: `{ tick, event, text, message }`, `message` being `text` as `{ id, params }` (#1176). */
  function battleLogView(limit = 30) {
    const roles = actorRoles(readSnapshot().actors, presentation);
    const roleOf = (id) => presentation[id]?.category ?? roles[id] ?? null;
    return battleLog.filter(({ readers }) => readers.includes(activeId)).slice(-limit)
      // #933: an arrival or withdrawal the seat did not see reads without who or where.
      .map((row) => (row.seenBy && !row.seenBy.includes(activeId) ? { ...row, entry: { tick: row.entry.tick, event: row.entry.event } } : row))
      .map(({ entry, ally, effect, ours }) => {
        const who = { seatId: activeId, labelOf: (id) => labels.get(id) ?? null, roleOf, effect, showCondition: Boolean(ours) };
        return { tick: entry.tick, event: entry.event, ...(ally ? { ally: true, targetId: entry.targetId } : {}),
        // #618: the seat's own defeat, as the Annotator logged it, with the vital that ran out (what the player can read on their HUD).
        ...(entry.event === "defeat" && entry.targetId === activeId ? { seatDefeat: true, ...(entry.defeatVital ? { defeatVital: entry.defeatVital } : {}) } : {}),
        ...(effect ? { detailed: true } : {}),
        text: battleLogLine(entry, who), message: battleLogMessage(entry, who) };
      });
  }

  // #479: a mobile actor the seat has seen stays known at its last position until the seat
  // sees that cell empty (it left, or hid in dark), or it is gone. Per seat; fog only.
  // Every party member's sight is noted after each tick, not when a client draws, so a replay
  // remembers what the game it replays did (#1008).
  const lastSeen = new Map();
  function noteSight() {
    const snapshot = readSnapshot();
    for (const id of partyIds) {
      const member = snapshot.actors.find((actor) => actor.id === id);
      if (!member || runtime.hasActorExited(id)) continue;
      const visible = fog ? readVisible(id) : null;
      const inSight = (actor) => !visible || Boolean(visible[actor.position.y]?.[actor.position.x]);
      // #519: a watched actor's reading is live while in sight, so the last one is this tick's.
      for (const targetId of member.watching ?? []) {
        const target = snapshot.actors.find((actor) => actor.id === targetId && actor.lifecycle === "alive");
        if (target && inSight(target)) remember(id, target, readingOf(target, id, Boolean(visible)));
      }
      if (!visible) continue;
      const seen = snapshot.actors.filter((actor) => actor.id !== id && isBoardActor(actor, presentation) && inSight(actor));
      const reveal = seen.length > 0 && typeof runtime.readRevealLevels === "function" ? runtime.readRevealLevels(id) : null;
      const memory = lastSeen.get(id) ?? new Map();
      lastSeen.set(id, memory);
      for (const [seenId, { position }] of [...memory]) {
        const live = snapshot.actors.find((entry) => entry.id === seenId);
        if (!live || live.lifecycle !== "alive" || runtime.hasActorExited(seenId) || visible[position.y]?.[position.x]) memory.delete(seenId);
      }
      for (const actor of seen) {
        memory.set(actor.id, toViewActor(actor, presentation, labels, partyIds.includes(actor.id) ? undefined : reveal?.[actor.id], castPrices));
      }
    }
  }

  function lastSeenView(actors, visible) {
    if (!visible) return [];
    const inView = new Set(actors.map((actor) => actor.id));
    return [...(lastSeen.get(activeId) ?? [])].filter(([id]) => !inView.has(id)).map(([, actor]) => ({ ...actor, lastSeen: true }));
  }

  // Who or what defeated it: the last cast of the tick that landed on it, else the field it lay in.
  function defeatedBy(actor, actors) {
    const cast = rawCasts().filter((entry) => entry.targetId === actor.id && entry.sourceId !== actor.id).at(-1);
    if (cast) return { id: cast.sourceId, ...(labels.has(cast.sourceId) ? { label: labels.get(cast.sourceId) } : {}), kind: cast.kind, expression: cast.expression };
    const field = typeof runtime.readFieldCells === "function" ? runtime.readFieldCells() : null;
    const sources = (field?.[actor.position.y]?.[actor.position.x] || []).flatMap((entry) => entry.sources || []).filter((id) => id !== actor.id);
    return sources.length ? { id: sources[0], ...(labels.has(sources[0]) ? { label: labels.get(sources[0]) } : {}), field: true } : null;
  }

  function readSnapshot() {
    return runtime.getActorSnapshot();
  }

  function currentTick() {
    return runtime.readObservation()?.tick ?? 0;
  }

  function statusOf(actorId) {
    return playStatus({ snapshot: readSnapshot(), playerId: actorId, exited: runtime.hasActorExited(actorId), tick: currentTick() });
  }

  // #867: the level's objectives and the run's outcome, judged by the Moderator from the facts
  // above. They are about the level's player (the session's seat), whichever member is active.
  function objectiveReport() {
    const roles = actorRoles(readSnapshot().actors, presentation);
    return evaluateLevelObjectives({ simConfig, tick: currentTick(), seatId: playerId, roles, ...structuredClone(objectiveFacts) });
  }

  /**
   * Where the seat stands and how the level is going. `endedBy` says the seat has nothing left to play,
   * and why, as the Moderator judges it (#893): "exited", "defeated", or "won" for a level won in place.
   * @returns {import("../contracts/play-view-types.ts").PlayStatus}
   */
  function status() {
    const seat = statusOf(activeId);
    const report = objectiveReport();
    return { ...seat, ...report, endedBy: seatEndedBy({ outcome: report.outcome, playerExited: runtime.hasActorExited(playerId), seat }) };
  }

  /** Seat another party member. Free: no tick runs. */
  function switchTo(ref) {
    const actorId = resolveActorRef(ref);
    if (actorId === undefined) return { ok: false, reason: "unknown_actor", actorId: ref };
    if (!controlIds.includes(actorId)) return { ok: false, reason: "not_playable", actorId };
    activeId = actorId;
    return { ok: true, actorId, status: status() };
  }

  // Strategy progress, per actor, as the Actor keeps it (its context, read off the last frame).
  function strategies() {
    const frame = runtime.getTickFrames().at(-1);
    return structuredClone(frame?.personaViews?.actor?.context?.strategies ?? {});
  }

  // What thinking actors adopted on their own (#308), as the Actor keeps it in its context.
  function cognition() {
    const frame = runtime.getTickFrames().at(-1);
    return structuredClone(frame?.personaViews?.actor?.context?.cognition ?? {});
  }

  // #1180: why a fighter in sight does not cast, as the Actor keeps it: whom its casts take nothing from.
  // Told of actors in sight, about the party or someone else in sight.
  function withHoldsBack(actor, inSight) {
    const { targetId, reason } = runtime.getTickFrames().at(-1)?.personaViews?.actor?.context?.heldBack?.[actor.id] ?? {};
    if (!reason || !(partyIds.includes(targetId) || inSight.some((other) => other.id === targetId))) return actor;
    return { ...actor, holdsBack: { reason, targetId, targetLabel: labels.get(targetId) ?? null } };
  }

  // Every actor id a strategy names may be given as a label.
  function withStrategyRefsResolved(strategy) {
    if (!strategy || typeof strategy !== "object") return strategy;
    const ref = (value) => resolveActorRef(value) ?? value;
    const resolved = structuredClone(strategy);
    for (const goal of Array.isArray(resolved.goals) ? resolved.goals : []) {
      if (goal && typeof goal.target === "string") goal.target = ref(goal.target);
    }
    for (const tactic of Array.isArray(resolved.tactics) ? resolved.tactics : []) {
      if (typeof tactic?.when?.defeated === "string") tactic.when.defeated = ref(tactic.when.defeated);
      if (typeof tactic?.do?.params?.targetId === "string") tactic.do.params.targetId = ref(tactic.do.params.targetId);
    }
    return resolved;
  }

  // Who may be given orders: the party, and every companion: an actor on the seated
  // actor's side that is `friendly` (#311). Same side alone does not make a companion.
  function orderable(actorId) {
    if (controlIds.includes(actorId)) return true;
    const actors = readSnapshot().actors;
    const actor = actors.find((entry) => entry.id === actorId);
    const alignment = actors.find((entry) => entry.id === activeId)?.alignment;
    return actor?.alignment !== undefined && actor.alignment === alignment
      && Boolean(actor.motivations?.includes?.(COMPANION_MOTIVATION));
  }

  // Everyone `order` would accept right now, other than the seated actor, in id order (#272).
  // Your own side is known to you in or out of sight, as the party is.
  function orderableView(snapshot) {
    return snapshot.actors.filter((actor) => actor.id !== activeId && actor.lifecycle === "alive" && !actor.bondLapsed
      && orderable(actor.id))
      .map((actor) => actor.id).sort(compareIds)
      .map((id) => ({ id, label: labels.get(id) ?? null }));
  }

  /** Give `ref` a new strategy. Costs a turn: the seated actor gives it, the ordered actor takes it. */
  async function order(ref, strategy) {
    const actorId = resolveActorRef(ref);
    const refuse = (reason, extra = {}) => ({ ok: false, reason, actorId: actorId ?? ref, tick: currentTick(), status: status(), ...extra });
    if (actorId === undefined) return refuse("unknown_actor");
    if (!orderable(actorId)) return refuse("not_yours");
    // #408: a minion whose leader could not pay its upkeep takes no orders until the bond holds.
    if (readSnapshot().actors.find((actor) => actor.id === actorId)?.bondLapsed) return refuse("bond_lapsed");
    let normalized;
    try {
      normalized = normalizeActorStrategy(withStrategyRefsResolved(strategy));
    } catch (error) {
      return refuse("invalid_strategy", { error: error.message });
    }
    const target = statusOf(actorId);
    if (target.exited || target.defeated) return refuse(target.exited ? "exited" : "defeated");
    const seat = statusOf(activeId);
    const actorCommands = { [actorId]: { kind: "wait" } };
    if (!seat.exited && !seat.defeated) actorCommands[activeId] = { kind: "wait" };
    departures = [];
    const mark = beginTurn();
    await stepWorld({ actorCommands, actorStrategies: { [actorId]: normalized } });
    logTurn({ actorId, order: structuredClone(normalized) });
    return { ok: true, actorId, tick: currentTick(), strategy: normalized, status: status(), cues: cuesSince(mark), events: eventsSince(mark) };
  }

  // Whether any hostile is in sight of a party member still in the level.
  function hostileInSight() {
    const actors = readSnapshot().actors;
    return partyIds.some((id) => {
      const member = actors.find((actor) => actor.id === id);
      if (!member || member.lifecycle !== "alive") return false;
      const visible = readVisible(id);
      return actors.some((other) => other.lifecycle === "alive" && other.alignment !== member.alignment
        && visible?.[other.position.y]?.[other.position.x]);
    });
  }

  const ADVANCE_UNTIL = Object.freeze(["orders_done", "contact"]);
  const SETTLED = new Set(["done", "stalled", "ignored"]);

  /**
   * Let the world run (Phase 2b): up to `ticks` ticks in which the seated actor follows
   * its own strategy if it has one and otherwise waits. Stops early at `until`:
   * "orders_done" when every actor with a strategy is done, stalled or ignoring it;
   * "contact" when a hostile comes into a party member's sight. It also stops when the level
   * has ended for the seat (`status().endedBy`). Each tick is logged.
   */
  async function advance({ ticks = 1, until } = {}) {
    if (!Number.isInteger(ticks) || ticks < 1) throw new Error("advance: ticks must be a positive integer");
    if (until !== undefined && !ADVANCE_UNTIL.includes(until)) {
      throw new Error(`advance: until must be one of ${ADVANCE_UNTIL.join(", ")}`);
    }
    const reached = () => (until === "orders_done" && Object.values(strategies()).every((entry) => SETTLED.has(entry.status)))
      || (until === "contact" && hostileInSight());
    let ran = 0;
    let stoppedBy = "ticks";
    departures = [];
    const mark = beginTurn();
    while (ran < ticks) {
      const { endedBy } = status();
      if (endedBy) {
        stoppedBy = endedBy;
        break;
      }
      if (until && reached()) {
        stoppedBy = until;
        break;
      }
      const auto = Boolean(strategies()[activeId] || initialState.strategies?.[activeId]);
      await stepWorld(auto ? {} : { actorCommands: { [activeId]: { kind: "wait" } } });
      logTurn({ actorId: activeId, ...(auto ? { auto: true } : { command: { kind: "wait" } }) });
      ran += 1;
    }
    if (ran === ticks && status().endedBy === "won") stoppedBy = "won";
    else if (ran === ticks && until && reached()) stoppedBy = until;
    return { ticks: ran, stoppedBy, tick: currentTick(), status: status(), cues: cuesSince(mark), events: eventsSince(mark) };
  }

  /**
   * Replay one logged tick the seated actor spent on its own strategy. It runs what was logged, even past
   * a win: `advance` never logs such a tick now, but runs recorded before #893 did.
   */
  async function autoTick(actorId) {
    departures = [];
    await stepWorld({});
    logTurn({ actorId, auto: true });
    return { tick: currentTick() };
  }

  // What each actor under orders is doing, for a UI or a caller: one line per actor.
  function ordersView() {
    const ordered = Object.entries(strategies()).map(([id, entry]) => {
      const strategy = entry.order ?? initialState.strategies?.[id];
      const goal = strategy?.goals?.[entry.goal];
      return {
        id,
        label: labels.get(id) ?? null,
        status: entry.status,
        goal: entry.goal,
        goals: strategy?.goals?.length ?? 0,
        ...(goal ? { doing: goal } : {}),
        ...(Number.isInteger(entry.tactic) ? { tactic: entry.tactic } : {}),
        ...(entry.reason ? { reason: entry.reason } : {}),
        ...(entry.ignored ? { ignored: entry.ignored } : {}),
      };
    });
    // #620: a thinking actor on your side that adopted a goal of its own (the Actor's `cognition`
    // context) shows it too, `adopted: true`. A hostile's adopted goal is never listed.
    const adopted = Object.entries(cognition())
      .filter(([id, entry]) => entry?.adopted && !ordered.some((row) => row.id === id) && id !== activeId && orderable(id))
      .map(([id, entry]) => ({ id, label: labels.get(id) ?? null, status: entry.status ?? "active", goal: 0, goals: 1,
        doing: entry.adopted, adopted: true }));
    return [...ordered, ...adopted].sort((left, right) => compareIds(left.id, right.id));
  }

  // A cast's target may be a label; what the command means stays the Actor's.
  function withTargetResolved(command) {
    const targetId = command.params?.targetId;
    const resolved = resolveActorRef(targetId);
    if (resolved === undefined || resolved === targetId) return command;
    return { ...command, params: { ...command.params, targetId: resolved } };
  }

  // #497 (Darren, 2026-10-26): a one-turn look at one target. It runs a waiting tick for the
  // seated actor, then records what the seat can read of the target: its vitals, affinities
  // and motivations, capped by the reveal level there (at least 1, so a look always shows
  // the basics). The reading is the seat's memory of that moment, never live state.
  const inspections = new Map();
  async function inspect(command, actorRef) {
    const actorId = actorRef === undefined ? activeId : resolveActorRef(actorRef);
    const targetId = resolveActorRef(command.params?.targetId);
    const refuse = (reason) => ({ tick: currentTick(), accepted: [], status: status(),
      rejected: [{ actorId: actorId ?? actorRef, tick: currentTick() + 1, kind: "inspect", params: { targetId: command.params?.targetId }, reason }] });
    if (actorId === undefined) return refuse("unknown_actor");
    if (!controlIds.includes(actorId)) return refuse("not_playable");
    const before = statusOf(actorId);
    if (before.exited || before.defeated) return refuse(before.exited ? "exited" : "defeated");
    const actors = readSnapshot().actors;
    const target = actors.find((actor) => actor.id === targetId && actor.lifecycle === "alive" && actor.id !== actorId);
    if (!target) return refuse("InvalidTarget");
    const visible = fog ? readVisible() : null;
    if (visible && !visible[target.position.y]?.[target.position.x]) return refuse("TargetNotInSight");
    departures = [];
    const wait = { kind: "wait" };
    const mark = beginTurn();
    await stepWorld({ actorCommands: { [actorId]: wait } });
    logTurn({ actorId, command: { kind: "inspect", params: { targetId } } });
    const after = readSnapshot().actors.find((actor) => actor.id === targetId);
    if (after && after.lifecycle === "alive") {
      remember(actorId, after, readingOf(after, actorId, fog));
    }
    return { tick: currentTick(), rejected: [], status: status(), cues: cuesSince(mark), events: eventsSince(mark),
      accepted: [{ actorId, tick: currentTick(), kind: "inspect", params: { targetId } }] };
  }

  function remember(actorId, target, reading) {
    if (!inspections.has(actorId)) inspections.set(actorId, new Map());
    inspections.get(actorId).set(target.id, { tick: currentTick(), reading });
  }

  // What the seat can read of an actor right now, capped by the reveal level there (at least 1).
  function readingOf(actor, actorId, fogOn) {
    const levels = fogOn && typeof runtime.readRevealLevels === "function" ? runtime.readRevealLevels(actorId) : null;
    const level = levels && !partyIds.includes(actor.id) ? Math.max(1, levels[actor.id] ?? 0) : undefined;
    return toViewActor(actor, presentation, labels, level, castPrices);
  }

  // #519: an actor the seat watches (it pays mana a turn, in core) reads live while in sight and
  // falls back to its last reading, with that age, while out of sight. Other readings are inspections.
  function inspectionsView(snapshot, visible) {
    const kept = inspections.get(activeId) ?? new Map();
    const watching = snapshot.actors.find((actor) => actor.id === activeId)?.watching ?? [];
    const rows = [];
    for (const target of snapshot.actors) {
      if (target.lifecycle !== "alive") continue;
      const watched = watching.includes(target.id);
      const inSight = !visible || visible[target.position.y]?.[target.position.x];
      if (watched && inSight) {
        rows.push({ ...readingOf(target, activeId, Boolean(visible)), inspectedAt: currentTick(), age: 0, watched: true });
        continue;
      }
      const entry = kept.get(target.id);
      if (!entry) continue;
      rows.push({ ...structuredClone(entry.reading), inspectedAt: entry.tick, age: currentTick() - entry.tick, ...(watched ? { watched: true } : {}) });
    }
    return rows.sort((left, right) => compareIds(left.id, right.id));
  }
  noteSight();

  async function act(command, { actorId: actorRef } = {}) {
    if (command?.kind === "inspect") return inspect(command, actorRef);
    if (command?.kind === "watch") {
      const watcher = actorRef === undefined ? activeId : resolveActorRef(actorRef);
      const targetId = resolveActorRef(command.params?.targetId);
      const actors = readSnapshot().actors;
      const target = actors.find((actor) => actor.id === targetId && actor.lifecycle === "alive" && actor.id !== watcher);
      const refuseWatch = (reason) => ({ tick: currentTick(), accepted: [], status: status(),
        rejected: [{ actorId: watcher ?? actorRef, tick: currentTick() + 1, kind: "watch", params: { targetId: command.params?.targetId }, reason }] });
      if (watcher !== undefined && partyIds.includes(watcher)) {
        const watching = actors.find((actor) => actor.id === watcher)?.watching ?? [];
        // Ending a watch needs no sight or live target; beginning one needs both.
        if (!watching.includes(targetId)) {
          if (!target) return refuseWatch("InvalidTarget");
          const visible = fog ? readVisible(watcher) : null;
          if (visible && !visible[target.position.y]?.[target.position.x]) return refuseWatch("TargetNotInSight");
        }
      }
    }
    const normalized = withTargetResolved(normalizePlayCommand(command));
    const actorId = actorRef === undefined ? activeId : resolveActorRef(actorRef);
    const refuse = (reason, who = actorId ?? actorRef) => {
      const action = { actorId: who, tick: currentTick() + 1, kind: normalized.kind, params: { ...normalized.params } };
      return { tick: currentTick(), accepted: [], rejected: [{ ...action, reason }], status: status() };
    };
    if (actorId === undefined) return refuse("unknown_actor");
    if (!controlIds.includes(actorId)) return refuse("not_playable");
    // That actor's game is over once it has left the level or been defeated: no more ticks for it.
    const before = statusOf(actorId);
    if (before.exited || before.defeated) return refuse(before.exited ? "exited" : "defeated");
    departures = [];
    const mark = beginTurn();
    await stepWorld({ actorCommands: { [actorId]: normalized } });
    logTurn({ actorId, command: structuredClone(normalized) });
    const applyFrame = runtime.getTickFrames().filter((frame) => frame?.phaseDetail === "apply").at(-1) || {};
    const accepted = (applyFrame.acceptedActions || [])
      .filter((action) => action?.actorId === actorId && isGameplayAction(action))
      .map(toPlayAction);
    const rejected = (applyFrame.preCoreRejections || [])
      .filter((entry) => entry?.action?.actorId === actorId && isGameplayAction(entry.action))
      .map(toPlayRejection);
    return { tick: currentTick(), accepted, rejected, status: status(), cues: cuesSince(mark), events: eventsSince(mark) };
  }

  // Kinds that run a tick of their own or change the seat: they cannot ride in a shared tick.
  const SINGLE_ACTOR_KINDS = new Set(["inspect", "watch", "switch", "order", "advance"]);

  /**
   * One tick commanding several `ai_controlled` actors at once (#680): `byActor` maps an id or
   * label to its command. The engine already takes one command per actor in a tick, so an AI that
   * drives a whole dungeon side (wardens, hazards) does not advance the world once per actor.
   * Actors left out play their own motivations. An entry for anyone who is not `ai_controlled`
   * (the player's party included), an unknown or finished actor, or a command that needs a tick of
   * its own, is refused and named in `rejected`; the rest still run. No valid entry, no tick.
   */
  async function actTick(byActor) {
    if (!byActor || typeof byActor !== "object" || Array.isArray(byActor) || Object.keys(byActor).length === 0) {
      throw new Error("actTick: needs an object of { actorId: command } with at least one entry");
    }
    const accepted = [];
    const rejected = [];
    const actorCommands = {};
    const refuse = (who, command, reason) => rejected.push({ actorId: who, tick: currentTick() + 1, kind: command?.kind, params: { ...(command?.params ?? {}) }, reason });
    for (const [ref, command] of Object.entries(byActor)) {
      const actorId = resolveActorRef(ref);
      if (actorId === undefined) { refuse(ref, command, "unknown_actor"); continue; }
      if (!aiIds.includes(actorId)) { refuse(actorId, command, "not_playable"); continue; }
      const state = statusOf(actorId);
      if (state.exited || state.defeated) { refuse(actorId, command, state.exited ? "exited" : "defeated"); continue; }
      if (SINGLE_ACTOR_KINDS.has(command?.kind)) { refuse(actorId, command, "single_actor_only"); continue; }
      actorCommands[actorId] = withTargetResolved(normalizePlayCommand(command));
    }
    const ids = Object.keys(actorCommands);
    if (ids.length === 0) return { tick: currentTick(), accepted, rejected, status: status() };
    // The seated actor, if it has no strategy of its own, waits as it does under `advance`.
    const seat = statusOf(activeId);
    if (!actorCommands[activeId] && !seat.exited && !seat.defeated
      && !(strategies()[activeId] || initialState.strategies?.[activeId])) actorCommands[activeId] = { kind: "wait" };
    departures = [];
    const mark = beginTurn();
    await stepWorld({ actorCommands });
    logTurn({ actorCommands: structuredClone(Object.fromEntries(ids.map((id) => [id, actorCommands[id]]))) });
    const applyFrame = runtime.getTickFrames().filter((frame) => frame?.phaseDetail === "apply").at(-1) || {};
    accepted.push(...(applyFrame.acceptedActions || [])
      .filter((action) => ids.includes(action?.actorId) && isGameplayAction(action)).map(toPlayAction));
    rejected.push(...(applyFrame.preCoreRejections || [])
      .filter((entry) => ids.includes(entry?.action?.actorId) && isGameplayAction(entry.action)).map(toPlayRejection));
    return { tick: currentTick(), accepted, rejected, status: status(), cues: cuesSince(mark), events: eventsSince(mark) };
  }

  // The party as the UI lists it: who is seated, where each member stands, and the
  // motivation stack that explains what it does on its own (#310).
  function partyView(snapshot, ids = partyIds) {
    return ids.map((id) => {
      const actor = snapshot.actors.find((entry) => entry.id === id);
      const memberStatus = statusOf(id);
      return {
        id,
        label: labels.get(id) ?? null,
        active: id === activeId,
        ...(actor && !memberStatus.exited ? { position: { ...actor.position } } : {}),
        motivations: [...(actor?.motivations ?? [])],
        status: memberStatus,
      };
    });
  }

  /**
   * The casts of the last tick (#463), as core's turn recorded them: who cast what at whom,
   * what changed on whom, and each path cell with its arrow. Under fog only the cells the
   * seated actor sees are kept, and a cast is shown when any of it is seen or it involves
   * that actor.
   */
  function rawCasts() {
    const frames = typeof runtime.getTickFrames === "function" ? runtime.getTickFrames() : [];
    return frames.filter((frame) => frame?.phaseDetail === "apply").at(-1)?.emittedSnapshot?.view?.turn?.casts ?? [];
  }

  function castsView(snapshot, visible) {
    return rawCasts().flatMap((cast) => {
      const source = snapshot.actors.find((actor) => actor.id === cast.sourceId);
      if (!source) return [];
      const origin = cast.from ?? source.position; // #1164: a shoved caster's cast may leave from where it stood
      const path = cast.path.map((cell, index) => ({ x: cell.x, y: cell.y,
        glyph: asciiCastPathGlyph(index === 0 ? origin : cast.path[index - 1], cell, cast.expression),
        direction: asciiCastPathDirection(index === 0 ? origin : cast.path[index - 1], cell, cast.expression) }))
        .filter((cell) => !visible || visible[cell.y]?.[cell.x]);
      const involved = cast.sourceId === activeId || cast.targetId === activeId;
      if (path.length === 0 && !involved) return [];
      return [{
        sourceId: cast.sourceId,
        sourceLabel: labels.get(cast.sourceId) ?? null,
        kind: cast.kind,
        expression: cast.expression,
        ...(cast.targetId ? { targetId: cast.targetId, targetLabel: labels.get(cast.targetId) ?? null } : {}),
        path,
        changes: cast.changes.map((change) => ({ ...change })),
      }];
    });
  }

  /**
   * What hit each actor last tick and what it regenerated, per vital (#410), as core's turn
   * recorded them: a hit regen cancels still shows. Kept to the seated actor and the living
   * actors it sees, with the vital's pool after the tick.
   */
  function vitalChangesView(snapshot, visible) {
    const frames = typeof runtime.getTickFrames === "function" ? runtime.getTickFrames() : [];
    const changes = frames.filter((frame) => frame?.phaseDetail === "apply").at(-1)?.emittedSnapshot?.view?.turn?.vitalChanges ?? [];
    return changes.flatMap((change) => {
      const actor = snapshot.actors.find((entry) => entry.id === change.actorId);
      const pool = actor?.vitals?.[change.vital];
      if (!actor || !pool || actor.lifecycle !== "alive") return [];
      if (actor.id !== activeId && visible && !visible[actor.position.y]?.[actor.position.x]) return [];
      return [{ actorId: actor.id, label: labels.get(actor.id) ?? null, vital: change.vital,
        hit: change.hit, regen: change.regen, current: pool.current, max: pool.max }];
    });
  }

  /** The rooms the seat has set foot near, with what it has seen done in each (notebook input). */
  function notebookRooms(snapshot) {
    const memory = explored.get(activeId);
    const { width: boardWidth, height: boardHeight } = snapshot.dimensions;
    // #593: the start and exit tiles sit in a room or at its door, one tile outside its rectangle. A tile
    // counts for a room only once the seat's memory holds that very tile (never an unseen one, #497).
    const marked = new Map(); // room id -> { start, exit }
    for (let y = 0; y < boardHeight; y += 1) for (let x = 0; x < boardWidth; x += 1) {
      const terrain = snapshot.terrain[y * boardWidth + x];
      if ((terrain !== "spawn" && terrain !== "exit") || (fog && !memory?.[y]?.[x])) continue;
      const room = rooms.find((r) => x >= r.x - 1 && x <= r.x + r.width && y >= r.y - 1 && y <= r.y + r.height);
      if (room) marked.set(room.id, { ...marked.get(room.id), [terrain === "spawn" ? "start" : "exit"]: true });
    }
    return rooms.flatMap((room) => {
      let known = 0;
      for (let y = room.y; y < room.y + room.height; y += 1) for (let x = room.x; x < room.x + room.width; x += 1) {
        if (!fog || memory?.[y]?.[x]) known += 1;
      }
      if (known === 0) return [];
      const things = [...seenThings].filter(([, roomId]) => roomId === room.id).map(([id]) => snapshot.actors.find((actor) => actor.id === id)).filter(Boolean);
      const done = things.filter((actor) => actor.lifecycle !== "alive"
        || (categoryOf(actor, presentation) === RESOURCE_CATEGORY && !hasLoot(actor))).length;
      return [{ id: room.id, x: room.x, y: room.y, width: room.width, height: room.height,
        seen: things.length, done, explored: known === room.width * room.height,
        start: Boolean(marked.get(room.id)?.start), exit: Boolean(marked.get(room.id)?.exit) }];
    });
  }

  /** @returns {import("../contracts/play-view-types.ts").PlayView} */
  function view() {
    const fogOn = fog && !runtime.hasActorExited(activeId);
    const snapshot = readSnapshot();
    // One visibility grid for the whole view — recomputing LOS per sub-panel dominated vast redraws.
    const visible = fogOn ? readVisible() : null;
    const built = buildPlayView({
        snapshot,
      presentation,
      legend,
      playerId: activeId,
      glyphSet,
      seed: simConfig.seed ?? 0,
      tick: currentTick(),
      status: status(),
      visible,
      explored: fogOn ? explored.get(activeId) ?? null : null,
      fogMemory,
      // #416: with fog, others show what light reveals of them; your own party, everything.
      reveal: fogOn && typeof runtime.readRevealLevels === "function"
        ? Object.fromEntries(Object.entries(runtime.readRevealLevels(activeId)).filter(([id]) => !partyIds.includes(id)))
        : null,
      labels,
      field: typeof runtime.readFieldCells === "function" ? runtime.readFieldCells() : null,
      drawField: typeof runtime.readDrawCells === "function" ? runtime.readDrawCells() : null,
        castPrices,
        movementStamina: simConfig.actionCosts?.movementStamina,
        minionUpkeep,
    });
    const tickNow = currentTick();
    return {
      ...built,
      // #692: what our side's hits read of each actor in sight (a band and its age), never its vitals.
      ...(Array.isArray(built.actors) ? { actors: built.actors.map((actor) => withHoldsBack(withFacing(withCondition(actor, tickNow)), built.actors)) } : {}),
      ...(Array.isArray(built.hazards) ? { hazards: built.hazards.map((actor) => withCondition(actor, tickNow)) } : {}),
      ...(built.player ? { player: withFacing(built.player) } : {}),
      party: partyView(snapshot),
      ...(aiIds.length > 0 ? { aiControlled: partyView(snapshot, aiIds) } : {}),
      rooms: notebookRooms(snapshot),
      inspections: inspectionsView(snapshot, visible),
      lastSeen: lastSeenView(built.actors, visible).map((actor) => withCondition(actor, tickNow)),
      casts: castsView(snapshot, visible),
      vitalChanges: vitalChangesView(snapshot, visible),
      departures: departures.map((entry) => ({ ...entry })),
      defeatMarks: defeatMarks.filter((mark) => !fogOn || visible?.[mark.y]?.[mark.x]).map((mark) => ({ ...mark })),
      orders: ordersView(),
      orderable: orderableView(snapshot),
      battleLog: battleLogView(),
    };
  }

  /**
   * #500: the whole level as the analysis console shows it, with no fog and no revealing:
   * every actor in full, the field on every cell, the event log. For evaluation only; the
   * player-facing `view()` never carries any of it.
   */
  function debugView() {
    return {
      tick: currentTick(),
      seed: simConfig.seed ?? 0,
      // #933: the level's terrain, for judging where a harness may place an element.
      terrain: { width: simConfig.layout?.data?.width ?? null, height: simConfig.layout?.data?.height ?? null,
        cells: Array.isArray(simConfig.layout?.data?.terrain) ? [...simConfig.layout.data.terrain] : null },
      budgetReceiptRef: simConfig.budgetReceiptRef ?? null,
      actionCosts: simConfig.actionCosts ? structuredClone(simConfig.actionCosts) : null,
      // #514: the build's receipt and price list when the caller loaded them (evaluation only).
      costing: costing ? structuredClone(costing) : null,
      actors: readSnapshot().actors.map((actor) => ({ ...structuredClone(actor), label: labels.get(actor.id) ?? null,
        role: categoryOf(actor, presentation) ?? null, exited: runtime.hasActorExited(actor.id) })),
      field: typeof runtime.readFieldCells === "function" ? structuredClone(runtime.readFieldCells()) : null,
      events: eventLog.map((entry) => structuredClone(entry)),
    };
  }

  /** The played commands as a CapturedInputArtifact; `meta` comes from the caller (no clock here). */
  function captureInput({ meta } = {}) {
    if (!meta || ["id", "runId", "createdAt"].some((key) => typeof meta[key] !== "string" || !meta[key])) {
      throw new Error("captureInput: meta with id, runId and createdAt is required");
    }
    return {
      schema: CAPTURED_INPUT_SCHEMA,
      schemaVersion: 1,
      meta: { producedBy: "play-session", ...meta },
      source: { adapter: PLAYER_CAPTURE_ADAPTER },
      contentType: "application/json",
      payload: { playerActorId: playerId, activeActorId: activeId, commands: structuredClone(commandLog),
        ...(arrivingCharacter ? { characterStateId: arrivingCharacter.meta?.id ?? null } : {}) },
    };
  }

  /** #863: a digest of the current play state, what a save records and a resume must reproduce. */
  function stateDigest() {
    return playStateDigest({ actors: readSnapshot().actors, tick: currentTick(),
      exited: configuredIds.filter((id) => runtime.hasActorExited(id)) });
  }

  /** #863: the run so far as an agon/PlaySave (the capture plus level ids, engine version and digest). */
  function save({ meta } = {}) {
    const capture = captureInput({ meta });
    const { tick, exited, atExit, defeated } = status();
    return {
      schema: PLAY_SAVE_SCHEMA,
      schemaVersion: 1,
      meta: capture.meta,
      engineVersion: ENGINE_VERSION,
      level: { simConfigId: simConfig.meta?.id ?? null, initialStateId: initialState.meta?.id ?? null, seed: simConfig.seed ?? 0 },
      stateDigest: stateDigest(),
      tick,
      status: { exited, atExit, defeated },
      capture,
    };
  }

  /**
   * #868: the player's character as it leaves this level, an agon/CharacterState the next level
   * can seat (`createPlaySession({ arrivingCharacter })`). The Configurator writes it; only a
   * player who has left by the exit, or won the level where it stood (#893), has one to carry.
   */
  function characterState({ meta } = {}) {
    if (!runtime.hasActorExited(playerId) && status().endedBy !== "won") throw new Error("characterState: the player has not left the level");
    const actor = readSnapshot().actors.find((entry) => entry.id === playerId);
    return sessionConfigurator.characterStateFromActor({ actor, levelGrants: seatLevelGrants, meta,
      fromLevel: { simConfigId: simConfig.meta?.id ?? null, initialStateId: initialState.meta?.id ?? null } });
  }

  return {
    characterState,
    act,
    actTick,
    order,
    advance,
    autoTick,
    strategies,
    view,
    status,
    switchTo,
    resolveActorRef,
    activeActorId: () => activeId,
    debugView,
    captureInput,
    save,
    stateDigest,
    // #864: the seat's turn events after `seq` (0 for every one kept), as `result.events` hands them out.
    eventsSince: (seq = 0) => eventsSince(seq),
    playerActorId: playerId,
    // #932: whether view() is fogged. A harness reading at a level below the designer's needs it.
    fogged: Boolean(fog),
    // #933: a harness's injections: queue one for the next tick boundary, and read every outcome.
    inject,
    injections: () => (typeof runtime.readInjections === "function" ? runtime.readInjections() : []),
    viabilityReport,
    pricingReport,
  };
}


// The registry's terrain in the level's legend: base tiles, then the frame with
// living barriers and the player drawn in.
function renderBoard(snapshot, { presentation, legend, playerId, glyphSet }) {
  const { width, height } = snapshot.dimensions;
  // Walls join their wall neighbours (#574) unless the level draws walls its own way.
  const wallAt = legend.wall === ASCII_TERRAIN_GLYPHS.wall
    ? wallGlyphAt(width, height, (x, y) => snapshot.terrain[y * width + x] === "wall", glyphSet)
    : () => null;
  // The same neighbour rule as a number per wall cell (#817), for clients that pick art by connectivity.
  const maskAt = legend.wall === ASCII_TERRAIN_GLYPHS.wall
    ? wallMaskAt(width, height, (x, y) => snapshot.terrain[y * width + x] === "wall")
    : () => null;
  // And the 8-neighbour blob mask (#829), outside the level counting as wall, for 47-face atlases.
  const blobAt = legend.wall === ASCII_TERRAIN_GLYPHS.wall
    ? wallBlobMaskAt(width, height, (x, y) => snapshot.terrain[y * width + x] === "wall")
    : () => null;
  const wallMasks = [];
  const wallBlobMasks = [];
  const baseTiles = [];
  for (let y = 0; y < height; y += 1) {
    let row = "";
    const maskRow = [];
    const blobRow = [];
    for (let x = 0; x < width; x += 1) {
      row += wallAt(x, y) ?? legend[snapshot.terrain[y * width + x]] ?? legend.floor;
      maskRow.push(maskAt(x, y));
      blobRow.push(blobAt(x, y));
    }
    baseTiles.push(row);
    wallMasks.push(maskRow);
    wallBlobMasks.push(blobRow);
  }
  const grid = baseTiles.map((row) => row.split(""));
  for (const actor of snapshot.actors) {
    if (actor.lifecycle !== "alive") continue;
    if (categoryOf(actor, presentation) === BARRIER_CATEGORY) grid[actor.position.y][actor.position.x] = legend.barrier;
  }
  const player = snapshot.actors.find((actor) => actor.id === playerId && actor.lifecycle !== "exited");
  if (player) grid[player.position.y][player.position.x] = legend.actor;
  const walls = baseTiles.map((_, y) => [...baseTiles[y]].map((__, x) => snapshot.terrain[y * width + x] === "wall"));
  return { baseTiles, wallMasks, wallBlobMasks, walls, buffer: grid.map((cells) => cells.join("")) };
}

// Fog over the board. Without a sight grid (no fog, or the player has left the map) nothing is hidden.
// With `fogMemory` false (#858) a cell out of sight is unknown even when it was seen before.
function applyFog(frame, visible, explored, fogMemory = true) {
  if (!visible || !explored) {
    return { rows: frame.buffer.slice(), sight: frame.buffer.map((row) => PLAY_SIGHT.VISIBLE.repeat(row.length)), visible: null };
  }
  const rows = [];
  const sight = [];
  frame.buffer.forEach((bufferRow, y) => {
    let row = "";
    let sightRow = "";
    for (let x = 0; x < bufferRow.length; x += 1) {
      if (visible[y]?.[x]) {
        row += bufferRow[x];
        sightRow += PLAY_SIGHT.VISIBLE;
      } else if (fogMemory && explored[y]?.[x] && (fogMemory !== FOG_MEMORY.STRUCTURE || frame.walls?.[y]?.[x])) {
        row += frame.baseTiles[y][x];
        sightRow += PLAY_SIGHT.REMEMBERED;
      } else {
        row += ASCII_FOG_GLYPH;
        sightRow += PLAY_SIGHT.UNKNOWN;
      }
    }
    rows.push(row);
    sight.push(sightRow);
  });
  return { rows, sight, visible };
}

// One actor as the UI sees it: plain data, vitals as records, the active pair named.
// `revealLevel` is core's reveal level for this actor (#416), or undefined when everything
// shows (no fog, or one's own party). At 0 only its glyph and role show (and its colour,
// the kind it has equipped); above 0 its properties show, and any affinity range or
// intensity above the level reads as the level with a `+` (core's `revealedValue`).
export function toViewActor(actor, presentation, labels, revealLevel, upkeepPrices = undefined) {
  const category = categoryOf(actor, presentation) ?? null;
  // Off (#412): every equipped slot ran out of mana and waits for a full pool, so the
  // source has no field; read through core's helpers, never recomputed.
  const equipped = equippedActorAffinityKeys(actor);
  const exhausted = exhaustedActorAffinityKeys(actor);
  const off = equipped.length > 0 && equipped.every((key) => exhausted.includes(key));
  // #454: off for good when full mana can't pay any of its off slots; the dearest upkeep is named.
  const unpayable = off ? unpayableActorAffinities(actor, upkeepPrices).filter((entry) => exhausted.includes(entry.key)) : [];
  const offForGood = unpayable.length > 0 && unpayable.length === exhausted.filter((key) => equipped.includes(key)).length;
  const shown = {
    id: actor.id,
    ...(labels?.has(actor.id) ? { label: labels.get(actor.id) } : {}),
    role: category,
    position: { ...actor.position },
    // #1007: whether it stands in the way. A trap or a pickup does not: core lets you step onto it.
    blocksMovement: actor.capabilities?.blocksMovement !== false,
    activeAffinityKey: actor.activeAffinityKey,
    ...(actor.affinityExhausted ? { affinityExhausted: true } : {}),
    ...(off ? { affinityOff: true } : {}),
    ...(offForGood ? { affinityUnpayable: { upkeep: Math.max(...unpayable.map((entry) => entry.upkeep)), maxMana: actor.vitals.mana?.max ?? 0 } } : {}),
    // Soaked (#420): turns left during which each move costs more stamina; plain to see.
    ...(actor.soaked ? { soaked: actor.soaked } : {}),
    // Light fixture mount (#915): "wall" | "standing", so a client paints a sconce or a brazier without guessing from walls.
    ...(actor.fixture === "wall" || actor.fixture === "standing" ? { fixture: actor.fixture } : {}),
    // #976: the tokens spent on it, for anything in sight: its image shows its power before it is inspected.
    ...tokenCostOf(actor, presentation),
    // #977: likewise what a pickup holds, and the role a minion plays.
    ...(category === RESOURCE_CATEGORY ? pickupOf(actor) : {}),
    ...minionRoleOf(actor, presentation),
  };
  if (revealLevel === 0) return { ...shown, revealed: 0 };
  const capped = (value) => (revealLevel === undefined ? value : revealedValue(value, revealLevel));
  return {
    ...shown,
    ...(revealLevel !== undefined ? { revealed: revealLevel } : {}),
    vitals: structuredClone(actor.vitals),
    affinities: actor.affinities.map((pair) => ({ ...pair, stacks: capped(pair.stacks),
      ...(pair.intensity !== undefined || revealLevel !== undefined ? { intensity: capped(pair.intensity ?? 1) } : {}) })),
    // The stack that explains its behaviour (#310); the board glyph never encodes it.
    motivations: [...(actor.motivations ?? [])],
  };
}

// Holdings are core's data: authored ones, plus one per affinity once an actor is defeated.
// Core says whose may be taken (enemy corpses / intact resources, #406 + AK-7); this only
// lists them, by actor id, in the shape a take command needs.
const holdsUnclaimed = (actor) => (Array.isArray(actor.holdings) ? actor.holdings : []).some((holding) => holding.claimedBy === null);
// A resource still has something to give while it holds an unclaimed holding or, intact, an
// affinity (core derives that reward when it is broken).
const hasLoot = (actor) => holdsUnclaimed(actor) || (actor.lifecycle === "alive" && Array.isArray(actor.affinities) && actor.affinities.length > 0);

/**
 * #977: `{ pickup }`, what a pickup gives, for the one mark a client draws on it: the first holding still
 * to be taken, else the first there was (`spent`). `loot` lists every holding once the player is beside it.
 * An affinity with no holding of its own is still to come: core derives it when the resource is broken.
 */
function pickupOf(actor) {
  const holdings = Array.isArray(actor.holdings) ? actor.holdings : [];
  const derived = (actor.affinities ?? []).filter(({ kind, expression }) => !holdings.some((holding) => holding.id === `affinity:${kind}:${expression}`))
    .map(({ kind, expression }) => ({ kind: "affinity", affinity: kind, expression, claimedBy: null }));
  const all = [...holdings, ...derived];
  const holding = all.find((entry) => entry.claimedBy === null) ?? all[0];
  if (!holding) return {};
  return { pickup: { yields: holding.kind,
    ...(holding.kind === "vital" ? { vital: holding.vitals[0].key, permanence: holding.permanenceMode }
      : { affinity: holding.affinity, expression: holding.expression }),
    spent: holding.claimedBy !== null } };
}
const isSpent = (actor, presentation) => categoryOf(actor, presentation) === RESOURCE_CATEGORY && !hasLoot(actor);

function lootNextTo(snapshot, player) {
  const byId = (a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  return snapshot.actors
    .filter((actor) => actor.id !== player.id && actorHoldingsOpen(actor) && actorHoldingsClaimableBy(player, actor)
      && Array.isArray(actor.holdings)
      && Math.max(Math.abs(actor.position.x - player.position.x), Math.abs(actor.position.y - player.position.y)) <= 1)
    .sort(byId)
    .flatMap((actor) => actor.holdings
      .filter((holding) => holding.claimedBy === null)
      .map((holding) => ({
        targetId: actor.id,
        holdingId: holding.id,
        kind: holding.kind,
        ...(holding.kind === "affinity" ? { affinity: holding.affinity, expression: holding.expression } : {}),
        // #487: what a vital grant changes, so the take message can name it; and whether the
        // source stays on the floor (an intact resource keeps standing once its holdings go).
        ...(holding.kind === "vital" ? { permanenceMode: holding.permanenceMode, vitals: holding.vitals.map((grant) => ({ ...grant })) } : {}),
        ...(actor.lifecycle === "alive" ? { intact: true } : {}),
        position: { ...actor.position },
      })));
}

/**
 * The board and HUD data a UI draws, from one actor-registry snapshot. Pure, so
 * a live session (`createPlaySession().view()`) and a recorded run
 * (`runner/run-viewer.js`) give the UI the same shape. `visible` and `explored`
 * are the fog grids; pass neither for a view with nothing hidden.
 *
 * @param {object} args
 * @param {object} args.snapshot      an actor-registry snapshot (dimensions, terrain, actors)
 * @param {object} args.presentation  actor id -> { category }
 * @param {object} args.legend        terrain kind -> glyph, plus `actor` (the player) and `barrier`
 * @param {string} args.playerId      the actor drawn as the player
 * @param {string}   [args.glyphSet] "unicode" (default) or "ascii" wall glyphs
 * @param {number} args.tick
 * @param {object} args.status        { tick, exited, atExit, defeated }
 * @param {Map}    [args.labels]      actor id -> short label; worked out from the snapshot when absent
 */
/** A living actor the view lists in `actors`: not a barrier or a trap, and no resource with nothing left. */
function isBoardActor(actor, presentation) {
  return actor.lifecycle === "alive" && ![BARRIER_CATEGORY, HAZARD_CATEGORY].includes(categoryOf(actor, presentation))
    && !isSpent(actor, presentation);
}

/** What a step and a sprint cost in stamina, straight and diagonal, on core's formula; null when the actor's price is unknown. */
function moveStaminaCosts(cardinal, soaked) {
  if (!Number.isInteger(cardinal)) return null;
  const at = (x, y) => ({ x, y });
  return {
    step: computeActorMoveStaminaCost(at(0, 0), at(1, 0), undefined, cardinal, soaked),
    diagonal: computeActorMoveStaminaCost(at(0, 0), at(1, 1), undefined, cardinal, soaked),
    sprint: computeActorMoveStaminaCost(at(0, 0), at(2, 0), at(1, 0), cardinal, soaked),
    sprintDiagonal: computeActorMoveStaminaCost(at(0, 0), at(2, 2), at(1, 1), cardinal, soaked),
  };
}

export function buildPlayView({ snapshot, presentation = {}, legend: baseLegend, playerId, tick, status, visible = null, explored = null, fogMemory = true, labels = playActorLabels(snapshot.actors, presentation), field = null, drawField = null, reveal = null, castPrices = undefined, movementStamina = undefined, minionUpkeep = 0, glyphSet = "unicode", seed = 0 }) {
  // Actor glyphs (#575) come from the glyph set; the table rides on the legend for every UI to read.
  const glyphs = actorGlyphs(glyphSet);
  const legend = { ...baseLegend, ...(baseLegend.barrier === ASCII_TERRAIN_GLYPHS.barrier ? { barrier: glyphs.barrier } : {}) };
  const frame = renderBoard(snapshot, { presentation, legend, playerId, glyphSet });
  const fogged = applyFog(frame, visible, explored, fogMemory);
  const inSight = (actor) => !fogged.visible || Boolean(fogged.visible[actor.position?.y]?.[actor.position?.x]);
  const player = snapshot.actors.find((actor) => actor.id === playerId && actor.lifecycle !== "exited") || null;
  const others = snapshot.actors.filter((actor) => actor.id !== playerId && actor.lifecycle === "alive"
    && categoryOf(actor, presentation) !== BARRIER_CATEGORY && inSight(actor));
  return {
    tick,
    rows: fogged.rows,
    sight: fogged.sight,
    // Wall connectivity per cell (#817): the mask behind each wall glyph, null off a wall and in unknown cells.
    wallMasks: frame.wallMasks.map((row, y) => row.map((mask, x) => (fogged.sight[y][x] === PLAY_SIGHT.UNKNOWN ? null : mask))),
    // Reduced 8-neighbour blob mask per wall cell (#829), same sight rule and true-grid derivation.
    wallBlobMasks: frame.wallBlobMasks.map((row, y) => row.map((mask, x) => (fogged.sight[y][x] === PLAY_SIGHT.UNKNOWN ? null : mask))),
    // Floor face variant per cell (#854): a function of the true grid position and the level seed, so it
    // is the same under fog, in any window crop, and on every call. null in unknown cells.
    floorVariants: frame.baseTiles.map((row, y) => [...row].map((_, x) => (fogged.sight[y][x] === PLAY_SIGHT.UNKNOWN ? null : floorVariantAt(x, y, seed)))),
    // Every affinity field on each cell (#287), only where the player sees now: a remembered
    // or unknown cell shows no live field, except the reach of the player's own (Darren,
    // 2026-10-29: you know where your own aura reaches; it tells you nothing about the cell).
    // Sparse floor decor (#884): a slot number on a few cells, null elsewhere; same true-grid rule as the variant.
    floorDecor: frame.baseTiles.map((row, y) => [...row].map((_, x) => (fogged.sight[y][x] === PLAY_SIGHT.UNKNOWN ? null : floorDecorAt(x, y, seed)))),
    field: playField(field, fogged.visible, player?.id),
    // Lasting draw sustains (#815), a grid of their own so emit's marks, tint and cancellation never
    // read them. Same sight rule as `field`; each entry says `expression: "draw"` and never `restores`.
    drawField: playField(drawField, fogged.visible, player?.id, withDrawHelp),
    legend: { ...legend, glyphs, fog: ASCII_FOG_GLYPH, wallGlyphs: legend.wall === ASCII_TERRAIN_GLYPHS.wall ? wallGlyphChars(glyphSet) : [] },
    status,
    // With fog, only traps in sight right now.
    hazards: others.filter((actor) => categoryOf(actor, presentation) === HAZARD_CATEGORY)
      .map((actor) => ({ ...toViewActor(actor, presentation, labels, reveal?.[actor.id], castPrices), restores: onlyRestores(actor, reveal?.[actor.id]) })),
    player: player
      ? {
        ...buildActorHudModel({ ...toViewActor(player, presentation, labels, undefined, castPrices), role: categoryOf(player, presentation) }),
        ...tokenCostOf(player, presentation),
        ...minionRoleOf(player, presentation),
        ...(labels.has(player.id) ? { label: labels.get(player.id) } : {}),
        affinities: player.affinities.map((pair) => ({ ...pair })),
        activeAffinityKey: player.activeAffinityKey,
        ...(player.affinityExhausted ? { affinityExhausted: true } : {}),
        ...(player.soaked ? { soaked: player.soaked } : {}),
        // Equipped slots, read through core's helpers: the count (1 when unset), the
        // equipped keys in equip order, the lasting ones off until mana is full, and
        // the range and intensity of slots run below what is held (#230, #345; full when
        // a key is absent).
        affinitySlots: player.affinitySlots ?? 1,
        equippedAffinityKeys: equippedActorAffinityKeys(player),
        exhaustedAffinityKeys: exhaustedActorAffinityKeys(player),
        // #454: off slots whose upkeep is above max mana never come back; each with its upkeep.
        unpayableAffinities: unpayableActorAffinities(player, castPrices)
          .map((entry) => ({ ...entry, maxMana: player.vitals.mana?.max ?? 0 })),
        equippedAffinityStacks: { ...(player.equippedAffinityStacks ?? {}) },
        equippedAffinityIntensity: { ...(player.equippedAffinityIntensity ?? {}) },
        // Core's rules, stated as data so the UI never restates them: which equipped
        // slots can be cast, how far each reaches and what one cast costs, and the most slots anyone holds.
        castableAffinities: actorCastableAffinities(player, castPrices),
        // #617: what one move costs this actor in stamina (core's formula, soak included), so a UI can say it.
        moveStamina: moveStaminaCosts(movementStamina?.[player.id], Boolean(player.soaked)),
        maxAffinitySlots: MAX_AFFINITY_SLOTS,
        // #408: each minion bound to the player, its mana a turn and whether its bond holds (a lapsed
        // one takes no orders), and the total the player pays a turn, to show beside mana regen.
        minions: minionBonds(snapshot.actors, player.id, minionUpkeep).map((bond) => ({ id: bond.id,
          ...(labels.has(bond.id) ? { label: labels.get(bond.id) } : {}), upkeep: bond.upkeep, lapsed: bond.lapsed })),
        minionUpkeep: minionBonds(snapshot.actors, player.id, minionUpkeep)
          .reduce((sum, bond) => sum + (bond.lapsed ? 0 : bond.upkeep), 0),
        ...(player.minionOf ? { leader: player.minionOf, ...(player.bondLapsed ? { bondLapsed: true } : {}) } : {}),
        position: { ...player.position },
        // #1044: false for a seat that stays where it is, such as a trap an AI drives.
        canMove: player.capabilities?.canMove !== false,
      }
      : null,
    // #1044: the barriers in sight that this seat raised. They stop everyone else; core lets it through its own.
    ownBarriers: snapshot.actors.filter((actor) => player && actor.lifecycle === "alive" && actor.raisedBy === player.id && inSight(actor))
      .map((actor) => ({ ...actor.position })),
    // #1057: an emptied resource leaves `actors`, but one authored to block still stands in the way.
    spentBlockers: others.filter((actor) => isSpent(actor, presentation) && actor.capabilities?.blocksMovement)
      .map((actor) => ({ ...actor.position })),
    // What the player could `take` this turn: unclaimed holdings of defeated actors and
    // intact resources next to it. Whether a take succeeds is still core's call.
    loot: player && player.lifecycle === "alive" ? lootNextTo(snapshot, player) : [],
    // Every OTHER living actor in sight (id, role, position, vitals, affinities), for the
    // UI to draw over the board. Traps are reported in `hazards` instead. A resource with
    // nothing left to take is gone from the board (Darren, 2026-10-30); the session marks
    // where it was for a few ticks.
    actors: others.filter((actor) => isBoardActor(actor, presentation))
      .map((actor) => toViewActor(actor, presentation, labels, reveal?.[actor.id], castPrices)),
    // Darren, 2026-10-30 ("show it as a resource"): a defeated actor in sight that still holds
    // something. `claimable` follows core (#406 + AK-7): enemy corpses yes, same-side no — the
    // board only draws claimable ones as loot; sealed allies still sit here for the g refusal.
    lootBodies: snapshot.actors.filter((actor) => actor.id !== playerId && actor.lifecycle === "defeated"
      && categoryOf(actor, presentation) !== BARRIER_CATEGORY && holdsUnclaimed(actor) && inSight(actor))
      .map((actor) => ({ id: actor.id, ...(labels.has(actor.id) ? { label: labels.get(actor.id) } : {}),
        role: RESOURCE_CATEGORY, position: { ...actor.position }, ...pickupOf(actor),
        claimable: Boolean(player && actorHoldingsClaimableBy(player, actor)) })),
  };
}

// #989: whether all a hazard does is restore (a shrine, a torch), so no client calls it a trap: every
// slot emits a kind that supports. Lit or out of mana alike. Before it is revealed only the slot
// already shown counts, so this never gives a hidden one away.
function onlyRestores(actor, revealLevel) {
  const keys = revealLevel === 0 ? [actor.activeAffinityKey].filter(Boolean) : equippedActorAffinityKeys(actor);
  return keys.length > 0 && keys.every((key) => {
    const [kind, expression] = key.split(":");
    return expression === "emit" && affinityRole(kind, expression) === "support";
  });
}

// #485: whether a field helps or harms, and which vital, from the one affinity table (never per kind).
function withHelp(entry) {
  const row = AFFINITY_TABLE.find((candidate) => candidate.kind === entry.kind);
  return { ...entry, ...(entry.sources ? { sources: [...entry.sources] } : {}),
    ...(row ? { restores: row.outward === "restore", vital: row.primaryVital } : {}) };
}

// #815: a draw drains every receiver (the table's `inward` column), so it never restores; the vital is the kind's own.
function withDrawHelp(entry) {
  const row = AFFINITY_TABLE.find((candidate) => candidate.kind === entry.kind);
  return { ...entry, expression: "draw", ...(entry.sources ? { sources: [...entry.sources] } : {}),
    ...(row ? { restores: false, vital: row.primaryVital } : {}) };
}

/**
 * Core's per-cell field grid, emptied outside the visible set (all of it without fog). Out of
 * sight, a cell keeps only the kind of the viewer's own field there, marked `own`: no strength,
 * and no other source.
 */
function playField(field, visible, viewerId = null, help = withHelp) {
  if (!Array.isArray(field) || field.length === 0) return null;
  return field.map((row, y) => row.map((cell, x) => {
    if (!visible || visible[y]?.[x]) return cell.map((entry) => help(entry));
    return viewerId ? cell.filter((entry) => entry.sources?.includes(viewerId))
      .map((entry) => help({ kind: entry.kind, sources: [viewerId], own: true })) : [];
  }));
}

/**
 * Where the player stands, read from a snapshot: gone (`exited`, core's exit-dwell
 * rule), standing on exit terrain (`atExit`), or `defeated` (core's lifecycle verdict,
 * read here, never recomputed).
 */
export function playStatus({ snapshot, playerId, exited, tick }) {
  const player = exited ? null : snapshot.actors.find((actor) => actor.id === playerId);
  const terrain = player ? snapshot.terrain[player.position.y * snapshot.dimensions.width + player.position.x] : null;
  const atExit = Boolean(player && player.lifecycle === "alive" && terrain === "exit");
  const defeated = Boolean(player && player.lifecycle === "defeated");
  return { tick, exited: Boolean(exited), atExit, defeated };
}

/**
 * The legend a level's board is drawn with: the render vocabulary, the level's
 * own `layout.data.render` overrides, and `@` for the player.
 */
export function playLegend(simConfig) {
  return { ...ASCII_TERRAIN_GLYPHS, ...(simConfig?.layout?.data?.render || {}), actor: "@" };
}

const UNSEATABLE_CATEGORIES = Object.freeze([BARRIER_CATEGORY, HAZARD_CATEGORY, RESOURCE_CATEGORY]);

/**
 * The actor a play view centres on when the caller names none: the first (by id)
 * `user_controlled` actor, else the first delver, else the first actor that is not level
 * furniture (#951: a barrier, hazard or resource is never seated). Undefined when there is none.
 */
export function defaultPlayerActorId(initialState) {
  const sourceActors = (Array.isArray(initialState?.actors) ? initialState.actors : [])
    .filter((actor) => typeof actor?.id === "string" && actor.id);
  const byId = (a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const categoryOf = (id) => initialState.presentation?.[id]?.category ?? null;
  return (sourceActors.filter((actor) => actor.motivations?.includes?.(PLAYER_MOTIVATION)).sort(byId)[0]
    ?? sourceActors.filter((actor) => actor.motivations?.includes?.(AI_MOTIVATION)).sort(byId)[0]
    ?? sourceActors.filter((actor) => categoryOf(actor.id) === "delver").sort(byId)[0]
    ?? sourceActors.filter((actor) => !UNSEATABLE_CATEGORIES.includes(categoryOf(actor.id))
      && actor.raisedBy === undefined).sort(byId)[0])?.id;
}

/** Every actor authored `ai_controlled`, by id: the actors an AI may seat and command. */
export function aiControlledActorIds(initialState) {
  return (Array.isArray(initialState?.actors) ? initialState.actors : [])
    .filter((actor) => typeof actor?.id === "string" && actor.id && actor.motivations?.includes?.(AI_MOTIVATION))
    .map((actor) => actor.id)
    .sort(compareIds);
}

/** Every actor authored `user_controlled`, by id: the actors a player may seat. */
export function playableActorIds(initialState) {
  return (Array.isArray(initialState?.actors) ? initialState.actors : [])
    .filter((actor) => typeof actor?.id === "string" && actor.id && actor.motivations?.includes?.(PLAYER_MOTIVATION))
    .map((actor) => actor.id)
    .sort(compareIds);
}

/** The party: every playable actor, and the seated one even when it is not playable. */
export function seatedPartyIds(initialState, seatId) {
  const partyIds = playableActorIds(initialState);
  return seatId === undefined || partyIds.includes(seatId) ? partyIds : [seatId, ...partyIds];
}

// Natural order, so "w-2" comes before "w-10".
function compareIds(a, b) {
  return a.localeCompare(b, "en", { numeric: true });
}

const LABEL_LETTERS = Object.freeze({ delver: "D", warden: "W", hazard: "H", barrier: "B", resource: "R" });

/**
 * Short, stable names for a level's actors: the role's letter and the actor's place
 * among that role in id order (`D1`, `W2`, `H3`; `A` for an actor with no role).
 * They depend only on the level, so they never change during a game.
 */
export function playActorLabels(actors, presentation = {}) {
  const counts = new Map();
  const labels = new Map();
  const ids = (Array.isArray(actors) ? actors : []).map((actor) => actor?.id).filter((id) => typeof id === "string" && id);
  for (const id of [...new Set(ids)].sort(compareIds)) {
    const letter = LABEL_LETTERS[presentation[id]?.category] ?? "A";
    const n = (counts.get(letter) ?? 0) + 1;
    counts.set(letter, n);
    labels.set(id, `${letter}${n}`);
  }
  return labels;
}

export const PLAYER_CAPTURE_ADAPTER = "player";

/**
 * Re-run a captured game on its level: a fresh session that acts each logged
 * command in order. Throws when the capture is not a player capture, or when a
 * command lands on a different tick than it did when played, which means the
 * level or the rules changed since.
 */
export async function replayPlaySession({ simConfig, initialState, capturedInput, ...options } = {}) {
  if (capturedInput?.schema !== CAPTURED_INPUT_SCHEMA || capturedInput?.source?.adapter !== PLAYER_CAPTURE_ADAPTER) {
    throw new Error("replayPlaySession: capturedInput is not a player capture");
  }
  const { playerActorId, activeActorId, commands } = capturedInput.payload ?? {};
  if (!Array.isArray(commands)) throw new Error("replayPlaySession: capture has no commands");
  // #868: a capture of a level entered with a carried character replays only with that character.
  const startedWith = capturedInput.payload?.characterStateId;
  const given = options.arrivingCharacter ? options.arrivingCharacter.meta?.id ?? null : undefined;
  if (startedWith !== given) {
    throw new Error(startedWith === undefined
      ? `replayPlaySession: the capture started with the level's own character, not ${given}`
      : `replayPlaySession: the capture started with character ${startedWith}, not ${given ?? "the level's own"}`);
  }
  const session = await createPlaySession({ simConfig, initialState, playerActorId, ...options });
  for (const entry of commands) {
    let result;
    // #933: an injection queued between ticks is queued again at the same point; it runs no tick.
    if (entry.inject !== undefined) {
      session.inject(entry.inject);
      continue;
    }
    // A tick depends on who was seated, so the replay reseats first (#1023). Older captures name the
    // seat on orders only.
    if (entry.seat !== undefined) session.switchTo(entry.seat);
    const actorId = entry.actorId ?? playerActorId;
    if (entry.order !== undefined) {
      result = await session.order(entry.actorId, entry.order);
    } else if (entry.auto) {
      session.switchTo(entry.actorId);
      result = await session.autoTick(entry.actorId);
    } else if (entry.actorCommands !== undefined) {
      result = await session.actTick(entry.actorCommands);
    } else {
      result = await session.act(entry.command, { actorId });
      // An inspect is a waiting turn. A replay whose sight differs (fog turned on since) still plays it.
      if (entry.command?.kind === "inspect" && result.accepted.length === 0) result = await session.act({ kind: "wait" }, { actorId });
    }
    if (result.tick !== entry.tick) {
      throw new Error(`replayPlaySession: command for tick ${entry.tick} ran at tick ${result.tick}; the level does not match this capture`);
    }
  }
  if (activeActorId !== undefined) session.switchTo(activeActorId);
  return session;
}

/**
 * #863: resume a saved run. Refuses a save from another level (`PLAY_SAVE_WRONG_LEVEL`),
 * replays its capture through the real tick loop, and checks the result against the save's
 * digest and tick. A replay that lands elsewhere, or cannot be replayed, throws
 * `PLAY_SAVE_STALE`, naming the engine that made the save and this one. A version change
 * alone is not stale: when the digest matches, the run resumes.
 */
export async function resumePlaySession({ simConfig, initialState, save, ...options } = {}) {
  const check = validatePlaySave(save);
  if (!check.ok) throw playSaveError("PLAY_SAVE_INVALID", `resumePlaySession: not a valid save (${check.errors.join("; ")})`);
  const here = { simConfigId: simConfig?.meta?.id ?? null, initialStateId: initialState?.meta?.id ?? null };
  if (save.level.simConfigId !== here.simConfigId || save.level.initialStateId !== here.initialStateId) {
    throw playSaveError("PLAY_SAVE_WRONG_LEVEL",
      `resumePlaySession: the save is for level ${save.level.simConfigId} / ${save.level.initialStateId}, not ${here.simConfigId} / ${here.initialStateId}`);
  }
  const stale = (detail) => playSaveError("PLAY_SAVE_STALE",
    `resumePlaySession: the save was made with engine ${save.engineVersion} and this is ${ENGINE_VERSION}; ${detail}`);
  let session;
  try {
    session = await replayPlaySession({ simConfig, initialState, capturedInput: save.capture, ...options });
  } catch (error) {
    throw stale(`its commands no longer replay (${error.message})`);
  }
  const tick = session.status().tick;
  if (tick !== save.tick || session.stateDigest() !== save.stateDigest) {
    throw stale(`replaying it reaches a different state (tick ${tick}, saved ${save.tick})`);
  }
  return session;
}
