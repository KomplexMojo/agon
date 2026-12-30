/**
 * `@agon-engine/engine/client` (#828): everything a game client needs to play a level and draw it.
 * The play session, the shared game controller and its intents and messages, the board frame, the
 * HUD and overlay models, and the observed window size. Re-exports only: the modules named here
 * are where the code lives. Resource bundle and sprite names are on `/skin` and the help text on
 * `/terminal`, so their modules are listed name by name (`docs/engine-api.md`, "One home per name").
 */
/**
 * The types of what `view()` returns (#1192): a named re-export carries no JSDoc type, so each is named.
 * @typedef {import("../../runtime/src/render/client-surface.js").PlayView} PlayView
 * @typedef {import("../../runtime/src/render/client-surface.js").PlayPlayer} PlayPlayer
 * @typedef {import("../../runtime/src/render/client-surface.js").PlayPlayerVital} PlayPlayerVital
 * @typedef {import("../../runtime/src/render/client-surface.js").PlayActor} PlayActor
 * @typedef {import("../../runtime/src/render/client-surface.js").PlayHazard} PlayHazard
 * @typedef {import("../../runtime/src/render/client-surface.js").PlayAffinity} PlayAffinity
 * @typedef {import("../../runtime/src/render/client-surface.js").PlayPickup} PlayPickup
 * @typedef {import("../../runtime/src/render/client-surface.js").PlayStatus} PlayStatus
 * @typedef {import("../../runtime/src/render/client-surface.js").PlayObjective} PlayObjective
 * @typedef {import("../../runtime/src/render/client-surface.js").PlayFieldEntry} PlayFieldEntry
 * @typedef {import("../../runtime/src/render/client-surface.js").PlayLoot} PlayLoot
 * @typedef {import("../../runtime/src/render/client-surface.js").PlayPartyMember} PlayPartyMember
 * @typedef {import("../../runtime/src/render/client-surface.js").PlayCast} PlayCast
 * @typedef {import("../../runtime/src/render/client-surface.js").PlayDeparture} PlayDeparture
 * @typedef {import("../../runtime/src/render/client-surface.js").PlayOrder} PlayOrder
 * @typedef {import("../../runtime/src/render/client-surface.js").PlayBattleLogRow} PlayBattleLogRow
 */

export {
  DEFAULT_MESSAGES, ENGINE_VERSION, FLOOR_DECOR_COUNT, FLOOR_VARIANT_COUNT, FOG_MEMORY, HUD_VITAL_LABELS, ICON_SHAPES,
  MESSAGE_IDS, PLAY_COMMAND_KINDS, PLAY_DIRECTIONS, PLAY_DIRECTION_STEPS, PLAY_SAVE_SCHEMA, PLAY_SIGHT,
  WALL_BLOB_BITS, WALL_BLOB_MASKS, WALL_NEIGHBOUR_BITS, buildActorHudModel, buildAffinityBoardOverlayModel,
  buildBoardDrawModel, buildBoardFrame, buildHelpModel, buildIconModel, buildNotices, createPlaySession,
  formatMessage, normalizePlayCommand, playWindowBounds, replayPlaySession, resumePlaySession, validatePlaySave,
  wallBlobSlot,
} from "../../runtime/src/render/client-surface.js";
export {
  INTENT, INTENT_BINDINGS, MOVE_BINDINGS, MOVE_DIRECTIONS, WATCH_BINDINGS, WATCH_INTENT, intentForLogicalKey,
  watchIntentForLogicalKey,
} from "../../runtime/src/controls/intents.js";
export * from "../../runtime/src/controls/game-controller.js";
export * from "../../runtime/src/controls/messages.js";
export * from "../../runtime/src/render/window-size.js";
export * from "../../runtime/src/render/affinity-role.js";
