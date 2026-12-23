// #828: the engine's five named entry points are the public API a game imports
// (`@agon-engine/engine/client` and so on). Adding a name is fine; removing or renaming one breaks
// the game, so each list is pinned and a shrink fails here first.
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");

const ROOT = resolve(__dirname, "../..");
const BOUNDARY = JSON.parse(readFileSync(resolve(ROOT, "tests/architecture/framework-game-boundary.json"), "utf8"));
const ENGINE = JSON.parse(readFileSync(resolve(ROOT, "packages/engine/package.json"), "utf8"));

const PINNED = {
  "client": ["DEFAULT_MESSAGES", "ENGINE_VERSION", "ENTITY_SPRITE_ROLES", "FLOOR_DECOR_COUNT", "FLOOR_VARIANT_COUNT", "FOG_MEMORY", "HELP_LINES", "HOLD_ORDER_TICKS", "HUD_VITAL_LABELS", "ICON_SHAPES", "INTENT", "INTENT_BINDINGS", "LEVELS", "MESSAGE_IDS", "MOVE_BINDINGS", "MOVE_DIRECTIONS", "PLAY_COMMAND_KINDS", "PLAY_DIRECTIONS", "PLAY_DIRECTION_STEPS", "PLAY_SAVE_SCHEMA", "PLAY_SIGHT", "REJECTION_MESSAGES", "RESOURCE_BUNDLE_DRESSING_SCHEMA", "RESOURCE_BUNDLE_SCHEMA", "ROLE_NAME", "ROLE_TAG", "TILE_CSS_PX", "VITAL_LINE_LIMIT", "WALL_BLOB_BITS", "WALL_BLOB_MASKS", "WALL_NEIGHBOUR_BITS", "WATCH_BINDINGS", "WATCH_HELP_LINES", "WATCH_INTENT", "WINDOW_DEFAULT", "WINDOW_MAX", "WINDOW_MIN", "affinityLabel", "affinityRole", "affinityTraitKinds", "aimLabel", "allyWarningData", "allyWarningLines", "battleLines", "battleLinesData", "buildActorHudModel", "buildAffinityBoardOverlayModel", "buildBoardDrawModel", "buildBoardFrame", "buildHelpModel", "buildIconModel", "castable", "changeLabel", "chebyshev", "createDefaultResourceBundleArtifact", "createGameController", "createPlaySession", "currentMana", "dressResourceBundle", "elementArtCoverage", "elementKeyFor", "equippedKeys", "formatMessage", "grantLabel", "hasAttackOption", "intentForLogicalKey", "keyLabel", "listResourceBundleAssetFiles", "lootLabel", "motivationNote", "normalizeEntitySpriteState", "normalizePlayCommand", "orderChoices", "playWindowBounds", "rejectionMessage", "rejectionMessageData", "replayPlaySession", "resolveElementArt", "resumePlaySession", "revealNote", "runningLevel", "signed", "slotLevelLabel", "takeRefusal", "takeRefusalData", "targetsInSight", "validatePlaySave", "validateResourceBundleArtifact", "validateResourceBundleDressing", "vitalChangeData", "vitalChangeLine", "wallBlobSlot", "watchIntentForLogicalKey", "windowSizeForTerminal", "windowSizeForViewport"],
  "authoring": ["AGON_CLI", "MINION_FIELDS", "NUMERIC_FIELDS", "SHEET_AFFINITY_ROWS", "SHEET_INTENT", "SLOT_FIELDS", "SLOT_KIND_CHOICES", "VITAL_FIELDS", "affinitiesForSeed", "authorLevel", "createArgs", "createCharacterSheet", "createRecordedSolverAdapter", "fillFocus", "loadPlaytestScenarios", "playerDelverSpec", "runHostedAuthoringBuild", "scenarioArgs", "sheetChoicesFromSpec", "traitKinds", "traitsInPlay"],
  "authoring/browser": ["MINION_FIELDS", "NUMERIC_FIELDS", "SHEET_AFFINITY_ROWS", "SHEET_INTENT", "SLOT_FIELDS", "SLOT_KIND_CHOICES", "VITAL_FIELDS", "authorLevel", "createCharacterSheet", "createRecordedSolverAdapter", "runHostedAuthoringBuild", "sheetChoicesFromSpec"],
  "skin": ["ENTITY_SPRITE_CANONICAL_SIZE", "ENTITY_SPRITE_OUTLINE_DARK", "ENTITY_SPRITE_OUTLINE_LIGHT", "ENTITY_SPRITE_ROLES", "GAME_AFFINITY_COLOR_HEX", "GAME_AFFINITY_EXPRESSIONS", "GAME_AFFINITY_KINDS", "GAME_AFFINITY_TEXT_COLOR_HEX", "GAME_COLOR_PALETTE", "GAME_ELEMENT_ASSET_IDS", "GAME_ELEMENT_ICON_KEYS", "GAME_ELEMENT_VISUALS", "GAME_ICON_FALLBACKS", "GAME_MOTIVATION_DISPLAY_GROUPS", "GAME_MOTIVATION_FAMILIES", "GAME_MOTIVATION_KINDS", "GAME_MOTIVATION_KIND_IDS", "GAME_VITAL_KEYS", "RESOURCE_BUNDLE_DRESSING_SCHEMA", "RESOURCE_BUNDLE_SCHEMA", "composeEntitySprite", "createDefaultResourceBundleArtifact", "dressResourceBundle", "elementArtCoverage", "elementKeyFor", "getGameElementVisual", "getGameElementVisualEntries", "getResourceBundleAssetSpecs", "listResourceBundleAssetFiles", "normalizeEntitySpriteState", "outlineForFill", "relativePathForGameAssetId", "resolveElementArt", "resolveEquippedAffinity", "validateResourceBundleArtifact", "validateResourceBundleDressing"],
  "vocabulary": ["DEFAULT_FACING", "FACINGS", "GAME_AFFINITY_EXPRESSIONS", "GAME_AFFINITY_KINDS", "GAME_MOTIVATION_DISPLAY_GROUPS", "GAME_MOTIVATION_FAMILIES", "GAME_MOTIVATION_KINDS", "GAME_MOTIVATION_KIND_IDS", "GAME_VITAL_KEYS", "OBJECTIVE_HOLDING_KINDS", "OBJECTIVE_KINDS", "OBJECTIVE_STATES", "PLAY_VIEW_ACTOR_FIELDS", "PLAY_VIEW_FIELDS", "PLAY_VIEW_PLAYER_FIELDS", "PLAY_VIEW_STATUS_FIELDS", "PLAY_VIEW_VERSION", "SOUND_CUE_EVENTS", "SOUND_CUE_SEAT_ROLES", "TURN_EVENT_KINDS"],
  "harness": ["DEFAULT_HARNESS_POLICY", "HARNESS_AUTHOR_PARAMETERS", "HARNESS_CHANGE_KINDS", "HARNESS_CHANGE_SCHEMA", "HARNESS_EMPTY_STATE_ID", "HARNESS_INJECTABLE_ELEMENTS", "HARNESS_KNOWLEDGE_LEVELS", "HARNESS_PROVIDERS", "HARNESS_RECEIPT_SCHEMA", "HARNESS_REPLACES_LEVEL", "HARNESS_SCENARIO_SCHEMA", "HARNESS_TOOL_VERBS", "HARNESS_VERDICT_SCHEMA", "LIVE_HARNESS_MODES", "buildHarnessDesignPrompt", "buildHarnessLivePrompt", "canonicalizeArtifact", "compareReplay", "contentIdOf", "createClaudeHarnessProvider", "createHarnessProvider", "createHarnessSession", "createInProcessAuthorHost", "createOllamaHarnessProvider", "createRecordedHarnessProvider", "defaultHarnessTools", "describeBuild", "exportHarnessScenario", "harnessChangeId", "harnessScenarioId", "liveHarnessTools", "parseHarnessKnowledgeLevel", "replayHarnessScenario", "resolveCapabilityProfile", "runHarnessAgent", "validateHarnessChange", "validateHarnessReceipt", "validateHarnessScenario", "validateHarnessVerdict"],
  "terminal": ["TERMINAL_MESSAGES", "HELP_LINES", "HOLD_ORDER_TICKS", "INTENT", "WATCH_HELP_LINES", "WATCH_INTENT", "affinityLabel", "affinityLines", "allyWarningLines", "ansiToHtml", "battleLines", "battleLogLines", "createGame", "defeatCause", "defeatSentence", "departuresLine", "exhaustedAffinityNote", "fieldHereLine", "goalLadder", "hudLine", "inSightLine", "inspectionLines", "intentForKey", "logicalKeyForTerminalKey", "motivationNote", "moveCostLine", "ordersLine", "overlayActors", "overlayCastPaths", "overlayDefeatMarks", "overlayFieldMarks", "overlayHazards", "paint", "paintBoardRow", "partyLine", "renderScreen", "revealNote", "revealedDetail", "slotLevelLabel", "soakedNote", "splitKeys", "statusLine", "terminalKeysForLogicalKeys", "vitalChangeLine", "watchIntentForKey", "xterm256Index"]
};

for (const [entry, names] of Object.entries(PINNED)) {
  const file = `packages/engine/src/${entry}.js`;

  test(`${entry} exports at least its pinned names, each defined`, async () => {
    const surface = await import(resolve(ROOT, file));
    const missing = names.filter((name) => surface[name] === undefined);
    assert.deepEqual(missing, [], `${file} lost published names: ${missing.join(", ")}`);
  });

  test(`${entry} re-exports only: no logic of its own`, () => {
    const source = readFileSync(resolve(ROOT, file), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    assert.doesNotMatch(source, /\b(function|const|let|class|import)\b/, `${file} must contain re-exports only`);
  });

  test(`${entry} is on the API surface and published as @agon-engine/engine/${entry}`, () => {
    assert.ok(BOUNDARY.apiSurface[file], `${file} must be listed in apiSurface`);
    assert.equal(ENGINE.exports[`./${entry}`], `./dist/${entry}.js`);
  });
}

test("the vocabulary is published, not the engine's internal constants (#828)", () => {
  assert.equal(BOUNDARY.apiSurface["packages/runtime/src/contracts/domain-constants.js"], undefined,
    "domain-constants.js carries LLM prompt builders and model settings; games read /vocabulary");
  assert.equal(ENGINE.exports["./runtime/contracts/domain-constants.js"], undefined);
});

// #846: a phone app bundles `/authoring/browser`, so nothing in its import graph may reach a Node builtin.
test("authoring/browser bundles for a browser with no Node builtin in its graph (#846)", async () => {
  const { build } = await import("esbuild");
  const result = await build({
    entryPoints: [resolve(ROOT, "packages/engine/src/authoring/browser.js")],
    bundle: true, format: "esm", platform: "browser", write: false, metafile: true, logLevel: "silent",
  });
  const builtins = Object.values(result.metafile.inputs).flatMap((input) => input.imports)
    .filter((entry) => entry.external || entry.path.startsWith("node:")).map((entry) => entry.path);
  assert.deepEqual(builtins, []);
});

test("authoring/browser is a subset of authoring, which adds only the playtest catalogue (#846)", async () => {
  const browser = await import(resolve(ROOT, "packages/engine/src/authoring/browser.js"));
  const full = await import(resolve(ROOT, "packages/engine/src/authoring.js"));
  const missing = Object.keys(browser).filter((name) => full[name] !== browser[name]);
  assert.deepEqual(missing, []);
});

// ## TODO: Test Permutations
// - every name a file-path alias exports is reachable from one of the five entries
// - no two entries export the same name with different values
