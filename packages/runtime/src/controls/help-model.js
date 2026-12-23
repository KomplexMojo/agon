/**
 * #822: the help as fields, for a client that draws its own: one entry per topic, with a title, what
 * it does and the intents that ask for it. No key is named: the default ones are `MOVE_BINDINGS`,
 * `INTENT_BINDINGS` and `WATCH_BINDINGS` (`select` is the digits), and a touch client has none. `HELP_LINES` stays the terminal's own text
 * (keys, layout and what its characters mean).
 */
import { INTENT, WATCH_INTENT } from "./intents.js";
import { DEFAULT_MESSAGES, formatMessage, msg } from "./message-catalogue.js";

/** `{ id: intents[] }` as frozen topics, in the order written. */
export const helpTopics = (table) => Object.freeze(Object.entries(table).map(([id, intents]) => Object.freeze({ id, intents: Object.freeze(intents) })));

/** The help topics in reading order, per mode: playing a level, and stepping through a recorded run. */
const HELP_TOPICS = Object.freeze({
  play: helpTopics({
    move: [INTENT.MOVE],
    sprint: [INTENT.SPRINT],
    wait: [INTENT.WAIT],
    affinities: [INTENT.AFFINITIES, INTENT.SELECT, INTENT.NEXT_TARGET, INTENT.LEVEL_UP, INTENT.LEVEL_DOWN, INTENT.INTENSITY_UP, INTENT.INTENSITY_DOWN],
    cast: [INTENT.CAST, INTENT.SELECT, INTENT.NEXT_TARGET],
    raise: [INTENT.RAISE],
    take: [INTENT.TAKE, INTENT.SELECT],
    inspect: [INTENT.INSPECT],
    watch: [INTENT.WATCH],
    order: [INTENT.ORDER, INTENT.SELECT],
    party: [INTENT.NEXT_TARGET],
    notebook: [INTENT.MAP],
    barrier: [],
    level: [INTENT.NEXT_LEVEL, INTENT.RESTART],
    help: [INTENT.HELP],
    quit: [INTENT.QUIT],
  }),
  watch: helpTopics({
    tick: [WATCH_INTENT.NEXT, WATCH_INTENT.PREVIOUS],
    ends: [WATCH_INTENT.FIRST, WATCH_INTENT.LAST],
    help: [WATCH_INTENT.HELP],
    leave: [WATCH_INTENT.QUIT],
  }),
});

/**
 * Topics in words: `help.<id>.title` and `help.<id>.text` from the catalogue.
 * @param {readonly { id: string, intents: readonly string[] }[]} topics
 * @param {any} [catalogue]
 * @returns {{ id: string, title: string, text: string, intents: string[] }[]}
 */
export function wordHelpTopics(topics, catalogue = DEFAULT_MESSAGES) {
  const say = (id) => formatMessage(msg(id), catalogue);
  return topics.map(({ id, intents }) => ({ id, title: say(`help.${id}.title`), text: say(`help.${id}.text`), intents: [...intents] }));
}

/**
 * @param {{ mode?: "play"|"watch", catalogue?: object }} [options] `catalogue` re-words it, as for every message
 * @returns {{ id: string, title: string, text: string, intents: string[] }[]} `intents` is empty for a topic
 *   that only explains something
 */
export function buildHelpModel({ mode = "play", catalogue = DEFAULT_MESSAGES } = {}) {
  if (!Object.hasOwn(HELP_TOPICS, mode)) throw new Error(`buildHelpModel: unknown mode "${mode}"`);
  return wordHelpTopics(HELP_TOPICS[mode], catalogue);
}
