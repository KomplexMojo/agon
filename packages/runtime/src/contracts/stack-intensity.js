// How an affinity's stacks deepen its colour: read by the drawing code and by the level preview (#1183).

/**
 * Stack intensity progression rules.
 * Each tier increases saturation, reduces lightness, and adds glow.
 *
 * Used by ASCII styling and can drive CLI-generated image intensity overlays.
 *
 * Tiers:
 * - tier1: stacks = 1 (baseline)
 * - tier2: stacks = 2 (moderate boost)
 * - tier3: stacks >= 3 (strong boost)
 *
 * @type {Array<{sat: number, light: number, glow: number}>}
 */
export const STACK_INTENSITY_TIERS = Object.freeze([
  { sat: 55, light: 55, glow: 0 }, // tier1
  { sat: 65, light: 50, glow: 4 }, // tier2
  { sat: 75, light: 45, glow: 6 }, // tier3
  { sat: 85, light: 40, glow: 8 }, // tier4
  { sat: 95, light: 35, glow: 10 }, // tier5 (max saturation, deep glow)
]);

/**
 * Resolve the intensity tier for a given stack count.
 * @param {number} stacks - Affinity stack count (1+)
 * @returns {{sat: number, light: number, glow: number, stacks: number}}
 */
export function resolveStackIntensity(stacks) {
  const normalized = Math.max(1, Math.round(Number(stacks) || 1));
  const index = Math.min(STACK_INTENSITY_TIERS.length - 1, normalized - 1);
  return { ...STACK_INTENSITY_TIERS[index], stacks: normalized };
}
