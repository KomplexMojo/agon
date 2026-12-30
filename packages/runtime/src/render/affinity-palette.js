/**
 * Shared affinity visual palette and stack intensity rules.
 *
 * This module owns the canonical color palette for all affinity kinds
 * and the intensity progression rules for affinity stack visualization.
 *
 * These rules drive:
 * - Resource bundle sprite generation (resource-bundle.js)
 * - ASCII-styled affinity rendering in runtime/UI preview surfaces
 * - Future CLI-generated imagery with affinity-aware room/floor visuals
 *
 * @module affinity-palette
 */

import { AFFINITY_KINDS } from "../contracts/domain-constants.js";
import { GAME_AFFINITY_COLOR_HEX } from "../contracts/game-elements.js";
import { resolveStackIntensity, STACK_INTENSITY_TIERS } from "../contracts/stack-intensity.js";

export { resolveStackIntensity, STACK_INTENSITY_TIERS };

/**
 * Canonical hex color for each affinity kind.
 * Used for sprite generation and visual styling.
 */
export const AFFINITY_COLOR_HEX = GAME_AFFINITY_COLOR_HEX;

/**
 * Convert hex color to RGBA array.
 * @param {string} hex - 6-character hex color (e.g., "#f05a28")
 * @param {number} alpha - Alpha channel (0-255), default 255
 * @returns {[number, number, number, number]} RGBA array
 */
export function hexToRgba(hex, alpha = 255) {
  const normalized = normalizeHex(hex, "#000000");
  return [
    Number.parseInt(normalized.slice(1, 3), 16),
    Number.parseInt(normalized.slice(3, 5), 16),
    Number.parseInt(normalized.slice(5, 7), 16),
    alpha,
  ];
}

/**
 * Normalize and validate a hex color string.
 * @param {string} value - Hex color to normalize
 * @param {string} fallback - Fallback color if invalid
 * @returns {string} Normalized hex color
 */
export function normalizeHex(value, fallback) {
  const raw = typeof value === "string" ? value.trim().toLowerCase() : "";
  return /^#[0-9a-f]{6}$/i.test(raw) ? raw : fallback;
}


/**
 * Get the RGBA color for an affinity kind.
 * @param {string} kind - Affinity kind
 * @param {number} alpha - Alpha channel (0-255), default 255
 * @returns {[number, number, number, number]} RGBA array
 */
export function getAffinityRgba(kind, alpha = 255) {
  const hex = AFFINITY_COLOR_HEX[kind];
  if (!hex) {
    return [255, 255, 255, alpha]; // fallback white
  }
  return hexToRgba(hex, alpha);
}

/**
 * Validate that all canonical affinity kinds have palette entries.
 * @returns {{ok: boolean, missing: string[]}}
 */
export function validateAffinityPalette() {
  const missing = [];
  AFFINITY_KINDS.forEach((kind) => {
    if (!AFFINITY_COLOR_HEX[kind]) {
      missing.push(kind);
    }
  });
  return { ok: missing.length === 0, missing };
}
