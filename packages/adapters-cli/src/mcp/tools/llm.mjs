import {
  booleanSchema,
  buildArgv,
  createTool,
  DEFAULT_LLM_BASE_URL,
  DEFAULT_LLM_MODEL,
  integerSchema,
  pathSchema,
  stringArraySchema,
  stringSchema,
  withCommonOutput,
} from "./shared.mjs";

const modelProperties = {
  model: stringSchema("LLM model name.", { default: DEFAULT_LLM_MODEL }),
  prompt: stringSchema("Prompt text."),
  baseUrl: stringSchema("LLM base URL.", { default: DEFAULT_LLM_BASE_URL }),
  fixture: pathSchema("Fixture response path."),
};

const promptProperties = withCommonOutput(modelProperties, ["runId", "out"]);

const planProperties = withCommonOutput({
  ...modelProperties,
  text: stringSchema("Freeform text input."),
  scenario: pathSchema("Scenario fixture path."),
  catalog: pathSchema("Catalog path."),
  goal: stringSchema("Goal override."),
  budgetTokens: integerSchema("Hard budget cap in tokens.", { minimum: 1 }),
  budgetLoop: booleanSchema("Enable budget loop."),
  budgetPool: stringArraySchema("Budget pool entries in id=weight form."),
  budgetReserve: integerSchema("Budget reserve before pooling.", { minimum: 0 }),
  emitIntermediates: booleanSchema("Persist non-canonical sidecar artifacts."),
}, ["runId", "createdAt"]);

export const llmTools = [
  createTool({
    name: "agon_llm",
    description: "Send one prompt to the Ollama-compatible model server at baseUrl and save the raw reply to llm.json. It builds nothing: for a level from text use agon_llm_plan. Without fixture it calls the server at once; it does not check AGON_LLM_LIVE.",
    command: "llm",
    inputSchema: {
      required: ["prompt"],
      properties: promptProperties,
    },
    buildArgs: (args) => buildArgv(args, [
      { key: "model", defaultValue: DEFAULT_LLM_MODEL },
      { key: "prompt" },
      { key: "baseUrl", flag: "base-url", defaultValue: DEFAULT_LLM_BASE_URL },
      { key: "fixture" },
      { key: "out" },
      { key: "outDir", flag: "out-dir" },
    ]),
  }),
  createTool({
    name: "agon_ollama",
    description: "The same tool as agon_llm under an older name. Prefer agon_llm.",
    command: "ollama",
    inputSchema: {
      required: ["prompt"],
      properties: promptProperties,
    },
    buildArgs: (args) => buildArgv(args, [
      { key: "model", defaultValue: DEFAULT_LLM_MODEL },
      { key: "prompt" },
      { key: "baseUrl", flag: "base-url", defaultValue: DEFAULT_LLM_BASE_URL },
      { key: "fixture" },
      { key: "out" },
      { key: "outDir", flag: "out-dir" },
    ]),
  }),
  createTool({
    name: "agon_llm_plan",
    description: "Generate a level's runnable artifacts from a scenario or freeform text via the LLM planner. A prompt, or text without a scenario, needs a live model (AGON_LLM_LIVE=1 in the server environment) or a fixture; with neither it fails with an error. For structured specs use agon_create, which needs no model.",
    command: "llm-plan",
    inputSchema: {
      properties: planProperties,
    },
    buildArgs: (args) => buildArgv(args, [
      { key: "scenario" },
      { key: "text" },
      { key: "prompt" },
      { key: "catalog" },
      { key: "model", defaultValue: DEFAULT_LLM_MODEL },
      { key: "goal" },
      { key: "budgetTokens", flag: "budget-tokens" },
      { key: "baseUrl", flag: "base-url", defaultValue: DEFAULT_LLM_BASE_URL },
      { key: "fixture" },
      { key: "budgetLoop", flag: "budget-loop", boolean: true },
      { key: "budgetPool", flag: "budget-pool", repeatable: true },
      { key: "budgetReserve", flag: "budget-reserve" },
      { key: "emitIntermediates", flag: "emit-intermediates", boolean: true },
      { key: "outDir", flag: "out-dir" },
      { key: "runId", flag: "run-id" },
      { key: "createdAt", flag: "created-at" },
    ]),
  }),
];
