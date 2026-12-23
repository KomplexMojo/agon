/**
 * The player-facing wording as message ids plus parameters (#865), so a game can re-word or
 * translate what the controls say without matching English text.
 *
 * Every sentence the controls produce has an id in `MESSAGE_IDS`, and `DEFAULT_MESSAGES` holds
 * today's English for it as a template `(params) => string`. The controls build `{ id, params }`
 * (the data twins in `messages.js` and the game controller) and format through
 * `formatMessage`, so a catalogue passed to `createGameController({ messages })` changes the
 * words and nothing else.
 *
 * No message names a key, since only the client knows its keys (#1001); the terminal words its own
 * (`TERMINAL_MESSAGES` in `ui-ascii/src/game.js`).
 *
 * Params are data, not text: numbers, ids, affinity keys (`fire:push`), vital keys, positions,
 * grants. The exceptions are names an author gave (`label`, `targetLabel`, `sourceLabel`), an
 * Actor validation error (`error`), and a battle-log line (`battleLine`, render's wording,
 * #554), which this catalogue does not own.
 */
import { HUD_VITAL_LABELS } from "../render/actor-hud-model.js";
import { aimLabel, keyLabel, LEVELS, lootLabel, revealNote, signed } from "./messages.js";

/** Friendlier words for core's rejection codes; the raw name is the fallback. */
export const REJECTION_MESSAGES = Object.freeze({
  BlockedByWall: "A wall blocks the way.",
  ActorCollision: "Something is in the way.",
  OutOfBounds: "You cannot leave the map that way.",
  InsufficientStamina: "Too tired to move.",
  InsufficientMana: "Not enough mana.",
  NoActiveAffinity: "Nothing is equipped. Equip an affinity first.",
  AffinityNotCastable: "Emit and draw work on their own while equipped. Only push and pull are cast.",
  TargetOutOfRange: "Out of range. The target panel shows how far each cast reaches.",
  InvalidTarget: "That cannot be targeted.",
  UnknownAffinity: "You do not know that affinity.",
  AffinityAlreadyEquipped: "That affinity is already equipped.",
  NothingToTake: "Nothing left to take there.",
  NotAdjacent: "Too far away to take that.",
  InvalidCapability: "You cannot do that.",
  AffinityNotEquipped: "That affinity is not equipped.",
  InvalidAffinityStacks: "You cannot run it at that range.",
  InvalidAffinityIntensity: "You cannot run it at that intensity.",
  not_playable: "Only your party (actors authored user_controlled) takes your commands.",
  unknown_actor: "No actor goes by that name.",
  exited: "They have already left the level.",
  defeated: "They were defeated.",
  won: "The level is already won.",
  not_yours: "Only your party and actors on your side take orders.",
});


const vitalName = (vital) => HUD_VITAL_LABELS[vital] ?? vital;
const changeWords = ({ vital, delta }) => `${vitalName(vital)} ${delta < 0 ? "−" : "+"}${Math.abs(delta)}`;
const castWords = ({ affinityKey, changes = [] }) => `${keyLabel(affinityKey)}: ${changes.length ? changes.map(changeWords).join(", ") : "no effect"}`;
const lootWords = (item = {}) => lootLabel(item);
const tiles = (count) => `${count} ${count === 1 ? "tile" : "tiles"}`;
const awayWords = ({ distance, reach }) => ` (${tiles(distance)} away${reach !== undefined ? `, reaches ${tiles(reach)}` : ""})`;
const withWords = ({ affinityKey }) => (affinityKey ? ` with ${keyLabel(affinityKey)}` : "");
const levelName = (field) => LEVELS[field]?.name ?? field;
const pairLevel = ({ stacks, intensity }) => `r${stacks} ×${intensity ?? 1}`;

const REJECTION_TEMPLATES = Object.fromEntries(Object.entries(REJECTION_MESSAGES)
  .map(([reason, text]) => [`rejection.${reason}`, () => text]));

/** @type {Readonly<Record<string, (params: object) => string>>} */
export const DEFAULT_MESSAGES = Object.freeze({
  ...REJECTION_TEMPLATES,
  "rejection.unknown": ({ reason }) => `Rejected (${reason}).`,
  "rejection.manaCost": ({ affinityKey, cost, have }) => `Not enough mana: ${keyLabel(affinityKey)} costs ${cost}, you have ${have}.`,
  "rejection.staminaCost": ({ sprint, cost, have }) => `Too tired to ${sprint ? "sprint" : "move"}: it costs ${cost} stamina, you have ${have}.`,

  "battle.ownHit": (p) => `You hit ${p.targetLabel ?? p.targetId} with ${castWords(p)}`,
  "battle.hitBy": (p) => `${p.sourceLabel ?? p.sourceId} hits you with ${castWords(p)}`,
  "battle.allyWarning": ({ battleLine, change }) => `${battleLine.replace(/\.$/, "")}${change ? ` (${changeWords(change)})` : ""}.`,
  "battle.allyWarningDetailed": ({ battleLine }) => battleLine,
  "vitals.changes": ({ changes = [] }) => changes.map((change) => {
    const who = change.self ? "You" : change.label ?? change.actorId;
    const regen = change.regen !== 0 ? ` ${signed(change.regen)}` : "";
    const amount = change.self ? ` ${change.current}/${change.max}` : "";
    return `${who} ${vitalName(change.vital)}${amount} (${signed(change.hit)}${regen})`;
  }).join("  "),

  "take.sealedAlly": ({ targetId, targetLabel }) => `${targetLabel ?? targetId}'s gear stays with them — allies do not strip fallen allies.`,
  "take.nothingHere": () => "Nothing here to take.",
  "take.spent": ({ targetId }) => `${targetId} has nothing left to take.`,
  "take.stillStanding": ({ targetId, targetLabel }) => `${targetLabel ?? targetId} is still standing: defeat it first, then take what it held.`,
  "take.vital": ({ targetId, item, intact, spent }) => `You take ${targetId}: ${lootWords(item)}.${intact ? ` It stays on the floor${spent ? ", spent" : ""}.` : ""}`,
  "take.from": ({ targetId, item }) => `You take ${lootWords(item)} from ${targetId}.`,

  "level.resumeStale": () => "The saved run could not be resumed on this version, so the level starts fresh.",
  "level.won": () => "You won the level!",
  "level.last": () => "That was the last level.",
  "seat.switched": ({ actorId, label }) => `You now play ${actorId}${label ? ` (${label})` : ""}.`,
  "seat.noOtherMember": () => "No one else in your party to play.",
  "order.invalid": ({ error }) => `That order does not make sense: ${error}`,
  "order.taken": ({ actorId, label }) => `${label ?? actorId} takes the order.`,
  "order.noneOnSide": () => "No one on your side to order.",
  "advance.contact": () => "Someone hostile comes into sight.",
  "advance.ordersDone": () => "Every order has run its course.",
  "affinities.noneKnown": () => "You know no affinities yet.",
  "relevel.equipFirst": () => "Equip it first.",
  "relevel.atLowest": ({ field }) => `It already runs at its lowest ${levelName(field)}, 1.`,
  "relevel.atHeld": ({ field, held }) => `It already runs at all the ${levelName(field)} you hold, ${held}.`,
  "relevel.done": ({ affinityKey, field, value, held }) => `${keyLabel(affinityKey)} now runs at ${levelName(field)} ${value} of ${held}.`,
  "inspect.none": () => "Nothing in sight to inspect.",
  "inspect.study": ({ targetId }) => `You study ${targetId}.`,
  "watch.none": () => "Nothing in sight to watch.",
  "watch.start": ({ targetId }) => `You watch ${targetId}.`,
  "watch.stop": ({ targetId }) => `You stop watching ${targetId}.`,
  "raise.needPush": () => "Equip a push to raise a barrier.",
  "raise.done": ({ affinityKey, from, to, count }) => `You raise ${keyLabel(affinityKey)} ${aimLabel(from, to)}: ${count} barrier${count === 1 ? "" : "s"}.`,
  "cast.atTile": ({ affinityKey, from, to }) => `You cast ${keyLabel(affinityKey)} ${aimLabel(from, to)}.`,
  "cast.atTarget": ({ affinityKey, targetId }) => `You cast ${keyLabel(affinityKey)} at ${targetId}.`,
  "slot.empty": ({ slot }) => `Slot ${slot} is empty.`,
  "slot.passive": ({ affinityKey }) => `${keyLabel(affinityKey)} works on its own while equipped.`,
  "affinity.unequipped": ({ affinityKey }) => `Unequipped ${keyLabel(affinityKey)}.`,
  "affinity.equipped": ({ affinityKey, stacks, intensity, replacedKey }) =>
    `Equipped ${keyLabel(affinityKey)} ${pairLevel({ stacks, intensity })}${replacedKey ? ` in place of ${keyLabel(replacedKey)}` : ""}.`,
  "move.sprint": () => "You sprint.",
  "sprint.armed": () => "Sprint armed.",
  "sprint.off": () => "Sprint off.",

  // #822: an open panel's words (`panel-model.js`). No key is named: which key does it is the client's.
  "panel.loot.title": () => "Take",
  "panel.loot.choice": ({ targetId, item }) => `${lootWords(item)} from ${targetId}`,
  "panel.loot.hint": () => "Taking one costs a turn.",
  "panel.aim.title": () => "Aim",
  "panel.aim.tile": (p) => `the tile ${aimLabel(p.from, p.to)}${withWords(p)}${awayWords(p)}`,
  "panel.aim.hint": () => "The cast runs along the line and hits the first actor or wall. It costs a turn.",
  "panel.raise.title": () => "Raise",
  "panel.raise.hint": () => "Raising a barrier line there costs a turn.",
  "panel.target.title": () => "Target",
  "panel.target.choice": ({ targetId, ...seen }) => `${targetId}${revealNote(seen)}`,
  "panel.target.detail": ({ targetId, ...p }) => `${targetId}${revealNote(p)}${withWords(p)}${awayWords(p)}`,
  "panel.target.hint": () => "Casting costs a turn.",
  "panel.inspect.title": () => "Inspect",
  "panel.inspect.hint": () => "Looking costs a turn.",
  "panel.watch.title": () => "Watch",
  "panel.watch.hint": () => "Starting costs a turn, and watching costs 1 mana a turn.",
  "panel.unwatch.title": () => "Stop watching",
  "panel.unwatch.hint": () => "Stopping costs a turn.",
  "panel.affinities.title": () => "Affinities",
  "panel.affinities.choice": ({ affinityKey, stacks, intensity }) => `${keyLabel(affinityKey)} ${pairLevel({ stacks, intensity })}`,
  "panel.affinities.slot": ({ slot, stacks, intensity }) => `slot ${slot}${stacks !== undefined ? `, running ${pairLevel({ stacks, intensity })}` : ""}`,
  "panel.affinities.hint": () => "Picking one equips or unequips it. An equipped one can be run at another range or intensity. Each change costs a turn.",
  "panel.map.title": () => "Notebook",
  "panel.map.here": ({ quarters }) => `You are in a room ${["0", "1/4", "1/2", "3/4", "all"][quarters]} cleared`,
  "panel.map.empty": () => "nothing noted yet",
  "panel.map.mark": ({ quarters }) => ["none", "1/4", "1/2", "3/4", "cleared"][quarters],
  "panel.map.hint": () => "What you remember. A room's mark says how much of what you have seen there is cleared.",
  "panel.orderActor.title": () => "Order who?",
  "panel.orderActor.choice": ({ actorId, label }) => `${label ? `${label} ` : ""}${actorId}`,
  "panel.orderActor.hint": () => "Choosing who is free; giving the order costs a turn.",
  "panel.orderGoal.title": ({ actorId, label }) => `Order ${label ?? actorId} to`,
  "panel.orderGoal.hint": () => "Giving the order costs a turn.",
  "panel.orderGoal.follow": () => "follow you",
  "panel.orderGoal.guard": () => "guard you",
  "panel.orderGoal.lead": () => "lead you to the exit",
  "panel.orderGoal.reachExit": () => "go to the exit",
  "panel.orderGoal.defeat": ({ targetId, targetLabel }) => `defeat ${targetLabel ?? targetId}`,
  "panel.orderGoal.hold": ({ ticks }) => `hold where it stands for ${ticks} turns`,
  "panel.orderGoal.survive": () => "keep away from hostiles",

  // #822: the help topics (`help-model.js`). No key is named here either.
  "help.move.title": () => "Move",
  "help.move.text": () => "A step goes to any of the eight tiles around you.",
  "help.sprint.title": () => "Sprint",
  "help.sprint.text": () => "A sprint covers two tiles in one turn and costs more stamina than two steps. Once on, it stays on until you turn it off or a level starts.",
  "help.wait.title": () => "Wait",
  "help.wait.text": () => "Lets one turn pass.",
  "help.affinities.title": () => "Affinities",
  "help.affinities.text": () => "Lists what you hold. Equipping or unequipping one, or running an equipped one at another range or intensity, costs a turn.",
  "help.cast.title": () => "Cast",
  "help.cast.text": () => "Aim an equipped push or pull at someone in sight or at a tile. The cast hits the first actor or wall on its line: a push goes out from you, a pull comes back.",
  "help.raise.title": () => "Raise a barrier",
  "help.raise.text": () => "Aim an equipped push at a tile to raise a line of barriers there.",
  "help.take.title": () => "Take",
  "help.take.text": () => "Takes what a fallen neighbour or a pickup next to you holds.",
  "help.inspect.title": () => "Inspect",
  "help.inspect.text": () => "Spend a turn looking at someone in sight. The reading stays, with its age.",
  "help.watch.title": () => "Watch",
  "help.watch.text": () => "Keeps a live reading of someone in sight for 1 mana a turn. Watching the same one again stops it.",
  "help.order.title": () => "Order",
  "help.order.text": () => "Tell someone on your side what to do, such as follow you, guard you or hold a place. Giving the order costs a turn.",
  "help.party.title": () => "Party",
  "help.party.text": () => "Play the next member of your party. It costs no turn.",
  "help.notebook.title": () => "Notebook",
  "help.notebook.text": () => "Shows the rooms and hallways you remember, and how much of each room is cleared.",
  "help.barrier.title": () => "Barriers",
  "help.barrier.text": () => "A barrier shows only while it is in sight, or next to you when unlit. A tile you only remember shows as floor. It is not a permanent wall.",
  "help.level.title": () => "Level",
  "help.level.text": () => "Go on to the next level once you have escaped, or restart this one.",
  "help.help.title": () => "Help",
  "help.help.text": () => "Shows or hides this help.",
  "help.quit.title": () => "Quit",
  "help.quit.text": () => "Closes an open panel, or leaves the game when none is open.",
  "help.tick.title": () => "Tick",
  "help.tick.text": () => "Step to the next or the previous tick of the run.",
  "help.ends.title": () => "Start and end",
  "help.ends.text": () => "Jump to the first or the last tick.",
  "help.leave.title": () => "Quit",
  "help.leave.text": () => "Stops watching the run.",
  "help.sheetCursor.title": () => "Choose",
  "help.sheetCursor.text": () => "Move between the rows and the fields of a row.",
  "help.sheetChange.title": () => "Change",
  "help.sheetChange.text": () => "Raise or lower a value by one or by five, or step a choice to the next one.",
  "help.sheetRecipe.title": () => "Recipes",
  "help.sheetRecipe.text": () => "Load a ready-made character into the sheet. Everything stays editable.",
  "help.sheetClear.title": () => "Empty a slot",
  "help.sheetClear.text": () => "Sets the slot to none.",
  "help.sheetReset.title": () => "Reset",
  "help.sheetReset.text": () => "Goes back to the character the sheet opened with.",
  "help.sheetConfirm.title": () => "Play",
  "help.sheetConfirm.text": () => "Takes this character into the level, once nothing is wrong with it.",
  "help.sheetCancel.title": () => "Back",
  "help.sheetCancel.text": () => "Leaves the sheet.",

  // #822: the character sheet's rule notes (`view().notes`), each explaining the row or label it is named for.
  "sheet.note.motivation": () => "the playable right",
  "sheet.note.affinities": () => "equip one in play for a turn; none is not bought",
  "sheet.note.pack": () => "carried, not equipped",
  "sheet.note.minions": () => "each follows you and takes orders",
  "sheet.note.mana": () => "what every emit and draw costs together each tick; mana regen pays some of it back",
  "sheet.note.attack": () => "harms a target",
  "sheet.note.defence": () => "tops up your own vital",
  "sheet.note.support": () => "heals whoever it reaches",
  "sheet.note.prices": () => "Every price is the Allocator's.",
});

/** Every message id, as `MESSAGE_IDS[id] === id`. */
export const MESSAGE_IDS = Object.freeze(Object.fromEntries(Object.keys(DEFAULT_MESSAGES).map((id) => [id, id])));

/** A message as data. */
export const msg = (id, params = {}) => ({ id, params });

/**
 * The words for one `{ id, params }`, from `catalogue` (defaults to `DEFAULT_MESSAGES`). An id the
 * catalogue does not know reads as `[id]` rather than throwing.
 */
export function formatMessage(message, catalogue = DEFAULT_MESSAGES) {
  if (!message?.id) return "";
  const template = catalogue?.[message.id] ?? DEFAULT_MESSAGES[message.id];
  return typeof template === "function" ? template(message.params ?? {}) : `[${message.id}]`;
}
