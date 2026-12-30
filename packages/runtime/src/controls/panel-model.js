/**
 * #822: what an open panel says, as fields any interface lays out its own way: `title`, `lines`
 * (facts to read), `choices` (what can be picked, by position) and `hint` (what doing it means).
 * No key names and no layout: a terminal adds its keys on top, a phone draws buttons, and neither
 * has to take wording apart. The words come from the message catalogue, so a game re-words them
 * the same way as every other sentence. Pure: the controller's open panel and the session's
 * view in, fields out.
 */
import { DEFAULT_MESSAGES, formatMessage, msg } from "./message-catalogue.js";
import { castable, chebyshev, equippedKeys, LEVELS, runningLevel } from "./messages.js";
import { buildNotebook, PIE_GLYPHS, pieQuarters } from "../render/notebook.js";
import { affinityRole } from "../render/affinity-role.js";

/**
 * @typedef {object} PanelModel
 * @property {string} type the panel's type, as `frame().panel.type`
 * @property {string} [action] on `aim` and `target`, what confirming does: `cast`, `raise`, `inspect`,
 *   `watch` or `unwatch`
 * @property {string} title what the panel is for
 * @property {string[]} lines facts to read, one per line; empty when there are none
 * @property {{index: number, label: string, slot?: number|null, note?: string, role?: string|null}[]} choices
 *   what can be picked, in order (`slot`, `note` and `role` in the affinity list only); the item behind
 *   a choice is `frame().panel.items[index]`
 * @property {number|null} selected the highlighted choice, which `next_target` steps; null where nothing
 *   is highlighted. In a target picker `pointAt` also sets it and `cast` confirms it. In the affinity list
 *   the level intents act on it. In every list, `select` with a choice's `index` picks at once
 * @property {{ rows: {glyph: string, mark: "start"|"exit"|null}[][], legend: {glyph: string, label: string}[] }} [map]
 *   the notebook only: its drawing cell by cell, and what each room mark means
 * @property {string} hint what picking or confirming does, with no key named; "" when nothing needs saying
 */

/** The affinity a cast from this panel would use, and how far it reaches (each left out when there is none). */
function castWith(panel, player) {
  const affinityKey = panel.affinityKey ?? equippedKeys(player).find((key) => castable(player)[key]);
  const reach = affinityKey ? castable(player)[affinityKey]?.range : undefined;
  return { ...(affinityKey ? { affinityKey } : {}), ...(reach !== undefined ? { reach } : {}) };
}

function aim(panel, say, { player }) {
  const from = player?.position ?? panel.cursor;
  const kind = panel.raise ? "raise" : "aim";
  return {
    action: panel.raise ? "raise" : "cast",
    title: say(`panel.${kind}.title`),
    lines: [say("panel.aim.tile", { from: { ...from }, to: { ...panel.cursor }, distance: chebyshev(panel.cursor, from), ...castWith(panel, player) })],
    hint: say(`panel.${kind}.hint`),
  };
}

// #497: looking costs a turn, so a picker says what is plainly in view, never the target's state.
const whoIs = ({ id, motivations, revealed }) => ({ targetId: id, motivations: motivations ?? [], ...(revealed !== undefined ? { revealed } : {}) });

function target(panel, say, { player }) {
  const { items, index } = panel;
  const picked = items[index];
  const kind = panel.inspect ? "inspect" : panel.watch ? (picked.watched ? "unwatch" : "watch") : "target";
  // Only a cast has an affinity and a reach; the affinity is named when the player chose its slot.
  const { reach } = kind === "target" ? castWith(panel, player) : {};
  return {
    action: kind === "target" ? "cast" : kind,
    title: say(`panel.${kind}.title`),
    lines: [say("panel.target.detail", { ...whoIs(picked), distance: picked.distance,
      ...(kind === "target" && panel.affinityKey ? { affinityKey: panel.affinityKey } : {}), ...(reach !== undefined ? { reach } : {}) })],
    choices: items.map((item) => ({ label: say("panel.target.choice", whoIs(item)) })),
    selected: index,
    hint: say(`panel.${kind}.hint`),
  };
}

/**
 * The known affinities. Each choice adds `slot` (1 for the first slot, null when not equipped),
 * `note` (the slot in words, and what it runs at when that is below what is held) and `role`.
 */
function affinities({ items, index }, say, { player }) {
  const equipped = equippedKeys(player);
  return {
    title: say("panel.affinities.title"),
    choices: items.map((pair) => {
      const at = equipped.indexOf(`${pair.kind}:${pair.expression}`);
      const slot = at >= 0 ? at + 1 : null;
      const running = { stacks: runningLevel(player, pair, "stacks"), intensity: runningLevel(player, pair, "intensity") };
      const lowered = Object.keys(running).some((field) => running[field] < LEVELS[field].held(pair));
      return { label: say("panel.affinities.choice", { affinityKey: `${pair.kind}:${pair.expression}`, stacks: pair.stacks, intensity: pair.intensity ?? 1 }), slot, note: slot ? say("panel.affinities.slot", { slot, ...(lowered ? running : {}) }) : "",
        role: affinityRole(pair.kind, pair.expression) ?? null };
    }),
    selected: index,
    hint: say("panel.affinities.hint"),
  };
}

function notebook(panel, say, { rows, legend, rooms, player }) {
  const { cells, here } = buildNotebook({ rows, legend, rooms, player: player?.position });
  return {
    title: say("panel.map.title"),
    lines: [...(here ? [say("panel.map.here", { quarters: pieQuarters(here) })] : []), ...(cells.length ? [] : [say("panel.map.empty")])],
    map: { rows: cells, legend: PIE_GLYPHS.map((glyph, quarters) => ({ glyph, label: say("panel.map.mark", { quarters }) })) },
    hint: say("panel.map.hint"),
  };
}

const PANELS = {
  affinities,
  aim,
  target,
  map: notebook,
  loot: (panel, say) => ({
    title: say("panel.loot.title"),
    choices: panel.items.map((item) => ({ label: say("panel.loot.choice", { targetId: item.targetId, item }) })),
    hint: say("panel.loot.hint"),
  }),
  order_actor: (panel, say) => ({
    title: say("panel.orderActor.title"),
    choices: panel.items.map(({ id, label }) => ({ label: say("panel.orderActor.choice", { actorId: id, ...(label ? { label } : {}) }) })),
    hint: say("panel.orderActor.hint"),
  }),
  order_goal: ({ target, items }, say) => ({
    title: say("panel.orderGoal.title", { actorId: target.id, ...(target.label ? { label: target.label } : {}) }),
    choices: items.map(({ message }) => ({ label: say(message.id, message.params) })),
    hint: say("panel.orderGoal.hint"),
  }),
};

/** @param {(id: string, params?: object) => any} say what stands where a text goes */
function build({ panel, view }, say) {
  if (!panel || !Object.hasOwn(PANELS, panel.type)) return null;
  const { action, title, lines = [], choices = [], selected = null, map, hint = "" } = PANELS[panel.type](panel, say, view ?? {});
  return { type: panel.type, ...(action ? { action } : {}), title, lines, choices: choices.map((choice, index) => ({ index, ...choice })), selected, ...(map ? { map } : {}), hint };
}

/**
 * The model of an open panel, or null when none is open.
 * @param {{ panel?: object|null, view?: object|null, catalogue?: object }} args `panel` and `view` as `frame()` gives them
 * @returns {PanelModel|null}
 */
export function buildPanelModel({ panel, view = null, catalogue = DEFAULT_MESSAGES } = {}) {
  return build({ panel, view }, (id, params) => formatMessage(msg(id, params), catalogue));
}

/**
 * #1176: `buildPanelModel` before it is worded: the same shape, with a `{ id, params }` message (a
 * copy, never the panel's own objects) wherever the model has a text. A choice that needs no note has `note: ""`.
 * @param {{ panel?: object|null, view?: object|null }} args
 * @returns {any}
 */
export function buildPanelMessages({ panel, view = null } = {}) {
  return build({ panel, view }, (id, params) => structuredClone(msg(id, params)));
}
