/**
 * `@agon-engine/engine/terminal` (#828): the reference terminal client, for a game that runs it
 * as is (the phone app does, in the page). `createGame`, the ASCII screen, terminal key decoding
 * and ANSI to HTML. Re-exports only. The control names these modules share are on `/client`, so
 * they are listed name by name (`docs/engine-api.md`, "One home per name").
 */
export {
  TERMINAL_MESSAGES, createGame,
} from "../../ui-ascii/src/game.js";
export {
  affinityLines, battleLogLines, defeatCause, defeatSentence, departuresLine, exhaustedAffinityNote, fieldHereLine,
  goalLadder, hudLine, inSightLine, inspectionLines, moveCostLine, ordersLine, overlayActors, overlayCastPaths,
  overlayDefeatMarks, overlayFieldMarks, overlayHazards, paint, paintBoardRow, partyLine, renderScreen,
  revealedDetail, soakedNote, statusLine, xterm256Index,
} from "../../ui-ascii/src/screen.js";
export {
  HELP_LINES, WATCH_HELP_LINES, intentForKey, logicalKeyForTerminalKey, splitKeys, terminalKeysForLogicalKeys,
  watchIntentForKey,
} from "../../ui-ascii/src/keymap.js";
export * from "../../ui-ascii/src/html.js";
