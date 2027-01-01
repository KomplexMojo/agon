/**
 * `@agon-engine/engine/harness` (#931): an agent on any model designs levels with the player
 * through four verbs (observe, propose, validate, commit), and the engine decides. It reads a live
 * game at the knowledge level chosen when its session opens (designer, director, seat, #932), and
 * injects elements into it, priced against the player's difficulty grade (#933). The session, the
 * agent loop's host, the artifact contract, and the providers a person can choose from.
 * Re-exports only.
 */
export { createHarnessSession } from "../../runtime/src/runner/harness-session.js";
export { runHarnessAgent } from "../../runtime/src/commands/harness-host.js";
// #1251: build a level from a grade, the player's delver, a seed and a model; and judge whether it can be beaten with its wardens acting.
export { runLevelBuild } from "../../runtime/src/commands/level-build.js";
export { checkLevelChallenge } from "../../runtime/src/commands/challenge-check.js";
export { exportHarnessScenario, replayHarnessScenario, compareReplay } from "../../runtime/src/commands/harness-scenario.js";
export { DEFAULT_HARNESS_POLICY, buildHarnessDesignPrompt, buildHarnessLivePrompt } from "../../runtime/src/personas/orchestrator/controller.js";
export {
  HARNESS_CHANGE_SCHEMA,
  HARNESS_VERDICT_SCHEMA,
  HARNESS_RECEIPT_SCHEMA,
  HARNESS_SCENARIO_SCHEMA,
  HARNESS_CHANGE_KINDS,
  HARNESS_KNOWLEDGE_LEVELS,
  HARNESS_TOOL_VERBS,
  HARNESS_EMPTY_STATE_ID,
  HARNESS_REPLACES_LEVEL,
  HARNESS_INJECTABLE_ELEMENTS,
  harnessChangeId,
  harnessScenarioId,
  parseHarnessKnowledgeLevel,
  resolveCapabilityProfile,
  validateHarnessChange,
  validateHarnessVerdict,
  validateHarnessReceipt,
  validateHarnessScenario,
} from "../../runtime/src/contracts/harness.js";
export { contentIdOf, canonicalizeArtifact } from "../../runtime/src/contracts/content-id.js";
export {
  HARNESS_PROVIDERS,
  HARNESS_AUTHOR_PARAMETERS,
  createHarnessProvider,
  createOllamaHarnessProvider,
  createClaudeHarnessProvider,
  createRecordedHarnessProvider,
  createInProcessAuthorHost,
  defaultHarnessTools,
  liveHarnessTools,
  LIVE_HARNESS_MODES,
  describeBuild,
} from "../../adapters-cli/src/adapters/harness/index.js";
