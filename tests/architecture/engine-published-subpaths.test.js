// #1233: a game imports the engine through its named entries and spawns its two command lines. No
// other subpath of the published package resolves: the file-path aliases are gone.
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");

const ROOT = resolve(__dirname, "../..");
const ENGINE = JSON.parse(readFileSync(resolve(ROOT, "packages/engine/package.json"), "utf8"));

const NAMED_ENTRIES = ["./authoring", "./authoring/browser", "./client", "./harness", "./skin", "./terminal", "./vocabulary"];
// Spawned with `node`, never imported. `character-cli.mjs` is how the game opens its character screen.
const COMMAND_LINES = ["./adapters-cli/cli/agon.mjs", "./ui-ascii/character-cli.mjs"];

test("the engine exports its named entries, its two command lines and package.json, and nothing else", () => {
  assert.deepEqual(Object.keys(ENGINE.exports).sort(), ["./package.json", ...NAMED_ENTRIES, ...COMMAND_LINES].sort());
});

// ## TODO: Test Permutations
// - an import of a removed subpath fails with ERR_PACKAGE_PATH_NOT_EXPORTED from an installed package
