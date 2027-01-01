import { mkdtempSync } from "node:fs";
import { basename, join, dirname } from "node:path";
import os from "node:os";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import {
  executeCommand,
  resolveFromRunArtifactPathsFromCommandOutDirs,
  summarizeRunDiff,
  summarizeRunShowFromCommandOutDirs,
} from "../cli/agon-impl.mjs";
import { authoringTools } from "./tools/authoring.mjs";
import { externalTools } from "./tools/external.mjs";
import { inspectionTools } from "./tools/inspection.mjs";
import { llmTools } from "./tools/llm.mjs";
import { simulationTools } from "./tools/simulation.mjs";
import { testingTools } from "./tools/testing.mjs";
import { tickTools } from "./tools/tick.mjs";
import { playTools } from "./tools/play.mjs";
import { sandboxTools } from "./tools/sandbox.mjs";
import { harnessTools } from "./tools/harness.mjs";
import { levelBuildTools } from "./tools/level-build.mjs";

const SERVER_NAME = "agon-cli";
const SERVER_VERSION = "1.0.0";
const TOOL_DEFINITIONS = [
  ...authoringTools,
  ...simulationTools,
  ...inspectionTools,
  ...llmTools,
  ...externalTools,
  ...testingTools,
  ...tickTools,
  ...playTools,
  ...sandboxTools,
  ...harnessTools,
  ...levelBuildTools,
];

const TOOL_MAP = new Map(TOOL_DEFINITIONS.map((tool) => [tool.name, tool]));
const SESSION_TEMP_ROOT = mkdtempSync(join(os.tmpdir(), "agon-mcp-"));
const REMEMBERED_RUNS = new Map();
const MCP_REQUESTS = new Map();

let commandQueue = Promise.resolve();

function enqueueCommand(work) {
  const result = commandQueue.then(work, work);
  commandQueue = result.catch(() => {});
  return result;
}

function captureText(chunks) {
  return chunks.join("").trim();
}

function extractJsonPayload(stdoutText) {
  if (!stdoutText) {
    return undefined;
  }

  try {
    return JSON.parse(stdoutText);
  } catch {}

  const lines = stdoutText
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    try {
      return JSON.parse(lines[index]);
    } catch {}
  }
  return undefined;
}

function normalizeNonEmptyString(value) {
  return typeof value === "string" && value.trim() ? value.trim() : "";
}

function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(",")}}`;
  return JSON.stringify(value);
}

function pruneMcpRequests() {
  while (MCP_REQUESTS.size > 128) { const settled = Array.from(MCP_REQUESTS).find(([, entry]) => entry.settled); if (!settled) return; MCP_REQUESTS.delete(settled[0]); }
}

function getCommandOutDirEntries(runId) {
  const record = REMEMBERED_RUNS.get(runId);
  if (!record) {
    return [];
  }
  return Array.from(record.commands.entries()).map(([command, outDir]) => ({ command, outDir }));
}

function rememberRunArtifacts({ tool, args, result }) {
  if (result?.dryRun === true || args?.dryRun === true) {
    return false;
  }
  const runId = normalizeNonEmptyString(result?.runId) || normalizeNonEmptyString(args?.runId);
  const outDir = normalizeNonEmptyString(result?.outDir) || normalizeNonEmptyString(args?.outDir);
  if (!runId || !outDir) {
    return false;
  }
  const command = normalizeNonEmptyString(result?.command) || tool.command;
  const existing = REMEMBERED_RUNS.get(runId) || {
    runId,
    commands: new Map(),
  };
  existing.commands.set(command, outDir);
  REMEMBERED_RUNS.set(runId, existing);
  return true;
}

function toolSupportsOutDir(tool) {
  return Boolean(tool?.inputSchema?.properties?.outDir);
}

function resolveDefaultOutDir(tool, args) {
  if (!toolSupportsOutDir(tool) || normalizeNonEmptyString(args?.outDir)) {
    return null;
  }
  const runId = normalizeNonEmptyString(args?.runId);
  // createHandlerTool-based tools (sandbox, tick, testing) have no `command` — only
  // createTool-based tools dispatch through the CLI's command registry. Fall back to
  // the tool's own name so the temp-dir path stays a valid string either way.
  const commandLabel = normalizeNonEmptyString(tool.command) || tool.name;
  if (tool.command === "scenario" && runId) {
    return join(SESSION_TEMP_ROOT, runId);
  }
  if (runId) {
    return join(SESSION_TEMP_ROOT, runId, commandLabel);
  }
  return mkdtempSync(join(SESSION_TEMP_ROOT, `${commandLabel}-`));
}

// #143 — agon_show_state/agon_tick_forward/agon_tick_backward resolve a run's directory from the
// canonical <cwd>/artifacts/runs/<runId> layout only (tick-session.mjs's resolveRunDir), never
// consulting REMEMBERED_RUNS the way agon_show/agon_runs_list/maybeResolveRememberedInputs already do.
// A run created via the documented default (outDir left unset, landing under SESSION_TEMP_ROOT)
// was invisible to these three tools even though agon_show found it immediately. When a remembered
// "run" command outDir exists for this runId, pass its parent through as an explicit override —
// tick-session.mjs's functions all expect a base runDir and append "run/<file>.json" themselves,
// matching the canonical layout, and a remembered "run" outDir named "run" already IS ".../run".
// Any other outDir (#1013) is the run's own directory, which is how agon_run without a runId
// ("run-<random>") or with a caller's outDir writes it; tick-session.mjs reads the frames there.
// A scenario's outDir is already a base directory, with its frames under "run/".
const TICK_TOOL_NAMES = new Set(["agon_tick_forward", "agon_tick_backward", "agon_show_state"]);

function resolveRememberedRunDirOverride(tool, args) {
  if (!TICK_TOOL_NAMES.has(tool.name)) return null;
  const runId = normalizeNonEmptyString(args?.runId);
  if (!runId) return null;
  const commands = REMEMBERED_RUNS.get(runId)?.commands;
  const runOutDir = commands?.get("run");
  if (!runOutDir) return commands?.get("scenario") ?? null;
  return basename(runOutDir) === "run" ? dirname(runOutDir) : runOutDir;
}

async function maybeResolveRememberedInputs(tool, rawArgs) {
  const args = { ...rawArgs };
  if (
    tool.command === "run"
    && normalizeNonEmptyString(args.fromRun)
    && !normalizeNonEmptyString(args.simConfig)
    && !normalizeNonEmptyString(args.initialState)
  ) {
    const commandOutDirs = getCommandOutDirEntries(args.fromRun);
    if (commandOutDirs.length > 0) {
      const resolved = await resolveFromRunArtifactPathsFromCommandOutDirs({
        runId: args.fromRun,
        commandOutDirs,
      });
      args.simConfig = resolved.simConfigPath;
      args.initialState = resolved.initialStatePath;
      delete args.fromRun;
    }
  }
  // agon_scenario {fromRun} for a level made in this session replays that level's files; the
  // CLI's own --from-run only looks under artifacts/runs/<id>. The run id defaults to the
  // level's, exactly as the CLI's --from-run does.
  if (
    tool.command === "scenario"
    && normalizeNonEmptyString(args.fromRun)
    && !normalizeNonEmptyString(args.simConfig)
    && !normalizeNonEmptyString(args.initialState)
  ) {
    const commandOutDirs = getCommandOutDirEntries(args.fromRun);
    if (commandOutDirs.length > 0) {
      const resolved = await resolveFromRunArtifactPathsFromCommandOutDirs({ runId: args.fromRun, commandOutDirs });
      args.simConfig = resolved.simConfigPath;
      args.initialState = resolved.initialStatePath;
      if (!normalizeNonEmptyString(args.runId)) args.runId = args.fromRun;
      delete args.fromRun;
    }
  }
  // agon_play_ascii watching a runId from this session watches the run that agon_run recorded.
  if (tool.command === "play" && args.watch === true && normalizeNonEmptyString(args.runId) && !normalizeNonEmptyString(args.dir)) {
    const runOutDir = REMEMBERED_RUNS.get(args.runId)?.commands.get("run");
    if (runOutDir) {
      args.dir = runOutDir;
      delete args.runId;
    }
  }
  // agon_play_ascii (and agon_play_start) with a runId from this session plays the level that run wrote.
  if (
    (tool.command === "play" || tool.name === "agon_play_start")
    && normalizeNonEmptyString(args.runId)
    && !normalizeNonEmptyString(args.dir)
    && !normalizeNonEmptyString(args.simConfig)
    && !normalizeNonEmptyString(args.initialState)
  ) {
    const commandOutDirs = getCommandOutDirEntries(args.runId);
    if (commandOutDirs.length > 0) {
      const resolved = await resolveFromRunArtifactPathsFromCommandOutDirs({ runId: args.runId, commandOutDirs });
      args.simConfig = resolved.simConfigPath;
      args.initialState = resolved.initialStatePath;
      delete args.runId;
    }
  }
  return args;
}

async function maybeHandleRememberedTool(tool, args) {
  if (tool.command === "show" && normalizeNonEmptyString(args.runId)) {
    const commandOutDirs = getCommandOutDirEntries(args.runId);
    if (commandOutDirs.length > 0) {
      return summarizeRunShowFromCommandOutDirs({
        runId: args.runId,
        commandOutDirs,
      });
    }
  }

  // agon_diff over runs made in this session reads them where the server wrote them.
  if (tool.command === "diff" && normalizeNonEmptyString(args.runA) && normalizeNonEmptyString(args.runB)) {
    const commandOutDirsA = getCommandOutDirEntries(args.runA);
    const commandOutDirsB = getCommandOutDirEntries(args.runB);
    if (commandOutDirsA.length > 0 || commandOutDirsB.length > 0) {
      try {
        return await summarizeRunDiff({
          runA: args.runA,
          runB: args.runB,
          commandOutDirsA: commandOutDirsA.length > 0 ? commandOutDirsA : null,
          commandOutDirsB: commandOutDirsB.length > 0 ? commandOutDirsB : null,
        });
      } catch (error) {
        return { ok: false, command: "diff", error: error?.message || String(error) };
      }
    }
  }

  if (tool.command === "runs" && REMEMBERED_RUNS.size > 0) {
    const runs = [];
    for (const runId of Array.from(REMEMBERED_RUNS.keys()).sort((left, right) => left.localeCompare(right))) {
      const summary = await summarizeRunShowFromCommandOutDirs({
        runId,
        commandOutDirs: getCommandOutDirEntries(runId),
      });
      runs.push({
        runId: summary.runId,
        status: summary.status,
        commandCount: summary.commandCount,
        commands: summary.commands,
      });
    }
    return {
      ok: true,
      command: "runs",
      action: "list",
      rootDir: SESSION_TEMP_ROOT,
      runs,
      remembered: true,
    };
  }

  return null;
}

async function invokeCliTool(tool, args) {
  if (typeof tool.handler === "function") {
    return tool.handler(args);
  }

  const stdoutChunks = [];
  const stderrChunks = [];
  const originalConsoleLog = console.log;
  const originalConsoleError = console.error;
  const originalStdoutWrite = process.stdout.write.bind(process.stdout);
  const originalStderrWrite = process.stderr.write.bind(process.stderr);
  const originalExitCode = process.exitCode;

  const captureWrite = (chunks) => (chunk, encoding, callback) => {
    const text = Buffer.isBuffer(chunk) ? chunk.toString(typeof encoding === "string" ? encoding : "utf8") : String(chunk);
    chunks.push(text);
    if (typeof encoding === "function") {
      encoding();
    } else if (typeof callback === "function") {
      callback();
    }
    return true;
  };

  console.log = (...parts) => {
    stdoutChunks.push(`${parts.map((part) => String(part)).join(" ")}\n`);
  };
  console.error = (...parts) => {
    stderrChunks.push(`${parts.map((part) => String(part)).join(" ")}\n`);
  };
  process.stdout.write = captureWrite(stdoutChunks);
  process.stderr.write = captureWrite(stderrChunks);

  try {
    await executeCommand(tool.command, tool.buildArgs(args));
  } finally {
    console.log = originalConsoleLog;
    console.error = originalConsoleError;
    process.stdout.write = originalStdoutWrite;
    process.stderr.write = originalStderrWrite;
    process.exitCode = originalExitCode;
  }

  const stdoutText = captureText(stdoutChunks);
  const stderrText = captureText(stderrChunks);
  const payload = extractJsonPayload(stdoutText);

  if (payload !== undefined) {
    if (payload && typeof payload === "object" && !Array.isArray(payload)) {
      if (stderrText && payload.stderr === undefined) {
        payload.stderr = stderrText;
      }
      return payload;
    }
    return {
      ok: true,
      command: tool.command,
      data: payload,
      ...(stderrText ? { stderr: stderrText } : {}),
    };
  }

  return {
    ok: true,
    command: tool.command,
    ...(stdoutText ? { stdout: stdoutText } : {}),
    ...(stderrText ? { stderr: stderrText } : {}),
  };
}

function annotateArtifactLocation(result, { requestedArgs, preparedArgs, defaultedOutDir, remembered }) {
  if (!result || typeof result !== "object" || Array.isArray(result)) {
    return result;
  }
  const outDir = normalizeNonEmptyString(result.outDir) || normalizeNonEmptyString(preparedArgs?.outDir);
  if (!outDir) {
    return result;
  }
  result.artifactLocation = {
    outDir,
    requestedByCaller: normalizeNonEmptyString(requestedArgs?.outDir) !== "",
    defaultedToTemp: normalizeNonEmptyString(defaultedOutDir) !== "",
    remembered: Boolean(remembered),
    ...(normalizeNonEmptyString(defaultedOutDir) ? { tempRoot: SESSION_TEMP_ROOT } : {}),
  };
  return result;
}

const server = new Server(
  {
    name: SERVER_NAME,
    version: SERVER_VERSION,
  },
  {
    capabilities: {
      tools: {},
    },
  },
);

server.setRequestHandler(ListToolsRequestSchema, async () => enqueueCommand(() => ({
  tools: TOOL_DEFINITIONS.map(({ name, description, inputSchema }) => ({
    name,
    description,
    inputSchema,
  })),
})));

// Every schema says additionalProperties: false, but the SDK does not check it, and a dropped
// argument looks like a followed one (#1011).
function refuseUnknownArguments(tool, args) {
  const known = Object.keys(tool.inputSchema.properties ?? {});
  const unknown = Object.keys(args).filter((name) => !known.includes(name));
  if (unknown.length === 0) return null;
  const refusal = {
    ok: false,
    command: tool.command ?? tool.name,
    error: `${tool.name} does not take ${unknown.join(", ")}. It takes: ${known.join(", ") || "no arguments"}.`,
  };
  return { content: [{ type: "text", text: JSON.stringify(refusal, null, 2) }], structuredContent: refusal, isError: true };
}

async function executeToolRequest(tool, requestedArgs) {
  const refused = refuseUnknownArguments(tool, requestedArgs);
  if (refused) return refused;
  const rememberedResult = await maybeHandleRememberedTool(tool, requestedArgs);
  if (rememberedResult) {
    return {
      content: [
        {
          type: "text",
          text: JSON.stringify(rememberedResult, null, 2),
        },
      ],
      structuredContent: rememberedResult,
    };
  }

  const preparedArgs = await maybeResolveRememberedInputs(tool, requestedArgs);
  const defaultedOutDir = resolveDefaultOutDir(tool, preparedArgs);
  if (defaultedOutDir) {
    preparedArgs.outDir = defaultedOutDir;
  }
  const runDirOverride = resolveRememberedRunDirOverride(tool, preparedArgs);
  if (runDirOverride) {
    preparedArgs.__runDirOverride = runDirOverride;
  }

  const result = await invokeCliTool(tool, preparedArgs);
  const remembered = rememberRunArtifacts({ tool, args: preparedArgs, result });
  annotateArtifactLocation(result, {
    requestedArgs,
    preparedArgs,
    defaultedOutDir,
    remembered,
  });
  return {
    content: [
      {
        type: "text",
        text: JSON.stringify(result, null, 2),
      },
    ],
    structuredContent: result,
  };
}

async function handleToolRequest(request, extra) {
  const tool = TOOL_MAP.get(request.params.name);
  if (!tool) throw new Error(`Unknown tool: ${request.params.name}`);
  const requestedArgs = request.params.arguments ?? {};
  if (extra?.requestId === undefined) {
    return executeToolRequest(tool, requestedArgs);
  }
  const key = `${typeof extra.requestId}:${String(extra.requestId)}`; const signature = canonicalJson({ name: tool.name, arguments: requestedArgs }); const cached = MCP_REQUESTS.get(key);
  if (cached) { if (cached.signature !== signature) throw new Error(`MCP request id conflict: ${key}`); return cached.promise; }
  const entry = { signature, settled: false, promise: null };
  entry.promise = (async () => { return executeToolRequest(tool, requestedArgs); })().finally(() => { entry.settled = true; pruneMcpRequests(); }); MCP_REQUESTS.set(key, entry); pruneMcpRequests();
  return entry.promise;
}

server.setRequestHandler(CallToolRequestSchema, async (request, extra) => enqueueCommand(() => handleToolRequest(request, extra)));

const transport = new StdioServerTransport();
await server.connect(transport);

// StdioServerTransport never listens for stdin "end", so a parent that disappears without
// delivering a kill signal would leave this process running. Exit on end, SIGTERM and SIGINT.
function shutdown() {
  process.exit(0);
}
process.stdin.on("end", shutdown);
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
