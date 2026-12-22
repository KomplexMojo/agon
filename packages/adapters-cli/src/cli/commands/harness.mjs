/**
 * `agon harness` (#931): a design-time harness session from the command line and the MCP tools.
 *
 *   agon harness observe  --session <name>
 *   agon harness propose  --session <name> --args '<agon_create arguments as JSON>' [--replace]
 *                         adds to the committed level; --replace starts the level over (#953)
 *   agon harness validate --session <name> --change-id <id>
 *   agon harness commit   --session <name> --change-id <id> --verdict-id <id> [--full-receipt]
 *                         totals by category; --full-receipt returns every priced line (#955)
 *   agon harness run      --session <name> --request '<what to build>' --provider ollama|claude|claude-code --model <m>
 *                         [--base-url <url>] [--fixture <recorded replies .json>] [--max-turns n] [--final-check] [--effort low]
 *                         [--export <scenario.json>]   a failed or denied run is saved as a regression scenario (#935)
 *   agon harness replay   --scenario <scenario.json> [--session <name>]   replay it with no model; says whether the failure still happens
 *   agon harness end      --session <name>
 *
 * One file per session (artifacts/harness-sessions/<name>.json, or AGON_HARNESS_SESSIONS_DIR):
 * the session's state plus the changes and verdicts it issued, so the verbs work across calls.
 * A commit writes the level as `agon create` would, under artifacts/runs/<level run id>/create,
 * so `agon play --from-run <level run id>` plays it. A live model needs AGON_LLM_LIVE=1;
 * otherwise `run` takes a recorded reply fixture.
 */
import { randomInt } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "../../../../runtime/src/commands/authoring-specs.js";
import { runHarnessAgent } from "../../../../runtime/src/commands/harness-host.js";
import { exportHarnessScenario, replayHarnessScenario } from "../../../../runtime/src/commands/harness-scenario.js";
import { condenseHarnessReceipt } from "../../../../runtime/src/personas/allocator/controller.js";
import { HARNESS_REPLACES_LEVEL } from "../../../../runtime/src/contracts/harness.js";
import { createHarnessSession } from "../../../../runtime/src/runner/harness-session.js";
import { createHarnessProvider, createInProcessAuthorHost, createRecordedHarnessProvider, defaultHarnessTools, HARNESS_PROVIDERS } from "../../adapters/harness/index.js";
import { writeBuildOutputs } from "./authoring-shared.mjs";
import { createSolverAdapter, defaultRunCommandOutDir, emitJsonStdout, isLlmLiveEnabled, readJson, resolvePath, usage } from "./shared.mjs";

export const HARNESS_SESSIONS_DIR = "artifacts/harness-sessions";
const ACTIONS = new Set(["observe", "propose", "validate", "commit", "run", "replay", "end"]);
const ALLOWED = new Set(["_", "session", "args", "replace", "full-receipt", "change-id", "verdict-id", "request", "provider", "model", "base-url", "fixture",
  "max-turns", "final-check", "no-final-check", "effort", "export", "scenario", "created-at", "help"]);

function sessionPathFor(name) {
  if (!/^[\w.-]+$/.test(name) || name.startsWith(".")) {
    throw new Error(`harness --session must be a plain name (letters, digits, - _ .), got ${name}`);
  }
  return join(resolvePath(process.env.AGON_HARNESS_SESSIONS_DIR || HARNESS_SESSIONS_DIR), `${name}.json`);
}

function writeLevel(buildResult, { runId }) {
  return writeBuildOutputs({
    outDir: defaultRunCommandOutDir("create", runId),
    spec: buildResult.spec,
    buildResult,
    commandName: "harness",
    producedBy: "cli-harness",
  });
}

async function openSession(name, { createdAt }) {
  const path = sessionPathFor(name);
  const saved = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : null;
  const record = saved || { seed: null, changes: {}, verdicts: {}, session: null };
  // One seed, kept in the record: the author host and an exported scenario (#935) must agree on it.
  if (record.seed === null) record.seed = randomInt(0, 2 ** 31 - 1);
  const author = createInProcessAuthorHost({ adapter: await createSolverAdapter({}), seed: record.seed, onBuilt: writeLevel });
  const session = record.session
    ? createHarnessSession({ author, from: record.session })
    : createHarnessSession({ author, runId: `harness-${name}-${Date.now().toString(36)}`, createdAt: createdAt || new Date().toISOString() });
  const save = () => {
    record.session = session.save();
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `${JSON.stringify(record, null, 2)}\n`);
  };
  return { path, record, session, save };
}

function parseJsonObject(text, flag) {
  try {
    const value = JSON.parse(String(text));
    if (value && typeof value === "object" && !Array.isArray(value)) return value;
  } catch { /* reported below */ }
  throw new Error(`harness ${flag} needs a JSON object.`);
}

function lookup(map, id, what) {
  const found = map[String(id)];
  if (!found) throw new Error(`No ${what} ${id} in this session; ${what === "change" ? "propose" : "validate"} it first.`);
  return found;
}

async function providerFor(args) {
  const provider = String(args.provider || "");
  if (args.fixture !== undefined) {
    const replies = await readJson(resolvePath(String(args.fixture)));
    return createRecordedHarnessProvider({ replies: Array.isArray(replies) ? replies : replies.replies, model: String(args.model || "recorded") });
  }
  if (!HARNESS_PROVIDERS.includes(provider)) throw new Error(`harness run needs --provider (${HARNESS_PROVIDERS.join(", ")}) and --model, or --fixture.`);
  if (!isLlmLiveEnabled()) throw new Error("harness run calls a live model only with AGON_LLM_LIVE=1; or pass --fixture with recorded replies.");
  return createHarnessProvider({ provider, model: args.model, ...(args["base-url"] ? { baseUrl: String(args["base-url"]) } : {}),
    ...(args.effort ? { effort: String(args.effort) } : {}) });
}

export async function harnessCommand(argv) {
  const args = parseArgs(argv);
  if (args.help) { console.log(usage()); return; }
  const action = args._?.[0];
  if (!ACTIONS.has(action)) throw new Error(`harness needs an action: ${[...ACTIONS].join(", ")}.`);
  const unknown = Object.keys(args).filter((key) => !ALLOWED.has(key));
  if (unknown.length > 0) throw new Error(`harness does not support: ${unknown.map((key) => `--${key}`).join(", ")}`);
  const name = args.session === undefined ? "design" : String(args.session);

  if (action === "end") {
    const path = sessionPathFor(name);
    const existed = existsSync(path);
    if (existed) rmSync(path);
    emitJsonStdout({ ok: true, command: "harness", action, session: name, ended: existed });
    return;
  }

  if (action === "replay") {
    if (args.scenario === undefined) throw new Error("harness replay needs --scenario <file>.");
    const scenario = await readJson(resolvePath(String(args.scenario)));
    const createdAt = args["created-at"] || scenario.meta?.createdAt || new Date().toISOString();
    // Nothing is written: a replay builds in memory and never touches a saved session or artifacts/runs.
    const author = createInProcessAuthorHost({ adapter: await createSolverAdapter({}), seed: scenario.authorSeed ?? 0 });
    const session = createHarnessSession({ author, runId: `replay-${String(scenario.scenarioId).slice(-12)}`, createdAt });
    const report = await replayHarnessScenario({ scenario, session, now: () => Date.now() });
    const { result, ...summary } = report;
    emitJsonStdout({ ok: true, command: "harness", action, ...summary, rounds: result.rounds });
    return;
  }

  // #955: priced lines grow with the level, so the answer carries totals unless asked for them all.
  const shown = (receipt) => (args["full-receipt"] ? receipt : condenseHarnessReceipt(receipt));

  const { record, session, save } = await openSession(name, { createdAt: args["created-at"] });
  let payload;
  switch (action) {
    case "observe":
      payload = { observation: session.observe() };
      break;
    case "propose": {
      if (args.args === undefined) throw new Error("harness propose needs --args '<agon_create arguments as JSON>'.");
      const { change } = session.propose(parseJsonObject(args.args, "--args"), args.replace ? { replaces: HARNESS_REPLACES_LEVEL } : {});
      record.changes[change.changeId] = change;
      payload = { change };
      break;
    }
    case "validate": {
      const change = lookup(record.changes, args["change-id"], "change");
      const { verdict } = await session.validate(change);
      record.verdicts[verdict.meta.id] = verdict;
      payload = { verdict };
      break;
    }
    case "commit": {
      const change = lookup(record.changes, args["change-id"], "change");
      const verdict = lookup(record.verdicts, args["verdict-id"], "verdict");
      const outcome = await session.commit(change, verdict);
      payload = outcome.refused
        ? { refused: outcome.refused }
        : { receipt: shown(outcome.receipt), levelRunId: outcome.detail?.runId, outDir: defaultRunCommandOutDir("create", outcome.detail?.runId) };
      break;
    }
    case "run": {
      if (!args.request) throw new Error("harness run needs --request '<what to build>'.");
      const policy = {};
      if (args["max-turns"] !== undefined) policy.maxTurns = Number(args["max-turns"]);
      // #940: off unless asked for; --no-final-check stays accepted.
      if (args["final-check"]) policy.finalCheck = true;
      if (args["no-final-check"]) policy.finalCheck = false;
      const tools = defaultHarnessTools();
      const result = await runHarnessAgent({
        provider: await providerFor(args),
        session,
        tools,
        request: String(args.request),
        policy,
        now: () => Date.now(),
      });
      let scenarioExport;
      if (args.export !== undefined) {
        const createdAt = args["created-at"] || new Date().toISOString();
        const exported = exportHarnessScenario({ result, request: String(args.request), tools, authorSeed: record.seed, runId: session.save().runId, createdAt });
        if (exported.scenario) {
          const file = resolvePath(String(args.export));
          mkdirSync(dirname(file), { recursive: true });
          writeFileSync(file, `${JSON.stringify(exported.scenario, null, 2)}\n`);
          scenarioExport = { path: file, scenarioId: exported.scenario.scenarioId, reasons: exported.scenario.reasons };
        } else {
          scenarioExport = { skipped: exported.skipped };
        }
      }
      const best = result.best === null ? null : result.turns[result.best];
      payload = {
        stopReason: result.stopReason,
        llmError: result.llmError,
        turnsUsed: result.turnsUsed,
        firstSuccessTurn: result.firstSuccessTurn,
        rounds: result.rounds,
        tokens: result.tokens,
        turns: result.turns.map((turn) => ({ n: turn.n, outcome: turn.outcome, ...(turn.free ? { free: true } : {}), error: turn.error, ask: turn.verdict?.ask ?? [] })),
        receipt: best?.receipt ? shown(best.receipt) : null,
        levelRunId: best?.detail?.runId ?? null,
        roundLog: result.roundLog,
        log: result.log,
        ...(scenarioExport ? { scenario: scenarioExport } : {}),
      };
      break;
    }
    default:
      throw new Error(`Unknown harness action ${action}.`);
  }
  save();
  emitJsonStdout({ ok: true, command: "harness", action, session: name, ...payload });
}
