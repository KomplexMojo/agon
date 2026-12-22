// #931: the harness session's four verbs (and the agent loop) as MCP tools, over `agon harness`.
import { booleanSchema, buildArgv, createTool, integerSchema, pathSchema, stringSchema } from "./shared.mjs";
import { HARNESS_AUTHOR_PARAMETERS } from "../../adapters/harness/index.js";

const sessionSpec = [{ key: "session" }];
const sessionProperty = stringSchema("The design session's name (default \"design\"). It is kept in artifacts/harness-sessions/<name>.json between calls.");
const RESULT = "Returns JSON. The engine decides validity and price: the harness only proposes.";

export const harnessTools = [
  createTool({
    name: "agon_harness_observe",
    description: "Show a design session as the harness may see it (designer level): its state id, the committed level with its budget, and what changed since the last look. " + RESULT,
    command: "harness",
    inputSchema: { properties: { session: sessionProperty } },
    buildArgs: (args) => ["observe", ...buildArgv(args, sessionSpec)],
  }),
  createTool({
    name: "agon_harness_propose",
    description: "Propose a change to the level (agon_create arguments). It adds to the committed level: name only what is new. The whole level is built and priced again, so its budget is the total and rooms may move. replace: true starts the level over instead. Applies nothing; returns the change, with its changeId. " + RESULT,
    command: "harness",
    inputSchema: { required: ["args"], properties: { session: sessionProperty, args: { ...HARNESS_AUTHOR_PARAMETERS, description: "agon_create arguments (rooms, hazards, resources, delvers, wardens, budget). Lists add to the committed level's; budgetTokens, grade, seed and other single values take its place when given." }, replace: booleanSchema("Take the whole committed level's place instead of adding to it (default false).") } },
    buildArgs: (args) => ["propose", ...buildArgv(args, [...sessionSpec, { key: "args", format: (value) => JSON.stringify(value) }, { key: "replace", boolean: true }])],
  }),
  createTool({
    name: "agon_harness_validate",
    description: "Check a proposed change without building it: the verdict says valid or not with the engine's errors, the price of the whole level with this change, the budget left, and any question to ask the person first (ask). Free. " + RESULT,
    command: "harness",
    inputSchema: { required: ["changeId"], properties: { session: sessionProperty, changeId: stringSchema("The changeId agon_harness_propose returned.") } },
    buildArgs: (args) => ["validate", ...buildArgv(args, [...sessionSpec, { key: "changeId", flag: "change-id" }])],
  }),
  createTool({
    name: "agon_harness_commit",
    description: "Build a change its verdict approved. Refused if the verdict was invalid, for another change, or for a level that has changed since (stale). Returns the Allocator's receipt for the whole level (totals by category; fullReceipt for every priced line) and the level's run id, playable with agon_play_start. " + RESULT,
    command: "harness",
    inputSchema: {
      required: ["changeId", "verdictId"],
      properties: {
        session: sessionProperty,
        changeId: stringSchema("The change to build."),
        verdictId: stringSchema("The verdict's meta.id from agon_harness_validate."),
        fullReceipt: booleanSchema("Return every priced line of the receipt. Large for a large level (default false)."),
      },
    },
    buildArgs: (args) => ["commit", ...buildArgv(args, [...sessionSpec, { key: "changeId", flag: "change-id" }, { key: "verdictId", flag: "verdict-id" }, { key: "fullReceipt", flag: "full-receipt", boolean: true }])],
  }),
  createTool({
    name: "agon_harness_run",
    description: "Run the harness agent: a model of the person's choice designs the requested level through the four verbs, with turn, round, token and time caps. "
      + "A live model needs AGON_LLM_LIVE=1 on the server; fixture replays recorded replies instead. " + RESULT,
    command: "harness",
    inputSchema: {
      required: ["request"],
      properties: {
        session: sessionProperty,
        request: stringSchema("What to build, in words.", { minLength: 1 }),
        provider: stringSchema("The model provider.", { enum: ["ollama", "claude", "claude-code"] }),
        model: stringSchema("The model to use, e.g. qwen3.5:9b or claude-haiku-5-5."),
        baseUrl: stringSchema("Ollama only: the server's URL."),
        fixture: pathSchema("Recorded model replies (.json) to use instead of a live model."),
        maxTurns: integerSchema("Build attempts allowed (default 3).", { minimum: 1 }),
        exportScenario: pathSchema("Where to save a failed or denied run as a replayable regression scenario (#935). Nothing is written for a run that passed first time."),
      },
    },
    buildArgs: (args) => ["run", ...buildArgv(args, [...sessionSpec, { key: "request" }, { key: "provider" }, { key: "model" },
      { key: "baseUrl", flag: "base-url" }, { key: "fixture" }, { key: "maxTurns", flag: "max-turns" }, { key: "exportScenario", flag: "export" }])],
  }),
  createTool({
    name: "agon_harness_replay",
    description: "Replay a saved harness scenario with NO model: its recorded replies go through the current engine. status is reproduced (the failure still happens), fixed (the engine now does better) or diverged (something else changed). Writes nothing. " + RESULT,
    command: "harness",
    inputSchema: { required: ["scenario"], properties: { scenario: pathSchema("A scenario .json written by agon_harness_run with exportScenario.") } },
    buildArgs: (args) => ["replay", ...buildArgv(args, [{ key: "scenario" }])],
  }),
];
