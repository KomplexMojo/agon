/**
 * #554 — the words for battle-log entries, so every UI (ASCII, phone app, later Phaser) shows
 * identical lines. Pure: entries in, text out. The Annotator derives the entries; this only words
 * them, and never adds what the entry does not carry (no vitals, #497).
 *
 * AK-28: cast hits and lasting-field hurt lines carry a short affinity×mode flavor phrase
 * (deterministic table below) so "earth emit" reads as a dust storm, not only the dry key.
 */

import { HUD_VITAL_LABELS } from "./actor-hud-model.js";

const signed = (n) => `${n >= 0 ? "+" : "−"}${Math.abs(n)}`;

/**
 * Short combat-observation phrases by affinity kind + expression. Describes what hit —
 * not how to play (AK-19). Missing keys fall back to the bare `kind expression` wording.
 * @type {Readonly<Record<string, Readonly<Record<string, string>>>>}
 */
export const AFFINITY_ATTACK_FLAVOR = Object.freeze({
  earth: Object.freeze({
    emit: "a dust storm",
    push: "thrown earth",
    pull: "a crushing earth yank",
    draw: "a grinding earth drain",
  }),
  fire: Object.freeze({
    emit: "a sheet of flame",
    push: "a firebolt",
    pull: "a searing yank",
    draw: "a heat siphon",
  }),
  water: Object.freeze({
    emit: "a soaking spray",
    push: "a water jet",
    pull: "a tidal yank",
    draw: "a draining current",
  }),
  wind: Object.freeze({
    emit: "a cutting gale",
    push: "a gust strike",
    pull: "a vacuum yank",
    draw: "a breath steal",
  }),
  growth: Object.freeze({
    emit: "choking vines",
    push: "a thorn lash",
    pull: "a root yank",
    draw: "a life siphon",
  }),
  decay: Object.freeze({
    emit: "a rotting miasma",
    push: "a decay bolt",
    pull: "a withering yank",
    draw: "a rot drain",
  }),
  corrode: Object.freeze({
    emit: "an acid haze",
    push: "an acid splash",
    pull: "a corrosive yank",
    draw: "an acid drain",
  }),
  fortify: Object.freeze({
    emit: "a hardening aura",
    push: "a stone slam",
    pull: "a bracing yank",
    draw: "a tempering draw",
  }),
  light: Object.freeze({
    emit: "a blinding flare",
    push: "a light lance",
    pull: "a radiant yank",
    draw: "a light siphon",
  }),
  dark: Object.freeze({
    emit: "a shadow veil",
    push: "a shadow bolt",
    pull: "a void yank",
    draw: "a shadow drain",
  }),
});

/** Lookup `AFFINITY_ATTACK_FLAVOR[kind][expression]`, or null when unknown. */
export function affinityAttackFlavor(kind, expression) {
  if (!kind || !expression) return null;
  return AFFINITY_ATTACK_FLAVOR[kind]?.[expression] ?? null;
}

/**
 * #582: what a field did to a vital this tick, with regen's share. A hit that regen cancels reads as
 * cancelled, not as hurting; `net` is what the vital actually lost (never above 0).
 * `effect` is `{ vital, hit, regen }` as core's turn recorded it (`hit` negative when harmful).
 */
function fieldEffectWords(effect) {
  const label = HUD_VITAL_LABELS[effect.vital] ?? effect.vital;
  const net = Math.min(0, effect.hit + effect.regen);
  const regen = effect.regen ? `, regen ${signed(effect.regen)}` : "";
  return { hurting: net < 0, words: `${label} ${signed(effect.hit)}${regen}${effect.regen ? ` (net ${net === 0 ? "0" : signed(net)})` : ""}` };
}

/** What a take gave: `+10 health`, `+5 max mana, +1 mana regen`, `fire push`, `an affinity slot`. */
function takenWords(taken) {
  if (!taken) return "";
  if (taken.kind === "affinity") return `${taken.affinity} ${taken.expression}`;
  if (taken.kind === "vital") {
    // A consumable fills the vital; a level or permanent grant raises its max.
    const max = taken.permanenceMode === "consumable" ? "" : "max ";
    return (taken.vitals ?? []).flatMap((grant) => [
      ...(grant.delta ? [`${signed(grant.delta)} ${max}${grant.key}`] : []),
      ...(grant.regen ? [`${signed(grant.regen)} ${grant.key} regen`] : []),
    ]).join(", ");
  }
  return "";
}

/** #692: the words a band reads as: "it looks bloodied". */
export const CONDITION_WORDS = Object.freeze({ unhurt: "unhurt", hurt: "hurt", bloodied: "bloodied", near_defeat: "near defeat", unknown: "unknown" });
/** #692: the same bands on a vital that is not the defeat vital (armour, stamina): it wears, it is not "hurt". */
export const STRUCK_VITAL_WORDS = Object.freeze({ unhurt: "intact", hurt: "worn", bloodied: "badly worn", near_defeat: "nearly gone" });

/** #1177: the same bands on a thing (a shrine, a torch, a barrier, a pickup): it cracks and breaks, it does not bleed. */
export const OBJECT_CONDITION_WORDS = Object.freeze({ unhurt: "intact", hurt: "chipped", bloodied: "cracked", near_defeat: "about to break", unknown: "unknown" });
const OBJECT_ROLES = Object.freeze(["hazard", "barrier", "resource"]);
/** How a condition band reads on someone or something of this role. */
const conditionWords = (band, role) => (OBJECT_ROLES.includes(role) ? OBJECT_CONDITION_WORDS : CONDITION_WORDS)[band] ?? band;

/** `its durability looks badly worn` (the line) or `durability badly worn` (a list); empty without a struck band. */
function struckVitalWords(vital, band, inLine) {
  if (!vital || !band) return "";
  const words = STRUCK_VITAL_WORDS[band] ?? band;
  return inLine ? `its ${vital} looks ${words}` : `${vital} ${words}`;
}

/** #692: `: a solid hit, amplified; its durability looks worn; it looks unhurt`; the message carries these for the caster's side only. */
function struckNote(entry) {
  const how = [entry.hit ? `a ${entry.hit} hit` : null, entry.reception ?? null].filter(Boolean).join(", ");
  const struck = struckVitalWords(entry.struckVital, entry.struckCondition, true) || null;
  const looks = entry.condition ? `it looks ${conditionWords(entry.condition, entry.target?.role)}` : null;
  const parts = [how, struck, looks].filter(Boolean);
  return parts.length ? `: ${parts.join("; ")}` : "";
}

/** #692: how a remembered band reads in a list: `looks unhurt, durability worn, 2 ticks ago`; `condition unknown` once it has faded. `role` is whose it is: a thing is chipped or cracked, never hurt (#1177). */
export function conditionNote(condition, role = undefined) {
  if (!condition?.band) return "";
  if (condition.band === "unknown") return "condition unknown";
  const age = Number.isInteger(condition.age) && condition.age > 0 ? `, ${condition.age} tick${condition.age === 1 ? "" : "s"} ago` : "";
  const struck = struckVitalWords(condition.struckVital, condition.struckBand, false);
  return `looks ${conditionWords(condition.band, role)}${struck ? `, ${struck}` : ""}${age}`;
}

/** ` — a dust storm —` when the affinity×mode has a flavor phrase; empty otherwise. */
function flavorAside(kind, expression) {
  const phrase = affinityAttackFlavor(kind, expression);
  return phrase ? ` — ${phrase} —` : "";
}

/** ` with a dust storm` on a struck cast; empty when unknown. */
function flavorWith(kind, expression) {
  const phrase = affinityAttackFlavor(kind, expression);
  return phrase ? ` with ${phrase}` : "";
}

/** The battle-log events that have words; each is the message id `log.<event>` (#1176). */
export const BATTLE_LOG_EVENTS = Object.freeze(["cast", "take", "defeat", "field", "exit", "arrive", "withdraw"]);

/**
 * #1176: a battle-log entry as `{ id, params }`. `source` and `target` are `{ id, label?, role?, self? }`
 * (`self` for the actor the reader plays); the rest is the entry's own data.
 * @param {any} entry   an `agon/BattleLogEntry`
 * @param {object} [who]
 * @param {string} [who.seatId]               the actor the player is playing: `self`, named "you"
 * @param {(id: string) => (string|null)} [who.labelOf]  the glyph label of an actor, when it has one
 * @param {(id: string) => (string|null|undefined)} [who.roleOf]  what an actor is (`warden`, `hazard`, ...), when known
 * @param {{vital: string, hit: number, regen: number}} [who.effect]  a `field` entry's effect on a target
 *   the reader may see the vitals of (itself or its own side, #497), so the line can state the amount and the net
 * @param {boolean} [who.showCondition]  #692: the reader is on the caster's side, so a struck cast says how it landed
 * @returns {{id: string, params: any}|null} null for an event with no words
 */
export function battleLogMessage(entry, { seatId, labelOf = () => null, roleOf = () => null, effect = null, showCondition = false } = {}) {
  if (!BATTLE_LOG_EVENTS.includes(entry.event)) return null;
  const who = (id) => {
    const label = labelOf(id);
    const role = roleOf(id);
    return { id, ...(label ? { label } : {}), ...(role ? { role } : {}), ...(id === seatId ? { self: true } : {}) };
  };
  const landed = entry.event === "cast" && entry.struck && showCondition ? ["hit", "reception", "struckVital", "struckCondition", "condition"] : [];
  return { id: `log.${entry.event}`, params: {
    ...(entry.sourceId ? { source: who(entry.sourceId) } : {}),
    ...(entry.targetId ? { target: who(entry.targetId) } : {}),
    ...(entry.kind ? { affinityKey: `${entry.kind}:${entry.expression}` } : {}),
    ...(entry.event === "cast" ? { struck: Boolean(entry.struck) } : {}),
    ...Object.fromEntries(landed.filter((key) => entry[key]).map((key) => [key, entry[key]])),
    ...(entry.event === "take" && entry.taken ? { taken: structuredClone(entry.taken) } : {}),
    ...(entry.event === "defeat" && entry.defeatVital ? { vital: entry.defeatVital } : {}),
    ...(entry.event === "field" && effect ? { effect: { ...effect } } : {}),
  } };
}

const cap = (text) => text.charAt(0).toUpperCase() + text.slice(1);
const nameOf = (who) => (who?.self ? "you" : who?.label ? `${who.label} ${who.id}` : `${who?.id}`);
const whose = (who) => (who?.self ? "your" : `${nameOf(who)}'s`);
const attackOf = ({ affinityKey }) => (affinityKey ? affinityKey.replace(":", " ") : null);
/** @returns {[string, string]} */
const pairOf = ({ affinityKey }) => { const [kind = "", expression = ""] = (affinityKey ?? "").split(":"); return [kind, expression]; };

/** The English of each `log.*` message, as templates for the message catalogue. */
export const BATTLE_LOG_WORDS = Object.freeze({
  "log.cast": (p) => (p.struck
    ? `${cap(nameOf(p.source))} cast ${attackOf(p)} and struck ${nameOf(p.target)}${flavorWith(...pairOf(p))}${struckNote(p)}.`
    : `${cap(nameOf(p.source))} cast ${attackOf(p)}${p.target ? ` at ${nameOf(p.target)}` : ""}.`),
  "log.take": (p) => {
    const what = takenWords(p.taken);
    return `${cap(nameOf(p.source))} took ${what ? `${what} ` : ""}from ${nameOf(p.target)}.`;
  },
  "log.defeat": (p) => {
    const by = p.source ? ` by ${p.affinityKey ? `${whose(p.source)} ${attackOf(p)}` : nameOf(p.source)}` : "";
    // What lives on durability (hazards, resources, barriers) is destroyed; delvers and wardens are defeated (#428).
    return `${cap(nameOf(p.target))} ${p.target?.self ? "were" : "was"} ${p.vital === "durability" ? "destroyed" : "defeated"}${by}.`;
  },
  // A lasting field (emit, draw) that started hurting someone this tick.
  // Flavor aside is cheap, so regen-cancel lines get it too (AK-28).
  "log.field": (p) => {
    if (!p.effect) return `${cap(whose(p.source))} ${attackOf(p)}${flavorAside(...pairOf(p))} is hurting ${nameOf(p.target)}.`;
    const { hurting, words } = fieldEffectWords(p.effect);
    return `${cap(whose(p.source))} ${attackOf(p)}${flavorAside(...pairOf(p))} ${hurting ? "is hurting" : "hits, but regen cancels it on"} ${nameOf(p.target)}: ${words}.`;
  },
  "log.exit": (p) => `${cap(nameOf(p.target))} left by the exit.`,
  // #933: a harness's injection, at the tick boundary. Unseen, it is only heard.
  "log.arrive": (p) => (p.target ? `${cap(nameOf(p.target))} appeared.` : "Something stirred somewhere in the dungeon."),
  "log.withdraw": (p) => (p.target ? `${cap(nameOf(p.target))} vanished.` : "Something in the dungeon is gone."),
});

/** A battle-log entry in words; the arguments are `battleLogMessage`'s. */
export function battleLogLine(entry, who = {}) {
  const message = battleLogMessage(entry, who);
  return message ? BATTLE_LOG_WORDS[message.id](message.params) : "";
}
