/**
 * #1176: the situation as messages. `buildNotices(view)` reads a play view into `{ id, params }`
 * notices, most pressing first, so a graphical client, a game or an agent says it in its own words
 * and picks what to show by `id`. `DEFAULT_MESSAGES` holds the English (`notice.*`), and the
 * reference terminal words its strip from the same data.
 *
 * Whoever a notice names is an object (`id`, `label`, `role`, and what the view shows of its kind),
 * never a sentence. Pure, and it reads the view only, so what fog hides stays hidden.
 */
import { msg } from "./message-catalogue.js";
import { PLAYER_MOTIVATION } from "../runner/play-session.js";

/** @typedef {{ id: string, params: any }} Message */

const chebyshev = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
const REF_FIELDS = Object.freeze(["id", "label", "role", "position", "activeAffinityKey", "minionRole", "fixture", "restores"]);

/** Who or what a notice is about: only fields the view already shows. */
function ref(actor) {
  return Object.fromEntries(REF_FIELDS.filter((key) => actor[key] !== undefined && actor[key] !== null)
    .map((key) => [key, structuredClone(actor[key])]));
}

const from = (view) => view?.player?.position;
const distanceOf = (view, actor) => (from(view) && actor.position ? { distance: chebyshev(actor.position, from(view)) } : {});

/** How the level stands once it is over, or null while it is being played. */
function endNotice(view) {
  const { status } = view;
  if (status?.endedBy === "won") return msg("notice.won");
  if (status?.exited) return msg("notice.escaped");
  if (!status?.defeated) return null;
  const row = [...(view.battleLog ?? [])].reverse().find((entry) => entry.seatDefeat);
  const { source, affinityKey } = row?.message?.params ?? {};
  return msg("notice.defeated", { ...(source ? { source } : {}), ...(affinityKey ? { affinityKey } : {}),
    ...(row?.defeatVital ? { vital: row.defeatVital } : {}) });
}

/**
 * #620: what is in front of the seat: the nearest hostile in sight, else an ally under orders, else
 * null. Nothing here is a second goal system.
 * @returns {Message|null}
 */
export function immediateNotice(view) {
  if (from(view)) {
    const nearest = (view.actors ?? []).filter((actor) => actor.role === "warden" && actor.position)
      .map((actor) => ({ actor, ...distanceOf(view, actor) })).sort((a, b) => a.distance - b.distance)[0];
    if (nearest) return msg("notice.hostileNear", { actor: ref(nearest.actor), distance: nearest.distance });
  }
  const ally = (view?.orders ?? []).find((entry) => entry.status !== "done" && entry.doing);
  return ally ? msg("notice.allyDoing", { actor: ref(ally), doing: structuredClone(ally.doing) }) : null;
}

/** #989: the hazards in sight that can harm, or null; one that only restores (a shrine) is not a trap. */
export function trapsNotice(view) {
  const traps = (view?.hazards ?? []).filter((hazard) => hazard.restores !== true);
  return traps.length ? msg("notice.traps", { hazards: traps.map((hazard) => ({ ...ref(hazard), ...distanceOf(view, hazard) })) }) : null;
}

/**
 * Why an equipped lasting affinity is off (#412, #454): recovery waits for a full mana pool, and
 * another one still on keeps draining it. `forGood` when a full pool cannot pay the upkeep.
 * @param {string[]} [off] the keys that are off, when the caller already knows
 */
export function affinityOffNotice(player, affinityKey, off = offKeys(player)) {
  const unpayable = (player?.unpayableAffinities ?? []).find((entry) => entry.key === affinityKey);
  if (unpayable) return msg("notice.affinityOff", { affinityKey, forGood: true, upkeep: unpayable.upkeep, maxMana: unpayable.maxMana });
  const otherDrains = (player?.equippedAffinityKeys ?? []).some((other) => other !== affinityKey && !off.includes(other)
    && /:(emit|draw)$/.test(other) && (player.affinities ?? []).some((pair) => `${pair.kind}:${pair.expression}` === other));
  return msg("notice.affinityOff", { affinityKey, forGood: false, ...manaOf(player), ...(otherDrains ? { otherDrains } : {}) });
}

function offKeys(player) {
  if (Array.isArray(player?.exhaustedAffinityKeys)) return player.exhaustedAffinityKeys;
  return player?.affinityExhausted ? player.equippedAffinityKeys ?? [] : [];
}

/** `{ mana: { current, max } }` where the view shows it. The seat's vitals are a list, everyone else's an object. */
function manaOf(actor) {
  const mana = Array.isArray(actor?.vitals) ? actor.vitals.find((vital) => vital.key === "mana") : actor?.vitals?.mana;
  return Number.isFinite(mana?.current) && Number.isFinite(mana?.max) ? { mana: { current: mana.current, max: mana.max } } : {};
}

/** Everyone and everything in sight, one notice each. */
export function inSightNotices(view) {
  return [...(view?.actors ?? []), ...(view?.hazards ?? [])].filter((actor) => actor.label).map((actor) => msg("notice.inSight", {
    actor: ref(actor),
    ...distanceOf(view, actor),
    ...(actor.revealed !== undefined ? { revealed: actor.revealed } : {}),
    motivations: [...(actor.motivations ?? [])],
    ...(actor.affinityUnpayable ? { off: { forGood: true, ...actor.affinityUnpayable } }
      : actor.affinityOff ? { off: { forGood: false, ...manaOf(actor) } } : {}),
    ...(actor.soaked > 0 ? { soaked: actor.soaked } : {}),
    ...(actor.condition ? { condition: structuredClone(actor.condition) } : {}),
    ...(actor.holdsBack ? { holdsBack: { ...actor.holdsBack, ...(actor.holdsBack.targetId === view.player?.id ? { self: true } : {}) } } : {}),
  }));
}

/** Who you can play, when there is more than one; null for a party of one. */
export function partyNotice(party) {
  if (!Array.isArray(party) || party.length < 2) return null;
  return msg("notice.party", { members: party.map((member) => ({
    ...ref(member),
    active: Boolean(member.active),
    // Every member is user_controlled; the rest of its stack is what says how it acts alone.
    motivations: (member.motivations ?? []).filter((motivation) => motivation !== PLAYER_MOTIVATION),
    state: member.status?.defeated ? "defeated" : member.status?.exited ? "escaped" : "playing",
  })) });
}

/** How each actor's orders are going (`status`: active, searching, stalled, done, ignored), one notice each. */
export function orderNotices(orders) {
  return (Array.isArray(orders) ? orders : []).map((entry) => msg("notice.order", {
    actor: ref(entry), status: entry.status, goal: entry.goal, goals: entry.goals,
    ...(entry.doing ? { doing: structuredClone(entry.doing) } : {}), ...(entry.reason ? { reason: entry.reason } : {}),
  }));
}

/** #497: what each inspection read, with its age in turns. */
export function inspectionNotices(view) {
  return (Array.isArray(view?.inspections) ? view.inspections : []).map((entry) => msg("notice.inspection", {
    actor: ref(entry), age: entry.age, watched: Boolean(entry.watched), ...(entry.revealed !== undefined ? { revealed: entry.revealed } : {}),
    vitals: structuredClone(entry.vitals ?? {}), affinities: structuredClone(entry.affinities ?? []), motivations: [...(entry.motivations ?? [])],
  }));
}

/** #428: who left during the last turn: `how` is "exited" or how it fell, `by` what did it. */
export function departureNotices(view) {
  return (Array.isArray(view?.departures) ? view.departures : []).map((entry) => msg("notice.departure", {
    actor: ref(entry), how: entry.how, ...(entry.by ? { by: structuredClone(entry.by) } : {}),
  }));
}

/**
 * #485: the vitals someone else's field restores where the seat stands, or null. The seat's own
 * emit never acts on it, so it is not counted.
 */
export function fieldRestoresNotice(view) {
  const cell = from(view) ? view.field?.[from(view).y]?.[from(view).x] : null;
  if (!Array.isArray(cell)) return null;
  const vitals = new Set(cell.filter((entry) => entry.restores === true && entry.vital
    && !(Array.isArray(entry.sources) && entry.sources.every((id) => id === view.player.id))).map((entry) => entry.vital));
  return vitals.size ? msg("notice.fieldRestores", { vitals: [...vitals] }) : null;
}

/**
 * Everything the situation has to say, most pressing first. Once the level is over for the seat only
 * how it ended is said.
 * @param {any} view `session.view()`, or `frame().view`
 * @returns {Message[]}
 */
export function buildNotices(view) {
  if (!view) return [];
  const end = endNotice(view);
  if (end) return [end];
  const { player } = view;
  const equipped = player?.equippedAffinityKeys ?? [];
  return [
    view.status?.atExit ? msg("notice.atExit") : null,
    immediateNotice(view),
    view.status?.atExit ? null : msg("notice.findExit"),
    trapsNotice(view),
    ...offKeys(player).filter((key) => equipped.includes(key)).map((key) => affinityOffNotice(player, key)),
    player?.soaked > 0 ? msg("notice.soaked", { turns: player.soaked }) : null,
    fieldRestoresNotice(view),
    ...departureNotices(view),
    ...inSightNotices(view),
    partyNotice(view.party),
    ...orderNotices(view.orders),
    ...inspectionNotices(view),
  ].filter((notice) => notice !== null);
}
