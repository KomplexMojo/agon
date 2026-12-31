/**
 * The small words both `messages.js` and `message-catalogue.js` use. They live below the two, which
 * import each other's neighbours and not each other (#1182). `messages.js` re-exports them, so
 * clients keep importing from there.
 */
import { HUD_VITAL_LABELS } from "../render/actor-hud-model.js";

/**
 * What an equipped affinity runs at, per number: what is held unless run lower. `stacks`
 * is its range (#230), `intensity` its strength (#345).
 */
export const LEVELS = Object.freeze({
  stacks: { running: "equippedAffinityStacks", held: (pair) => pair.stacks, name: "range" },
  intensity: { running: "equippedAffinityIntensity", held: (pair) => pair.intensity ?? 1, name: "intensity" },
});

/** Where an aimed tile is from the player, in steps: "2 east, 1 north of you". */
export function aimLabel(from, to) {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const parts = [...(dx ? [`${Math.abs(dx)} ${dx > 0 ? "east" : "west"}`] : []),
    ...(dy ? [`${Math.abs(dy)} ${dy > 0 ? "south" : "north"}`] : [])];
  return parts.length ? `${parts.join(", ")} of you` : "under you";
}

export function keyLabel(affinityKey) {
  return String(affinityKey || "").replace(":", " ");
}

/** An actor's motivation stack, in brackets after its name (#310); nothing when it has none. */
export function motivationNote(motivations) {
  return Array.isArray(motivations) && motivations.length > 0 ? ` (${motivations.join(", ")})` : "";
}

/**
 * What you can read of an actor you see (#416): its motivations once light reveals it, `(?)`
 * while nothing does (the view leaves its properties out).
 */
export function revealNote(actor) {
  return actor?.revealed === 0 ? " (?)" : motivationNote(actor?.motivations);
}

export const signed = (value) => `${value < 0 ? "\u2212" : "+"}${Math.abs(value)}`;

/** What a vital grant changes: `MP max +5, regen +1` for a lasting grant, `HP +5` for a consumable (#487). */
export function grantLabel(item) {
  const lasting = item.permanenceMode !== "consumable";
  return (item.vitals || []).map((grant) => {
    const name = HUD_VITAL_LABELS[grant.key] ?? grant.key;
    const sign = (n) => `${n < 0 ? "\u2212" : "+"}${Math.abs(n)}`;
    return [`${name}${lasting ? " max" : ""} ${sign(grant.delta)}`, ...(grant.regen ? [`regen ${sign(grant.regen)}`] : [])].join(", ");
  }).join("; ");
}

export function lootLabel(item) {
  if (item.kind === "affinity") return `${item.affinity} ${item.expression}`;
  return item.vitals?.length ? grantLabel(item) : "a vital boost";
}
