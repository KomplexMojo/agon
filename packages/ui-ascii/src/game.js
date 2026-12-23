/**
 * The game controller: turns intents into play-session commands and tracks
 * presentation state (which level, how many turns, the last message). No
 * terminal IO and no rules — `cli.mjs` owns the terminal, the runtime play
 * session owns the simulation.
 */
import { createGameController } from "../../runtime/src/controls/game-controller.js";
import { createPlaySession } from "../../runtime/src/runner/play-session.js";
import { ROLE_TAG } from "../../runtime/src/render/affinity-role.js";
import { renderScreen, paintBoardRow } from "./screen.js";
import { buildAsciiCellStyles } from "../../runtime/src/render/ascii-cell-style.js";

// The message helpers moved to runtime (#505); this module keeps exporting the ones it always did.
export { affinityLabel, battleLines, allyWarningLines, vitalChangeLine, HOLD_ORDER_TICKS } from "../../runtime/src/controls/messages.js";

/** #1001: the messages where the terminal names its key; the shared catalogue names none. */
export const TERMINAL_MESSAGES = Object.freeze({
  "rejection.NoActiveAffinity": () => "Nothing is equipped. Press i to equip an affinity.",
  "take.stillStanding": ({ targetId, targetLabel }) => `${targetLabel ?? targetId} is still standing: defeat it first, then g takes what it held.`,
  "level.won": () => "You won the level! Press Enter for the next level, r to replay, q to quit.",
  "level.last": () => "That was the last level. Press r to replay it or q to quit.",
  "relevel.equipFirst": () => "Equip it first (press its number).",
});

/** The key hint of each list panel, after its title. */
const LIST_PANEL_KEYS = Object.freeze({
  loot: "a number picks, Esc closes",
  order_actor: "a number picks, Esc closes",
  order_goal: "a number gives the order, a turn; Esc closes",
});

const AFFINITY_KEYS = "a number equips or unequips; Tab picks, + / - range, ] / [ intensity; Esc closes";
const NOTEBOOK_KEYS = "what you remember; m or Esc closes";
const AIM_KEYS = "Move keys aim, Enter casts along the line: it hits the first actor or wall, Tab targets, Esc cancels";
const RAISE_KEYS = "Move keys aim, Enter raises a barrier line there, Esc cancels";

/** #593: a start or exit mark in the board's own S and E colours (the `\u001b` codes also reach the phone page). */
function paintMark(glyph, mark, legend, color) {
  if (!color) return glyph;
  const style = buildAsciiCellStyles(legend)[{ start: legend?.spawn, exit: legend?.exit }[mark]];
  return paintBoardRow(glyph, { [glyph]: style }, null, null, color === "256" ? "256" : "truecolor");
}

/** What Enter does in a target picker, by the model's action. */
const PICKER_ENTER = Object.freeze({
  cast: "cast", inspect: "spend a turn looking", watch: "to begin, 1 mana a turn", unwatch: "to stop",
});

/**
 * The shared controller plus this client's `screen()`. Takes the controller's options; `messages` goes over
 * `TERMINAL_MESSAGES`, so a client with no keys passes `DEFAULT_MESSAGES`.
 * @param {Parameters<typeof createGameController>[0]} [options]
 */
export async function createGame(options = {}) {
  const controller = await createGameController({ createSession: createPlaySession, ...options, messages: { ...TERMINAL_MESSAGES, ...options.messages } });
  function panelLines(color = false) {
    const { panel, view } = controller.frame();
    if (!panel) return null;
    // #822: the words are the shared panel model's; which keys do it is this client's to add.
    const model = controller.panelModel();
    const { title, lines, choices } = model;
    if (panel.type === "aim") return [`${title}: ${lines.join(" ")}`, `  ${model.action === "raise" ? RAISE_KEYS : AIM_KEYS}`];
    if (panel.type === "target") return [`${title}: ${lines.join(" ")}   Tab next, Enter ${PICKER_ENTER[model.action]}, Esc cancel`];
    if (panel.type === "affinities") {
      return [`${title} (${AFFINITY_KEYS}):`, ...choices.map(({ index, label, note, role }) => (
        `${index === model.selected ? ">" : " "} ${index + 1}) ${label}${note ? `  [${note}]` : ""} ${ROLE_TAG[role] ?? ""}`))];
    }
    if (panel.type === "map") {
      const { rows, legend } = model.map;
      const drawn = rows.map((row) => `  ${row.map(({ glyph, mark }) => (mark ? paintMark(glyph, mark, view.legend, color) : glyph)).join("")}`);
      return [`${title} (${NOTEBOOK_KEYS}):${rows.length && lines.length ? `   ${lines.join(" ")}` : ""}`,
        ...(rows.length ? drawn : lines.map((line) => `  ${line}`)),
        `  ${legend.map(({ glyph, label }) => `${glyph} ${label}`).join("  ")} (of what you have seen)`];
    }
    return [`${title} (${LIST_PANEL_KEYS[model.type]}):`,
      ...lines.map((line) => `  ${line}`), ...choices.map(({ index, label }) => `  ${index + 1}) ${label}`)];
  }


  /** @param {{ color?: boolean|string, parts?: boolean }} [options] `color` and `parts` as `renderScreen` takes them */
  function screen({ color = false, parts = false } = {}) {
    const frame = controller.frame();
    return renderScreen({
      parts,
      view: frame.view,
      levelName: frame.levelName,
      grade: frame.grade,
      levelIndex: frame.levelIndex,
      levelCount: frame.levelCount,
      turns: frame.turns,
      message: frame.message,
      showHelp: frame.showHelp,
      color,
      panel: panelLines(color),
      windowSize: frame.windowSize,
      aim: frame.aim,
    });
  }

  // `frame` is handed on as well: a graphical client that runs this game draws the board from it
  // (`buildBoardFrame`) and keeps `screen({ parts })` for the text bands.
  return { ...controller, screen };
}
