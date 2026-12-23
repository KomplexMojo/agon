/**
 * #931 — the CLI side of the harness: model providers, the in-process author host, and the
 * default design-time tools. Runtime names no vendor; providers are chosen here, by the person.
 */
import { authorLevel } from "../../../../runtime/src/commands/author-level.js";
import { createConfiguratorPersona } from "../../../../runtime/src/personas/configurator/persona.js";
import { authoringProperties, authoringSpec } from "../../mcp/tools/authoring.mjs";
import { buildArgv } from "../../mcp/tools/shared.mjs";
import { createClaudeCodeHarnessProvider } from "./claude-code-provider.js";
import { createClaudeHarnessProvider } from "./claude-provider.js";
import { createOllamaHarnessProvider } from "./ollama-provider.js";

export { createClaudeHarnessProvider, claudeCapabilityProfile, DEFAULT_CLAUDE_HARNESS_MODEL } from "./claude-provider.js";
export { createClaudeCodeHarnessProvider, claudeCodeCapabilityProfile, DEFAULT_CLAUDE_CODE_HARNESS_MODEL } from "./claude-code-provider.js";
export { createOllamaHarnessProvider, ollamaCapabilityProfile } from "./ollama-provider.js";
export { createRecordedHarnessProvider } from "./recorded-provider.js";
export { LIVE_HARNESS_MODES, liveHarnessTools } from "./live-tools.js";

export const HARNESS_PROVIDERS = Object.freeze(["ollama", "claude", "claude-code"]);

/** The person's chosen provider and model. */
export function createHarnessProvider({ provider, ...options } = {}) {
  if (provider === "ollama") return createOllamaHarnessProvider(options);
  if (provider === "claude") return createClaudeHarnessProvider(options);
  if (provider === "claude-code") return createClaudeCodeHarnessProvider(options);
  throw new Error(`Unknown harness provider ${provider}; choose one of: ${HARNESS_PROVIDERS.join(", ")}.`);
}

// What the session fixes, not the model: where output goes, ids, time, file reads and live models. The
// winnable check too (#304): a verdict has no place for its report, and a required guarantee would stay
// on every later layer.
const HOST_OWNED = new Set(["outDir", "out", "runId", "createdAt", "dryRun", "budget", "priceList", "emitIntermediates",
  "actorFixture", "tacticFixture", "model", "baseUrl", "checkWinnable", "requireWinnable"]);

export const HARNESS_AUTHOR_PARAMETERS = Object.freeze({
  type: "object",
  properties: Object.fromEntries(Object.entries(authoringProperties).filter(([key]) => !HOST_OWNED.has(key))),
});

/**
 * The default design-time tools: build (commit) and look (observe). There is no check tool (#940):
 * every build is dry run first and a refusal comes back free, so checking separately only costs rounds.
 */
export function defaultHarnessTools() {
  return [
    {
      name: "agon_create",
      verb: "commit",
      description: "Build the level from structured specs (rooms, hazards, resources, delvers, wardens). The engine checks and prices it; a refusal names what to fix.",
      parameters: HARNESS_AUTHOR_PARAMETERS,
    },
    {
      name: "agon_observe",
      verb: "observe",
      description: "Show the level as it stands (if one was built) and its budget.",
      parameters: { type: "object", properties: {} },
    },
  ];
}

/**
 * Counts per element kind of the level that was built, in the words a person would compare with a
 * request. Read from the level, not the card set, which carries no hazards or resources (#955).
 */
export function describeBuild(buildResult) {
  const counts = {};
  const add = (type, count) => { if (count > 0) counts[type] = (counts[type] || 0) + count; };
  add("room", buildResult?.simConfig?.layout?.data?.rooms?.length || 0);
  const presentation = buildResult?.initialState?.presentation || {};
  for (const actor of buildResult?.initialState?.actors || []) {
    const category = presentation[actor.id]?.category;
    // Barriers come with the rooms; nobody asked for them by name.
    if (category && category !== "barrier") add(category, 1);
  }
  const order = ["room", "delver", "warden", "hazard", "resource"];
  const rank = (type) => (order.includes(type) ? order.indexOf(type) : order.length);
  const parts = Object.entries(counts).sort(([a], [b]) => rank(a) - rank(b)).map(([type, count]) => `${count} ${type}`);
  const spend = buildResult?.budgetReceipt?.totalCost;
  if (Number.isFinite(spend)) parts.push(`total cost ${spend} tokens`);
  return parts.length > 0 ? parts.join(", ") : "nothing recorded";
}

function fieldWarnings(fieldReport, createdAt) {
  const configurator = createConfiguratorPersona({ clock: () => createdAt });
  return (fieldReport || []).filter(({ holds }) => !holds).map((row) => configurator.describeFieldCondition(row));
}

/**
 * The author host that runs `agon create`'s build in this process (`authorLevel`): the same
 * personas, no files written. `onBuilt(buildResult, ctx)` lets a caller persist a committed level.
 * `seed` is used when a tactic needs one and the request gave none.
 */
export function createInProcessAuthorHost({ adapter, seed, onBuilt } = {}) {
  return async (args, { dryRun, runId, createdAt }) => {
    const request = Object.fromEntries(Object.entries(args || {}).filter(([key]) => !HOST_OWNED.has(key)));
    const argv = [...buildArgv(request, authoringSpec), "--run-id", runId, "--created-at", createdAt];
    if (request.seed === undefined && seed !== undefined) argv.push("--seed", String(seed));
    try {
      const { buildResult, prepared } = await authorLevel(argv, { adapter });
      if (!dryRun && onBuilt) await onBuilt(buildResult, { runId, createdAt, prepared });
      return {
        ok: true,
        budgetReceipt: buildResult.budgetReceipt,
        level: { simConfig: buildResult.simConfig, initialState: buildResult.initialState },
        summary: describeBuild(buildResult),
        // #302: the model hears of a favoured room that does not hold, since the verdict carries no fieldReport.
        warnings: [...(prepared?.warnings || []), ...fieldWarnings(buildResult.fieldReport, createdAt)],
        detail: { runId },
      };
    } catch (error) {
      return { ok: false, errors: [error?.message || String(error)], detail: { runId } };
    }
  };
}
