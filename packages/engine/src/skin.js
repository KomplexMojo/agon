/**
 * `@agon-engine/engine/skin` (#828): what a game dresses the engine in. The palette and element
 * visuals, board sprite pixels, and the resource bundle with its dressing and element art.
 * Re-exports only. The vocabulary is on `/vocabulary`, so `game-elements.js` is listed name by name
 * (`docs/engine-api.md`, "One home per name").
 */
export {
  GAME_AFFINITY_COLOR_HEX, GAME_AFFINITY_TEXT_COLOR_HEX, GAME_COLOR_PALETTE, GAME_ELEMENT_ASSET_IDS,
  GAME_ELEMENT_ICON_KEYS, GAME_ELEMENT_VISUALS, GAME_ICON_FALLBACKS, getGameElementVisual,
  getGameElementVisualEntries, getResourceBundleAssetSpecs, relativePathForGameAssetId,
} from "../../runtime/src/contracts/game-elements.js";
export * from "../../runtime/src/render/entity-sprite-composer.js";
export {
  RESOURCE_BUNDLE_DRESSING_SCHEMA, RESOURCE_BUNDLE_SCHEMA, createDefaultResourceBundleArtifact, dressResourceBundle,
  elementArtCoverage, elementKeyFor, listResourceBundleAssetFiles, resolveElementArt, validateResourceBundleArtifact,
  validateResourceBundleDressing,
} from "../../runtime/src/render/client-surface.js";
