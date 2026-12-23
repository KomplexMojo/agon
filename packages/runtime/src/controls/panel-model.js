/**
 * #822: what an open panel says, as fields any interface lays out its own way: `title`, `lines`
 * (facts to read), `choices` (what can be picked, by position) and `hint` (what doing it means).
 * No key names and no layout: a terminal adds its keys on top, a phone draws buttons, and neither
 * has to take wording apart. The words come from the message catalogue, so a game re-words them
 * the same way as every other sentence. Pure: the controller's open panel in, fields out.
 */
import { DEFAULT_MESSAGES, formatMessage, msg } from "./message-catalogue.js";

/**
 * @typedef {object} PanelModel
 * @property {string} type the panel's type, as `frame().panel.type`
 * @property {string} title what the panel is for
 * @property {string[]} lines facts to read, one per line; empty when there are none
 * @property {{index: number, label: string}[]} choices what can be picked, in order; the item behind
 *   a choice is `frame().panel.items[index]`, and `index` is what the `select` intent takes
 * @property {string} hint what picking or confirming does, with no key named; "" when nothing needs saying
 */

const PANELS = {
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

/**
 * The model of an open panel, or null when none is open or its type has no model yet (read
 * `frame().panel` for those).
 * @param {{ panel: object|null, catalogue?: object }} args `panel` as `frame()` gives it
 * @returns {PanelModel|null}
 */
export function buildPanelModel({ panel, catalogue = DEFAULT_MESSAGES } = {}) {
  if (!panel || !Object.hasOwn(PANELS, panel.type)) return null;
  const say = (id, params) => formatMessage(msg(id, params), catalogue);
  const { title, lines = [], choices = [], hint = "" } = PANELS[panel.type](panel, say);
  return { type: panel.type, title, lines, choices: choices.map((choice, index) => ({ index, ...choice })), hint };
}
