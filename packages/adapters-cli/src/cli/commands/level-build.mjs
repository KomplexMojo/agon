/**
 * `agon build-level` (#1251): a level from a grade, the player's delver, a seed and a model.
 *
 *   agon build-level --grade C --delver "recipe=shadowblade" --seed 7
 *                    (--provider ollama|claude|claude-code --model <m> [--base-url <url>]
 *                      | --fixture <recorded replies .json> | --choices <recipe choices .json>)
 *                    [--budget-tokens n] [--request "<what the player asked for>"]
 *                    [--price-currency USD --price-input-per-mtok x --price-output-per-mtok y]
 *                    [--run-id id] [--created-at iso] [--out-dir dir]
 *
 * Transport only. The model chooses recipes (Orchestrator round, Director contract); the Configurator
 * expands and assembles, the Allocator prices and keeps the receipt (`runtime/src/commands/level-build.js`).
 * Nothing here decides a plan, a price or a level. The level's files are written as `agon create` writes
 * them (`agon play --from-run <runId>` plays it); the plan, the model's usage and the cost are written
 * beside them as `build-plan.json`, `build-usage.json` and `build-cost.json`.
 * `--choices` (or `--fixture`) rebuilds with no live model: the same grade, delver, seed and choices give the
 * same level. A live model needs AGON_LLM_LIVE=1.
 */
import { randomInt } from "node:crypto";
import { join } from "node:path";
import { parseArgs } from "../../../../runtime/src/commands/authoring-specs.js";
import { checkLevelChallenge } from "../../../../runtime/src/commands/challenge-check.js";
import { runLevelBuild } from "../../../../runtime/src/commands/level-build.js";
import { createHarnessProvider, createRecordedHarnessProvider, HARNESS_PROVIDERS } from "../../adapters/harness/index.js";
import { writeBuildOutputs } from "./authoring-shared.mjs";
import { createSolverAdapter, defaultRunCommandOutDir, emitJsonStdout, isLlmLiveEnabled, readJson, resolvePath, usage, writeJson } from "./shared.mjs";

const ALLOWED = new Set(["_", "grade", "delver", "seed", "provider", "model", "base-url", "fixture", "choices", "budget-tokens", "request", "price-currency",
  "price-input-per-mtok", "price-output-per-mtok", "price-source", "run-id", "created-at", "out-dir", "check-challenge", "help"]);

function number(value, flag) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) throw new Error(`build-level ${flag} needs a number, got ${JSON.stringify(value)}.`);
  return parsed;
}

function optionalNumber(value, flag) {
  return value === undefined ? undefined : number(value, flag);
}

function modelPricing(args) {
  if (args["price-currency"] === undefined && args["price-input-per-mtok"] === undefined && args["price-output-per-mtok"] === undefined) return undefined;
  return { currency: String(args["price-currency"] ?? ""), inputPerMTok: number(args["price-input-per-mtok"], "--price-input-per-mtok"),
    outputPerMTok: number(args["price-output-per-mtok"], "--price-output-per-mtok"), ...(args["price-source"] ? { source: String(args["price-source"]) } : {}) };
}

async function providerFor(args) {
  if (args.fixture !== undefined) {
    const replies = await readJson(resolvePath(String(args.fixture)));
    return createRecordedHarnessProvider({ replies: Array.isArray(replies) ? replies : replies.replies, model: String(args.model || "recorded") });
  }
  const provider = String(args.provider || "");
  if (!HARNESS_PROVIDERS.includes(provider)) throw new Error(`build-level needs --provider (${HARNESS_PROVIDERS.join(", ")}) and --model, or --fixture, or --choices.`);
  if (!isLlmLiveEnabled()) throw new Error("build-level calls a live model only with AGON_LLM_LIVE=1; or pass --fixture with recorded replies, or --choices.");
  return createHarnessProvider({ provider, model: args.model, ...(args["base-url"] ? { baseUrl: String(args["base-url"]) } : {}) });
}

export async function buildLevelCommand(argv) {
  const args = parseArgs(argv);
  if (args.help) { console.log(usage()); return; }
  const unknown = Object.keys(args).filter((key) => !ALLOWED.has(key));
  if (unknown.length > 0) throw new Error(`build-level does not support: ${unknown.map((key) => `--${key}`).join(", ")}`);
  if (args.grade === undefined || args.delver === undefined) throw new Error("build-level needs --grade (H to S) and --delver (the player's delver spec).");
  const seed = args.seed === undefined ? randomInt(0, 2 ** 31 - 1) : number(args.seed, "--seed");
  const createdAt = args["created-at"] || new Date().toISOString();
  const runId = args["run-id"] || `build-level-${Date.now().toString(36)}`;
  const given = args.choices === undefined ? undefined : await readJson(resolvePath(String(args.choices)));
  const result = await runLevelBuild({
    grade: String(args.grade),
    delver: String(args.delver),
    seed,
    ...(given === undefined ? { provider: await providerFor(args) } : { choices: Array.isArray(given) ? given : given.choices }),
    budgetOverride: optionalNumber(args["budget-tokens"], "--budget-tokens"),
    request: args.request === undefined ? undefined : String(args.request),
    modelPricing: modelPricing(args),
    adapter: await createSolverAdapter({}),
    runId,
    createdAt,
    now: () => Date.now(),
  });
  if (!result.ok) {
    emitJsonStdout({ ok: false, command: "build-level", runId, errors: result.errors, ...(result.usage ? { usage: result.usage } : {}), ...(result.cost ? { cost: result.cost } : {}),
      ...(result.backoffs?.length ? { backoffs: result.backoffs } : {}) });
    process.exitCode = 1;
    return;
  }
  const outDir = resolvePath(args["out-dir"]) || defaultRunCommandOutDir("create", runId);
  const summary = await writeBuildOutputs({ outDir, spec: result.buildResult.spec, buildResult: result.buildResult, commandName: "build-level", producedBy: "cli-build-level" });
  await writeJson(join(outDir, "build-plan.json"), result.plan);
  await writeJson(join(outDir, "build-usage.json"), result.usage);
  await writeJson(join(outDir, "build-cost.json"), result.cost);
  // The check is a play of the level (slower than a build) and a claim about it, so it is asked for.
  const challenge = args["check-challenge"] ? await checkLevelChallenge({ simConfig: result.buildResult.simConfig, initialState: result.buildResult.initialState }) : undefined;
  emitJsonStdout({
    ok: true,
    command: "build-level",
    runId,
    outDir,
    planId: result.plan.planId,
    seed,
    grade: result.envelope.grade,
    choices: result.chosen,
    spend: result.spend,
    cost: result.cost,
    usage: result.usage,
    maximized: result.maximized,
    backoffs: result.backoffs,
    ...(challenge ? { challenge } : {}),
    level: summary,
  });
}
