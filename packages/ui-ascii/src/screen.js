/**
 * Draws one screen as text. Pure: takes the play session's view and returns a
 * string, so it renders the same in a test as on a terminal.
 *
 * Nothing here decides meaning. Board glyphs come from core's frame buffer;
 * vital labels, order and colours come from runtime's HUD model
 * (`render/actor-hud-model.js`); trap and other actors' letters come from the
 * ASCII snapshot vocabulary (`render/visualization-snapshot.js`); every board colour
 * comes from `render/ascii-cell-style.js`, which reads the approved palette.
 * This module only lays them out and turns hex into terminal escape codes.
 */
import {
  ASCII_REMEMBERED_FLOOR_MONO,
  asciiActorCellStyle,
  asciiCastPathCellStyle,
  asciiFieldCellStyle,
  asciiRememberedCellStyle,
  buildAsciiCellStyles,
} from "../../runtime/src/render/ascii-cell-style.js";
import { PLAY_SIGHT, PLAYER_MOTIVATION } from "../../runtime/src/runner/play-session.js";
import { ASCII_AIM_GLYPH, ASCII_ENTITY_GLYPHS, ASCII_FIELD_MARK_GLYPH, ASCII_TERRAIN_GLYPHS, asciiGlyphForActor } from "../../runtime/src/render/visualization-snapshot.js";
import { HELP_LINES } from "./keymap.js";
import { playWindowBounds } from "../../runtime/src/render/window-size.js";
import { GAME_COLOR_PALETTE } from "../../runtime/src/contracts/game-elements.js";
import { HUD_VITAL_LABELS } from "../../runtime/src/render/actor-hud-model.js";
import { conditionNote } from "../../runtime/src/render/battle-log-lines.js";
import { motivationNote, revealNote, slotLevelLabel } from "../../runtime/src/controls/messages.js";

export { motivationNote, revealNote, slotLevelLabel };

const BAR_WIDTH = 10;
const RESET = "\u001b[0m";

/**
 * The colour depth a `color` option asks for: `"256"` for xterm-256 terminals
 * (macOS Terminal reads 24-bit codes as separate attributes, #286), anything
 * else truthy for 24-bit.
 */
function depthOf(color) {
  return color === "256" ? "256" : "truecolor";
}

const CUBE_LEVELS = [0, 95, 135, 175, 215, 255];

/** The nearest xterm-256 index for an RGB colour: the 6×6×6 cube or the grey ramp. */
export function xterm256Index(r, g, b) {
  const nearestLevel = (channel) => CUBE_LEVELS.reduce((best, level, i) =>
    (Math.abs(level - channel) < Math.abs(CUBE_LEVELS[best] - channel) ? i : best), 0);
  const [cr, cg, cb] = [r, g, b].map(nearestLevel);
  const cube = [CUBE_LEVELS[cr], CUBE_LEVELS[cg], CUBE_LEVELS[cb]];
  const greyStep = Math.max(0, Math.min(23, Math.round(((r + g + b) / 3 - 8) / 10)));
  const grey = 8 + greyStep * 10;
  const distance = (target) => (target[0] - r) ** 2 + (target[1] - g) ** 2 + (target[2] - b) ** 2;
  return distance([grey, grey, grey]) < distance(cube) ? 232 + greyStep : 16 + 36 * cr + 6 * cg + cb;
}

/** ANSI for a palette hex at a colour depth; layer 38 is foreground, 48 background. */
function ansiForHex(hex, layer = 38, depth = "truecolor") {
  const match = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(String(hex || ""));
  if (!match) return "";
  const [r, g, b] = match.slice(1).map((part) => parseInt(part, 16));
  if (depth === "256") return `\u001b[${layer};5;${xterm256Index(r, g, b)}m`;
  return `\u001b[${layer};2;${r};${g};${b}m`;
}

export function paint(text, hex, color) {
  if (!color) return text;
  const code = ansiForHex(hex, 38, depthOf(color));
  return code ? `${code}${text}${RESET}` : text;
}

/**
 * Colour one board row cell by cell; characters with no style stay plain.
 * `cellStyles` (column -> style) overrides the per-character style, which is
 * how an actor's affinity colours its cell. `sightRow` (the play session's
 * fog of war) dims the cells the player only remembers. `fieldRow` (the view's
 * per-cell affinity fields) tints `floorChar` cells by the fields on them.
 */
export function paintBoardRow(row, styles, cellStyles = null, sightRow = null, depth = "truecolor", fieldRow = null, floorChar = null) {
  let out = "";
  let open = null;
  for (let x = 0; x < row.length; x += 1) {
    const char = row[x];
    // Floor shows the affinity fields on it (#287); actors and traps keep their own fill.
    const tile = char === floorChar || char === ASCII_FIELD_MARK_GLYPH ? asciiFieldCellStyle(styles[floorChar] || null, fieldRow?.[x]) : styles[char] || null;
    const base = cellStyles?.get(x) || tile;
    const style = sightRow?.[x] === PLAY_SIGHT.REMEMBERED ? asciiRememberedCellStyle(base) : base;
    const code = style ? `${ansiForHex(style.bg, 48, depth)}${ansiForHex(style.fg, 38, depth)}` : "";
    if (code !== open) {
      out += open ? RESET : "";
      out += code;
      open = code || null;
    }
    out += char;
  }
  return open ? `${out}${RESET}` : out;
}

/** Without colour, remembered floor is drawn blank so it never reads as floor in sight (#284). */
function monoBoardRow(row, sightRow, floorChar) {
  if (!sightRow || !floorChar) return row;
  return [...row].map((char, x) => (char === floorChar && sightRow[x] === PLAY_SIGHT.REMEMBERED
    ? ASCII_REMEMBERED_FLOOR_MONO : char)).join("");
}

/** `current/max (+regen)`: the regen is what the vital gains each turn before any upkeep or harm. */
function vitalAmount(vital) {
  return `${vital.current}/${vital.max} (+${vital.regen})`;
}

function vitalBar(vital, color) {
  const filled = Math.round(Math.max(0, Math.min(1, vital.fraction)) * BAR_WIDTH);
  const bar = "█".repeat(filled) + "░".repeat(BAR_WIDTH - filled);
  return `${vital.label} ${paint(bar, vital.colorHex, color)} ${vitalAmount(vital)}`;
}

function overlay(rows, entities, playerPosition, glyphFor) {
  if (!Array.isArray(entities) || entities.length === 0) return rows;
  const grid = rows.map((row) => row.split(""));
  for (const entity of entities) {
    const { x, y } = entity?.position || {};
    if (!grid[y] || grid[y][x] === undefined) continue;
    if (playerPosition && playerPosition.x === x && playerPosition.y === y) continue;
    grid[y][x] = glyphFor(entity);
  }
  return grid.map((cells) => cells.join(""));
}

/**
 * Core's frame buffer draws only the player, so other actors (`view.actors`,
 * present once NPCs take turns) are drawn over it. The player's own cell is
 * never overwritten.
 * @param {string[]} rows
 * @param {any[]} actors
 * @param {any} playerPosition
 * @param {any} [glyphs]
 */
export function overlayActors(rows, actors, playerPosition, glyphs) {
  return overlay(rows, actors, playerPosition, (actor) => asciiGlyphForActor(actor, glyphs));
}

/** Traps (`view.hazards`) are not in core's buffer either; actors stand over them. */
export function overlayHazards(rows, hazards, playerPosition, glyphs) {
  return overlay(rows, hazards, playerPosition, () => (glyphs ?? ASCII_ENTITY_GLYPHS).hazard);
}

/**
 * Row -> (column -> style) for every trap and actor with an affinity. Later
 * entries win a shared cell, so actors cover traps and the player covers all.
 */
function actorCellStyles(view) {
  const byRow = new Map();
  const entities = [
    ...(Array.isArray(view.hazards) ? view.hazards : []),
    ...(Array.isArray(view.lastSeen) ? view.lastSeen : []),
    ...(Array.isArray(view.actors) ? view.actors : []),
    view.player,
  ].filter(Boolean);
  for (const entity of entities) {
    const style = asciiActorCellStyle(entity);
    const { x, y } = entity.position || {};
    if (!style || !Number.isInteger(x) || !Number.isInteger(y)) continue;
    if (!byRow.has(y)) byRow.set(y, new Map());
    byRow.get(y).set(x, style);
  }
  return byRow;
}

/**
 * The casts of the last tick on the board (#463): each floor cell on a path shows its arrow
 * (`view.casts[].path[].glyph`, from runtime render) for that turn. Actors, traps and walls
 * keep their own glyphs. With colour, the cell takes the cast affinity's tint.
 */
export function overlayCastPaths(rows, casts, floorChar, styles = null, cellStyles = null) {
  if (!Array.isArray(casts) || casts.length === 0 || !floorChar) return rows;
  const grid = rows.map((row) => row.split(""));
  for (const cast of casts) {
    for (const cell of cast.path || []) {
      if (!cell.glyph || grid[cell.y]?.[cell.x] !== floorChar) continue;
      grid[cell.y][cell.x] = cell.glyph;
      if (!styles || !cellStyles) continue;
      if (!cellStyles.has(cell.y)) cellStyles.set(cell.y, new Map());
      cellStyles.get(cell.y).set(cell.x, asciiCastPathCellStyle(styles[floorChar] || null, cast.kind));
    }
  }
  return grid.map((cells) => cells.join(""));
}

/**
 * #479: `:` on each empty floor cell an active field covers, so a field shows without colour.
 * Out of sight only your own field's reach is kept (play-session), so it shows on fog too.
 */
export function overlayFieldMarks(rows, field, floorChar, fogChar = null) {
  if (!Array.isArray(field) || !floorChar) return rows;
  return rows.map((row, y) => [...row].map((char, x) => ((char === floorChar || (fogChar && char === fogChar)) && field[y]?.[x]?.length
    ? ASCII_FIELD_MARK_GLYPH : char)).join(""));
}

/** #490: an `x` on the floor tile of a recent defeat, in the palette's hazard colour, until it ages out. */
const DEFEAT_MARK_GLYPH = "x";
// Where a resource was emptied (Darren, 2026-10-30): it shows briefly, then is gone.
const SPENT_MARK_GLYPH = "*";
export function overlayDefeatMarks(rows, marks, floorChar, styles = null, cellStyles = null) {
  if (!Array.isArray(marks) || marks.length === 0 || !floorChar) return rows;
  const grid = rows.map((row) => row.split(""));
  for (const mark of marks) {
    if (grid[mark.y]?.[mark.x] !== floorChar) continue;
    grid[mark.y][mark.x] = mark.spent ? SPENT_MARK_GLYPH : DEFEAT_MARK_GLYPH;
    if (!styles || !cellStyles) continue;
    if (!cellStyles.has(mark.y)) cellStyles.set(mark.y, new Map());
    cellStyles.get(mark.y).set(mark.x, { fg: GAME_COLOR_PALETTE.items.hazard, bg: styles[floorChar]?.bg ?? "#241f22" });
  }
  return grid.map((cells) => cells.join(""));
}

/**
 * #485: `Field here: restores DU` while the player stands in someone else's restoring field,
 * even at full vitals, so a field that is working but has nothing to mend is not read as broken.
 * The player's own emit never acts on them, so it is not named. Read from the view's field cells.
 */
export function fieldHereLine(view) {
  const at = view.player?.position;
  const cell = at ? view.field?.[at.y]?.[at.x] : null;
  if (!Array.isArray(cell)) return null;
  const vitals = new Set();
  for (const entry of cell) {
    if (entry.restores !== true || !entry.vital) continue;
    if (Array.isArray(entry.sources) && entry.sources.every((id) => id === view.player.id)) continue;
    vitals.add(HUD_VITAL_LABELS[entry.vital] ?? entry.vital);
  }
  return vitals.size ? `Field here: restores ${[...vitals].join(", ")}` : null;
}

/** Vitals the actor actually has: a 0/0 pool is absent, not empty. */
function presentVitals(player) {
  return (player?.vitals || []).filter((vital) => vital.max > 0);
}

/**
 * #620: the goal ladder for the status strip. The floor goal is always the exit; the immediate one
 * is what is in front of you: the nearest hostile in sight, else an ally you are with. Read from the
 * view only (so fog hides what it hides); nothing here is a second goal system.
 */
export function goalLadder(view) {
  const from = view?.player?.position;
  const hostiles = (view?.actors || []).filter((actor) => actor.role === "warden" && actor.position);
  if (from && hostiles.length > 0) {
    const away = (actor) => Math.max(Math.abs(actor.position.x - from.x), Math.abs(actor.position.y - from.y));
    const nearest = [...hostiles].sort((a, b) => away(a) - away(b))[0];
    return { immediate: `Now: deal with ${nearest.label ?? nearest.id} (${away(nearest)} away).` };
  }
  const ally = (view?.orders || []).find((entry) => entry.status !== "done" && entry.doing);
  if (ally) return { immediate: `Now: ${ally.label ?? ally.id} ${goalPhrase(ally.doing)}.` };
  return {};
}

/** #989: a hazard in sight that can harm; one that only restores (a shrine) is not a trap. */
const trapsInSight = (view) => (view.hazards || []).some((hazard) => hazard.restores !== true);

export function statusLine(status, message, { traps = false, trapGlyph, immediate } = {}) {
  if (message) return message;
  if (status?.endedBy === "won") return "You won the level! Press Enter for the next level, r to replay, q to quit.";
  if (status?.exited) return "You escaped! Press Enter for the next level, r to replay, q to quit.";
  if (status?.defeated) return "You were defeated. Press r to try the level again, q to quit.";
  if (status?.atExit) return "You reached the exit. Press . to step through.";
  const exit = `${immediate ? `${immediate} ` : ""}Find the exit (${ASCII_TERRAIN_GLYPHS.exit}).`;
  return traps ? `${exit} Mind the traps (${trapGlyph ?? ASCII_ENTITY_GLYPHS.hazard}).` : exit;
}

/**
 * Why a lasting slot is off (#412 / #454). Recovery waits for a *full* mana pool,
 * not merely enough for one upkeep — so "now 28/30" is the commitment. When another
 * equipped emit/draw is still on, it keeps draining that pool and the off slot may
 * never restart until that drain stops (unequip, or that slot goes off too).
 */
export function exhaustedAffinityNote(player, key, { offKeys = null } = {}) {
  const unpayable = (player?.unpayableAffinities || []).find((entry) => entry.key === key);
  if (unpayable) return `  (off: upkeep ${unpayable.upkeep} > max mana ${unpayable.maxMana})`;
  const mana = player?.vitals?.mana;
  const pool = mana && Number.isFinite(mana.current) && Number.isFinite(mana.max)
    ? ` — now ${mana.current}/${mana.max}` : "";
  const equipped = player?.equippedAffinityKeys || [];
  const off = offKeys ?? (Array.isArray(player?.exhaustedAffinityKeys) ? player.exhaustedAffinityKeys
    : (player?.affinityExhausted ? equipped : []));
  const known = Array.isArray(player?.affinities) ? player.affinities : [];
  const otherLastingOn = equipped.some((other) => {
    if (other === key || off.includes(other)) return false;
    const pair = known.find((entry) => `${entry.kind}:${entry.expression}` === other);
    return pair && (pair.expression === "emit" || pair.expression === "draw");
  });
  const drain = otherLastingOn ? "; other lasting slot still drains" : "";
  return `  (off until mana is full${pool}${drain})`;
}

/**
 * One HUD row per equipped slot, in equip order, then the free ones; a lasting
 * affinity that ran out of mana says it is off. A hint when nothing is equipped.
 */
export function affinityLines(player, { hints = true } = {}) {
  if (!player) return [];
  const known = Array.isArray(player.affinities) ? player.affinities : [];
  const equipped = player.equippedAffinityKeys || [];
  const slots = Math.max(player.affinitySlots ?? 1, equipped.length);
  if (equipped.length === 0) {
    if (known.length === 0) return ["Affinity: none"];
    const hint = hints ? " (press i to equip)" : "";
    return [slots === 1 ? `Slot 1: empty${hint}` : `Slots: all ${slots} empty${hint}`];
  }
  const off = Array.isArray(player.exhaustedAffinityKeys) ? player.exhaustedAffinityKeys
    : (player.affinityExhausted ? equipped : []);
  return Array.from({ length: slots }, (_, i) => {
    const key = equipped[i];
    const pair = key && known.find((entry) => `${entry.kind}:${entry.expression}` === key);
    if (!pair) return `Slot ${i + 1}: empty`;
    const note = off.includes(key) ? exhaustedAffinityNote(player, key, { offKeys: off }) : "";
    const price = player.castableAffinities?.[key]?.mana;
    const cost = price === undefined ? "" : ` · ${price} MP`;
    return `Slot ${i + 1}: ${pair.kind} ${pair.expression} ${slotLevelLabel(player, pair)}${cost}${note}`;
  });
}

/**
 * A revealed actor's properties, for the target picker (#416): health and each affinity as
 * `kind expression rR ×I`. Values light could not reach read `n+`; hidden ones `?`.
 */
export function revealedDetail(actor) {
  if (!actor || actor.revealed === 0) return " HP ?";
  const health = actor.vitals?.health;
  const parts = [...(health ? [`HP ${health.current}/${health.max}`] : []),
    ...(actor.affinities ?? []).map((pair) => `${pair.kind} ${pair.expression} r${pair.stacks} ×${pair.intensity ?? 1}`)];
  return parts.length ? ` ${parts.join(", ")}` : "";
}

/** #497: what an inspection read, kept with its age: `Inspected W1 warden_1 (2 turns ago): HP 7/10 ...`. */
export function inspectionLines(view) {
  return (Array.isArray(view.inspections) ? view.inspections : []).map((entry) => {
    const age = entry.age === 0 ? "now" : `${entry.age} ${entry.age === 1 ? "turn" : "turns"} ago`;
    const vitals = Object.entries(entry.vitals ?? {}).filter(([, vital]) => vital.max > 0)
      .map(([key, vital]) => `${HUD_VITAL_LABELS[key] ?? key} ${vital.current}/${vital.max}`);
    const affinities = (entry.affinities ?? []).map((pair) => `${pair.kind} ${pair.expression} r${pair.stacks} ×${pair.intensity ?? 1}`);
    const body = entry.revealed === 0 ? "nothing readable" : [...vitals, ...affinities].join(", ") || "nothing readable";
    return `${entry.watched ? "Watching" : "Inspected"} ${entry.label ? `${entry.label} ` : ""}${entry.id} (${age}): ${body}${entry.revealed === 0 ? "" : motivationNote(entry.motivations)}`;
  });
}

function memberNote(status) {
  if (status?.defeated) return " (defeated)";
  if (status?.exited) return " (escaped)";
  return "";
}

/**
 * Who you can play, when there is more than one: the seated member in brackets, each
 * by the short label the view gives it (Tab plays the next).
 */
export function partyLine(party) {
  if (!Array.isArray(party) || party.length < 2) return null;
  return `Party: ${party.map((member) => {
    // Every member is user_controlled; the rest of its stack is what says how it acts alone.
    const own = (member.motivations ?? []).filter((motivation) => motivation !== PLAYER_MOTIVATION);
    const name = `${member.label ?? "?"} ${member.id}${motivationNote(own)}${memberNote(member.status)}`;
    return member.active ? `[${name}]` : name;
  }).join("  ")}`;
}

/**
 * One plain line about the seated actor (who, vitals, tick), for a status line outside
 * the game such as Claude Code's (`agon play-session` writes it to a file).
 */
export function hudLine(view, { turns } = {}) {
  const player = view.player;
  const who = player ? `${player.label ? `${player.label} ` : ""}${player.id}` : "nobody seated";
  const vitals = presentVitals(player).map((vital) => `${vital.label} ${vitalAmount(vital)}`).join(" ") + soakedNote(player);
  const state = view.status?.endedBy === "won" ? "won" : view.status?.exited ? "escaped" : view.status?.defeated ? "defeated" : view.status?.atExit ? "at the exit" : "";
  return [who, vitals, `tick ${view.tick}${Number.isInteger(turns) ? `, ${turns} ${turns === 1 ? "turn" : "turns"}` : ""}`, state].filter(Boolean).join(" · ");
}

function goalPhrase(goal) {
  if (!goal) return "";
  const place = (at) => (at === "exit" ? "the exit" : `${at.x},${at.y}`);
  switch (goal.kind) {
    case "reach": return `reach ${place(goal.place)}`;
    case "hold": return `hold ${place(goal.place)}`;
    case "lead": return `lead ${goal.target} to ${place(goal.place)}`;
    case "survive": return "survive";
    default: return `${goal.kind} ${goal.target}`;
  }
}

/**
 * Who is under orders and how it is going (Phase 2b), one entry each:
 * `Orders: D3 follow hero-1 (1/2)  D4 defeat W1 (searching)`.
 */
export function ordersLine(orders) {
  if (!Array.isArray(orders) || orders.length === 0) return null;
  return `Orders: ${orders.map((entry) => {
    const doing = entry.status === "done" ? "done" : entry.status === "ignored" ? "ignores its orders" : goalPhrase(entry.doing);
    const step = entry.goals > 1 && entry.status !== "done" ? ` ${entry.goal + 1}/${entry.goals}` : "";
    const how = ["searching", "stalled"].includes(entry.status) ? ` (${entry.status})` : "";
    return `${entry.label ?? entry.id} ${doing}${step}${how}`;
  }).join("  ")}`;
}

/** #617: what a step and a sprint cost in stamina, straight and diagonal; empty when the view does not say. */
export function moveCostLine(player) {
  const cost = player?.moveStamina;
  return cost ? `Move costs: step ${cost.step} · diagonal ${cost.diagonal} · sprint ${cost.sprint} · diagonal sprint ${cost.sprintDiagonal} stamina` : "";
}

/** #420: ` soaked N` while an actor is soaked (each move costs more stamina); nothing when dry. */
export function soakedNote(actor) {
  return Number.isInteger(actor?.soaked) && actor.soaked > 0 ? ` soaked ${actor.soaked}` : "";
}

/**
 * Everyone in sight right now, by label, so a person or Claude can name them; a source
 * that is off until its mana is full says so, like the player's own slot line (#412),
 * and a soaked actor says how many turns it stays soaked (#420). An actor our side has hit says
 * how hurt it looked then, and how long ago (#692); never its vitals.
 */
export function inSightLine(view) {
  const seen = [...(view.actors || []), ...(view.hazards || [])].filter((actor) => actor.label);
  if (seen.length === 0) return null;
return `In sight: ${seen.map((actor) => {
    const mana = actor.vitals?.mana;
    const pool = mana && Number.isFinite(mana.current) && Number.isFinite(mana.max)
      ? ` — now ${mana.current}/${mana.max}` : "";
    const offNote = actor.affinityUnpayable
      ? ` (off: upkeep ${actor.affinityUnpayable.upkeep} > max mana ${actor.affinityUnpayable.maxMana})`
      : actor.affinityOff ? ` (off until mana is full${pool})` : "";
    return `${actor.label} ${actor.id}${revealNote(actor)}${offNote}`
      + (soakedNote(actor) ? ` (${soakedNote(actor).trim()})` : "")
      + (conditionNote(actor.condition) ? ` (${conditionNote(actor.condition)})` : "");
  }).join("  ")}`;
}

// How each kind of thing leaves (#428): an exit is a departure, never mistaken for a defeat.
const GONE_PHRASE = Object.freeze({ delver: "was defeated", warden: "was defeated", hazard: "was destroyed", barrier: "was destroyed" });

function defeatByPhrase(by) {
  if (!by) return "";
  const who = `${by.label ? `${by.label} ` : ""}${by.id}`;
  return by.field ? ` by ${who}'s field` : ` by ${who}'s ${by.kind} ${by.expression}`;
}

/** #554: the battle log's last `limit` lines, newest last (`T3 You cast ...`). The runtime words them; this only lays them out. */
export function battleLogLines(view, limit = 4) {
  const log = Array.isArray(view.battleLog) ? view.battleLog : [];
  return log.slice(-limit).map((entry) => `T${entry.tick} ${entry.text}`);
}

/** Who left during the last turn, one event each: `D3 pal-1 left by the exit` (#428). */
export function departuresLine(view) {
  const gone = Array.isArray(view.departures) ? view.departures : [];
  if (gone.length === 0) return null;
  return gone.map((entry) => `${entry.label ? `${entry.label} ` : ""}${entry.id} `
    + (entry.how === "exited" ? "left by the exit" : GONE_PHRASE[entry.role] ?? "is gone")
    + defeatByPhrase(entry.by)).join("; ");
}

/** Who or what defeated the player: the last cast that landed on them, else a field they stood in. */
export function defeatCause(view) {
  const id = view.player?.id;
  const cast = [...(view.casts || [])].reverse().find((entry) => entry.targetId === id && entry.sourceId !== id);
  if (cast) return `${cast.sourceLabel ? `${cast.sourceLabel} ` : ""}${cast.sourceId}'s ${cast.kind} ${cast.expression}`;
  const at = view.player?.position;
  const sources = (at && view.field?.[at.y]?.[at.x] || []).flatMap((entry) => entry.sources || []).filter((source) => source !== id);
  return sources.length ? `${[...new Set(sources)].join(", ")}'s field` : null;
}

/**
 * #618: the one-sentence defeat attribution, from the Annotator's battle-log entry for the seat's
 * own defeat (worded by the runtime, so every UI says the same thing): `You were defeated by W1
 * warden_1's fire push. Your health ran out.` Null when the log holds none (then the UI falls back
 * to reading the last cast or field).
 */
export function defeatSentence(view) {
  const entry = [...(Array.isArray(view.battleLog) ? view.battleLog : [])].reverse().find((item) => item.seatDefeat);
  if (!entry) return null;
  return entry.defeatVital ? `${entry.text} Your ${entry.defeatVital} ran out.` : entry.text;
}

// #488: compact defeat card — unicode skull + attempt summary (ASCII skull was crushed on the phone tile board).
function defeatScreen({ view, title, tickLine, color, message, turns }) {
  const cause = defeatCause(view);
  const logged = defeatSentence(view);
  const skull = paint("☠", GAME_COLOR_PALETTE.items.hazard, color);
  const attempt = Number.isFinite(turns) ? `Attempt: ${turns} turn${turns === 1 ? "" : "s"}.` : null;
  return [title, "", `  ${skull}  Better luck next time.`, "",
    logged ?? (cause ? `Defeated by ${cause}.` : "Defeated."),
    ...(attempt ? [attempt] : []),
    tickLine, statusLine(view.status, message)].join("\n");
}

/**
 * The play surface (Darren, 2026-10-30): with `windowSize`, only that many tiles square around the
 * player, moving with them and clamped at the level's edge. Everything else is what the player
 * remembers, in the notebook. Without it, the whole board.
 */
function paintBoard({ board, view, styles, actorCells, color, windowSize, aim = null }) {
  // While aiming, the window follows the cursor so the target is always on screen (Darren, 2026-11-01).
  const player = aim ?? view.player?.position;
  const height = board.length;
  const width = Math.max(0, ...board.map((row) => [...row].length));
  const size = Number.isInteger(windowSize) && windowSize > 0 && player ? windowSize : null;
  const { x0, y0, x1, y1 } = playWindowBounds({ width, height, windowSize, center: player });
  const cut = (value) => (size && value !== undefined && value !== null ? value.slice(x0, x1) : value);
  const rows = [];
  for (let y = y0; y < y1; y += 1) {
    const row = size ? [...board[y]].slice(x0, x1).join("") : board[y];
    const sight = cut(view.sight?.[y]);
    const field = cut(view.field?.[y]);
    if (!styles) {
      rows.push(monoBoardRow(row, sight, view.legend?.floor));
      continue;
    }
    const cells = actorCells.get(y);
    const shifted = size && cells ? new Map([...cells].map(([x, style]) => [x - x0, style])) : cells;
    rows.push(paintBoardRow(row, styles, shifted, sight, depthOf(color), field, view.legend?.floor));
  }
  return rows;
}

/**
 * @param {object} args
 * @param {object} args.view        createPlaySession().view()
 * @param {string} args.levelName
 * @param {string} [args.grade]   the level's difficulty grade (H..S, #422), from its sim-config
 * @param {number} [args.levelIndex]
 * @param {number} [args.levelCount]
 * @param {number} [args.turns]
 * @param {string} [args.message]   overrides the default status line
 * @param {boolean} [args.showHelp]
 * @param {boolean|string} [args.color] emit ANSI colour: true or "truecolor" for 24-bit, "256" for xterm-256
 * @param {string[]} [args.panel]   lines of an open panel (affinities, target, loot)
 * @param {string} [args.title]      replaces the game's title line (the run viewer's)
 * @param {string} [args.tickLine]   replaces the "Tick n   Turns n" line
 * @param {string[]} [args.helpLines] replaces the game's key help
 * @param {boolean} [args.hints]     the HUD's "press i" hints (off when watching a run)
 * @param {boolean} [args.parts]     return the screen in its parts, not as one string (the phone app lays them out itself)
 */
export function renderScreen({
  view,
  levelName,
  levelIndex = 0,
  levelCount = 1,
  turns = 0,
  message = "",
  showHelp = true,
  color = false,
  panel = null,
  aim = null,
  grade = null,
  title = `Agon — ${levelName}${grade ? ` (grade ${grade})` : ""} (${levelIndex + 1}/${levelCount})`,
  tickLine = `Tick ${view.tick}   Turns ${turns}`,
  helpLines = HELP_LINES,
  hints = true,
  parts = false,
  windowSize = null,
}) {
  if (view.status?.defeated) {
    const defeat = defeatScreen({ view, title, tickLine, color, message, turns });
    return parts ? { defeat } : defeat;
  }
  const lines = [];
  lines.push(title);
  lines.push("");
  const styles = color ? buildAsciiCellStyles(view.legend) : null;
  const actorCells = color ? actorCellStyles(view) : null;
  const playerPosition = view.player?.position;
  // #479: a warden last seen stays at that spot (the remembered cell dims it).
  const glyphs = view.legend?.glyphs;
  // AK-7: only claimable corpses draw as loot; sealed same-side bodies stay off the resource glyph.
  const lootBodies = (view.lootBodies || []).filter((body) => body.claimable !== false);
  const seen = overlayActors(overlayActors(overlayHazards(view.rows, view.hazards, playerPosition, glyphs), lootBodies, playerPosition, glyphs),
    view.lastSeen, playerPosition, glyphs);
  const board = overlayFieldMarks(overlayDefeatMarks(overlayCastPaths(overlayActors(seen, view.actors, playerPosition, glyphs),
    view.casts, view.legend?.floor, styles, actorCells), view.defeatMarks, view.legend?.floor, styles, actorCells), view.field, view.legend?.floor, view.legend?.fog);
  // The tile a cast is being aimed at (#413).
  if (aim && typeof board[aim.y] === "string" && aim.x >= 0 && aim.x < board[aim.y].length) {
    board[aim.y] = `${board[aim.y].slice(0, aim.x)}${ASCII_AIM_GLYPH}${board[aim.y].slice(aim.x + 1)}`;
  }
  const painted = paintBoard({ board, view, styles, actorCells, color, windowSize, aim });
  painted.forEach((row) => lines.push(`  ${row}`));
  lines.push("");
  if (parts) {
    // Combat/observation only in the phone #msg band (AK-19): no cast-path tutorial — glyphs stay on the board; help names them.
    const info = [partyLine(view.party), ordersLine(view.orders), inSightLine(view), ...inspectionLines(view), departuresLine(view), fieldHereLine(view)].filter(Boolean);
    return {
      title,
      board: painted,
      vitals: presentVitals(view.player).map((vital) => ({ label: vital.label, text: vitalAmount(vital), fraction: vital.fraction, colorHex: vital.colorHex })),
      soaked: soakedNote(view.player).trim(),
      info,
      log: battleLogLines(view, 30).reverse(),
      tick: tickLine,
      status: statusLine(view.status, message, { traps: trapsInSight(view), trapGlyph: view.legend?.glyphs?.hazard, immediate: goalLadder(view).immediate }),
      panel: Array.isArray(panel) ? panel : [],
      help: helpLines,
    };
  }
  const vitals = presentVitals(view.player).map((vital) => vitalBar(vital, color));
  if (soakedNote(view.player)) vitals.push(soakedNote(view.player).trim());
  if (vitals.length > 0) lines.push(vitals.join("   "));
  lines.push(...affinityLines(view.player, { hints }));
  if (moveCostLine(view.player)) lines.push(moveCostLine(view.player));
  for (const line of [partyLine(view.party), ordersLine(view.orders), inSightLine(view), ...inspectionLines(view), departuresLine(view), fieldHereLine(view)]) if (line) lines.push(line);
  lines.push(tickLine);
  lines.push(statusLine(view.status, message, { traps: trapsInSight(view), trapGlyph: view.legend?.glyphs?.hazard, immediate: goalLadder(view).immediate }));
  lines.push(...battleLogLines(view));
  if (Array.isArray(panel) && panel.length > 0) {
    lines.push("");
    lines.push(...panel);
  }
  if (showHelp) {
    lines.push("");
    lines.push(...helpLines);
  }
  return lines.join("\n");
}
