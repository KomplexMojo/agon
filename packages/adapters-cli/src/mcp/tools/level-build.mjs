// #1251: build a level from a grade, the player's delver, a seed and a model, as an MCP tool over `agon build-level`.
import { createTool, booleanSchema, integerSchema, numberSchema, pathSchema, stringSchema, buildArgv } from "./shared.mjs";

const RESULT = "Returns JSON: the level's run id and files (agon_play_start plays it), the plan, the Allocator's spend against the grade budget, the model's usage and the cost. The engine chooses nothing the model did not: the model picks recipes, the engine expands, prices and places them.";

export const levelBuildTools = [
  createTool({
    name: "agon_build_level",
    description: "Build a level for the player's delver at a grade (H easiest to S ultra hard): a model chooses recipes layer by layer (entry, threat, reward, final), the Configurator expands and places them, and the Allocator's maximizer spends the grade's budget and issues the receipt. "
      + "A live model needs AGON_LLM_LIVE=1 on the server; choices or fixture rebuild with no model. " + RESULT,
    command: "build-level",
    inputSchema: {
      required: ["grade", "delver"],
      properties: {
        grade: stringSchema("Level grade, H to S.", { minLength: 1 }),
        delver: stringSchema("The player's delver as an agon_create delver spec, e.g. recipe=shadowblade. The level keeps it.", { minLength: 1 }),
        seed: integerSchema("The build's seed. The same grade, delver, seed and recipe choices rebuild the same level.", { minimum: 0 }),
        provider: stringSchema("The model provider.", { enum: ["ollama", "claude", "claude-code"] }),
        model: stringSchema("The model to use, e.g. qwen3.5:9b or claude-haiku-5-5."),
        baseUrl: stringSchema("Ollama only: the server's URL."),
        fixture: pathSchema("Recorded model replies (.json) to use instead of a live model."),
        choices: pathSchema("Recipe choices (.json: a list of {layer, id, params?, count?, strategy?}) to build from, with no model."),
        budgetTokens: integerSchema("A budget other than the grade's. Reported as an override.", { minimum: 1 }),
        request: stringSchema("What the player asked for, in words, shown to the model."),
        priceCurrency: stringSchema("Currency code of the model's price, e.g. USD. Without a price, money cost is reported unknown."),
        priceInputPerMtok: numberSchema("The model's price per million input tokens.", { minimum: 0 }),
        priceOutputPerMtok: numberSchema("The model's price per million output tokens.", { minimum: 0 }),
        checkChallenge: booleanSchema("Also play the level's route against its wardens and report whether it can be beaten (winnable, not_winnable, bounded or deferred). Slower."),
        outDir: pathSchema("Where to write the level (default: artifacts/runs/<runId>/create)."),
      },
    },
    buildArgs: (args) => buildArgv(args, [{ key: "grade" }, { key: "delver" }, { key: "seed" }, { key: "provider" }, { key: "model" }, { key: "baseUrl", flag: "base-url" },
      { key: "fixture" }, { key: "choices" }, { key: "budgetTokens", flag: "budget-tokens" }, { key: "request" }, { key: "priceCurrency", flag: "price-currency" },
      { key: "priceInputPerMtok", flag: "price-input-per-mtok" }, { key: "priceOutputPerMtok", flag: "price-output-per-mtok" },
      { key: "checkChallenge", flag: "check-challenge", boolean: true }, { key: "outDir", flag: "out-dir" }]),
  }),
];
