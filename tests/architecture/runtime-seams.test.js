/**
 * Seams added after the original guards: the harness (#931), player wording as data (#865, #1176)
 * and the shared vital floors. Each is a rule the charter or engine API states and nothing else checked.
 */
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { ROOT, collectSourceFiles, maskSource, toRepoPath } = require("./import-graph.js");

const sources = (...directories) => directories.flatMap((directory) => collectSourceFiles(join(ROOT, directory)))
  .map((file) => ({ path: toRepoPath(file), code: maskSource(readFileSync(file, "utf8"), { strings: false }) }));

// "Tools and models are adapters, never kernel features" (charter -> Harness Session).
const VENDORS = /\b(?:anthropic|openai|claude|gemini|groq|mistral|gpt-?\d)\b/i;
/** `ollama` predates the harness as the name of an adapter slot; each file is known and no new one may join. */
const OLLAMA_SLOT = [
  "packages/runtime/src/commands/kernel/helpers.js",
  "packages/runtime/src/personas/actor/controller.js",
  "packages/runtime/src/personas/annotator/llm-trace.js",
  "packages/runtime/src/ports/effects.js",
  "packages/runtime/src/runner/runtime-fsm.mjs",
];

test("the runtime and core name no model vendor: which model answers is the adapter's business", () => {
  const files = sources("packages/runtime/src", "packages/core-ts/src");
  assert.deepEqual(files.filter(({ code }) => VENDORS.test(code)).map(({ path }) => path), []);
  assert.deepEqual(files.filter(({ code }) => /\bollama\b/i.test(code)).map(({ path }) => path).sort(), OLLAMA_SLOT);
  assert.ok(VENDORS.test('model: "claude-x"') && VENDORS.test("new OpenAI()"));
});

test("every message the runtime builds is in the catalogue, so a game can word or translate it", async () => {
  const { DEFAULT_MESSAGES } = await import("../../packages/runtime/src/controls/message-catalogue.js");
  const ids = new Set();
  const prefixes = new Set();
  for (const { code } of sources("packages/runtime/src")) {
    for (const [, id] of code.matchAll(/\bmsg\(\s*["']([^"']+)["']/g)) ids.add(id);
    for (const [, prefix] of code.matchAll(/\bmsg\(\s*`([^`$]+)\$\{/g)) prefixes.add(prefix);
    for (const [, a, b] of code.matchAll(/\bmsg\([^"'`()]*\?\s*"([^"]+)"\s*:\s*"([^"]+)"/g)) { ids.add(a); ids.add(b); }
  }
  assert.ok(ids.size > 40, `only ${ids.size} message ids read: the pattern no longer matches the code`);
  assert.deepEqual([...ids].filter((id) => !(id in DEFAULT_MESSAGES)), []);
  assert.deepEqual([...prefixes].filter((prefix) => !Object.keys(DEFAULT_MESSAGES).some((id) => id.startsWith(prefix))), []);
});

test("shared authoring floors and message templates are declared once", () => {
  const files = sources("packages");
  for (const [name, home] of [
    ["ACTOR_VIABILITY_FLOOR", "packages/runtime/src/contracts/domain-constants.js"],
    ["DEFAULT_MESSAGES", "packages/runtime/src/controls/message-catalogue.js"],
    ["REQUIRED_PERSONA_STAMPS", "packages/runtime/src/contracts/persona-stamps.js"],
  ]) {
    const declared = files.filter(({ code }) => new RegExp(`\\b(?:const|let|var)\\s+${name}\\s*=`).test(code)).map(({ path }) => path);
    assert.deepEqual(declared, [home], name);
  }
});
