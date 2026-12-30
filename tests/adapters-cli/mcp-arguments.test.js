// #1011: the MCP server answered ok to arguments nobody read: names no schema has, properties a
// schema offered and its command ignored, and a vital's `current`.
import assert from "node:assert/strict";
import { test } from "vitest";
import { authoringTools } from "../../packages/adapters-cli/src/mcp/tools/authoring.mjs";
import { externalTools } from "../../packages/adapters-cli/src/mcp/tools/external.mjs";
import { harnessTools } from "../../packages/adapters-cli/src/mcp/tools/harness.mjs";
import { inspectionTools } from "../../packages/adapters-cli/src/mcp/tools/inspection.mjs";
import { llmTools } from "../../packages/adapters-cli/src/mcp/tools/llm.mjs";
import { playTools } from "../../packages/adapters-cli/src/mcp/tools/play.mjs";
import { specObjectToString } from "../../packages/adapters-cli/src/mcp/tools/shared.mjs";
import { simulationTools } from "../../packages/adapters-cli/src/mcp/tools/simulation.mjs";

const TOOLS = [authoringTools, externalTools, harnessTools, inspectionTools, llmTools, playTools, simulationTools].flat();
/** These commands report no run id; the server reads `runId` itself, to file their output under it. */
const RUN_ID_IS_THE_SERVERS = ["agon_blockchain", "agon_blockchain_load", "agon_blockchain_mint", "agon_budget",
  "agon_ipfs", "agon_ipfs_load", "agon_ipfs_publish", "agon_llm", "agon_ollama", "agon_replay"];

/** Some value the property's schema allows. `fog` is on already, so only false says anything. */
function sampleOf(name, schema) {
  if (name === "fog") return false;
  if (schema.enum) return schema.enum[0];
  if (schema.type === "boolean") return true;
  if (schema.type === "integer" || schema.type === "number") return Math.max(schema.minimum ?? 0, 3);
  if (schema.type === "array") return [schema.items?.type === "object" ? { kind: "wait" } : "size=small"];
  if (schema.type === "object") return { W1: { kind: "wait" } };
  return "sample";
}

test("every property a tool offers reaches its command", () => {
  const ignored = [];
  let checked = 0;
  for (const tool of TOOLS.filter((entry) => entry.buildArgs)) {
    const properties = Object.entries(tool.inputSchema.properties ?? {});
    const all = Object.fromEntries(properties.map(([name, schema]) => [name, sampleOf(name, schema)]));
    const argvWith = (args) => JSON.stringify(tool.buildArgs(args));
    for (const [name] of properties) {
      checked += 1;
      const { [name]: _left, ...rest } = all;
      if (argvWith(rest) === argvWith(all)) ignored.push(`${tool.name}.${name}`);
    }
  }
  assert.ok(checked > 200, `only ${checked} properties checked`);
  assert.deepEqual(ignored.sort(), RUN_ID_IS_THE_SERVERS.map((name) => `${name}.runId`));
});

test("a vitals object says the same as a vitals string, current included", () => {
  const vitals = (value) => specObjectToString({ id: "hurt", vitals: value });
  assert.equal(vitals({ health: { current: 15, max: 30, regen: 1 }, mana: { max: 20 } }), "id=hurt;vitals=health:15:30:1,mana:20:", "a regen left out stays left out (#1173)");
  assert.equal(vitals({ health: { current: 15, regen: 2 } }), "id=hurt;vitals=health:15:15:2", "a max left out is the current");
  assert.equal(vitals({ health: { current: null, max: 30, regen: 1 } }), "id=hurt;vitals=health:30:1");
  assert.equal(vitals({ health: 25 }), "id=hurt;vitals=health:25");
});

// ## TODO: Test Permutations
// - handler tools (sandbox, tick, testing) read every property their schema offers
