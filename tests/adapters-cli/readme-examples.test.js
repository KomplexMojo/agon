// #1028: agents copy the CLI README's examples as printed, so each one that needs no network, model or
// file of the reader's own is run here. Commands in one code block run in order and share a folder.

const assert = require("node:assert/strict");
const { execFile } = require("node:child_process");
const { mkdtempSync, readFileSync, rmSync, symlinkSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join, resolve } = require("node:path");

const ROOT = resolve(__dirname, "../..");
const README = join(ROOT, "packages/adapters-cli/README.md");
const CLI = "node packages/adapters-cli/src/cli/agon.mjs";

// What the reader must supply: a file, folder or id of their own, a stored run or play session, a live service or a model.
const NEEDS = [/path\/to\//, /<[a-zA-Z][a-zA-Z -]*>/, /--from-run/, /play-session /, /scenarios\//, /https:\/\//, /--model (phi4|qwen)/, /\[options\]/];
const needsMore = (command) => NEEDS.some((need) => need.test(command))
  || (/bafy\.\.\./.test(command) && !command.includes("--fixture"));

/** The CLI commands of each code block, backslash lines joined; `agon …` is the same command by its installed name. */
function exampleBlocks(text) {
  const lines = text.split("\n");
  const blocks = [];
  let block = null;
  let pending = "";
  lines.forEach((raw, index) => {
    const line = raw.trim();
    if (line.startsWith("```")) {
      if (block) { if (block.length > 0) blocks.push(block); block = null; } else block = [];
      pending = "";
      return;
    }
    if (!block) return;
    pending += (pending ? line : line.replace(/^agon(\.mjs)? /, `${CLI} `)).replace(/\\$/, " ");
    if (line.endsWith("\\")) return;
    if (pending.startsWith(CLI)) block.push({ line: index + 1, command: pending });
    pending = "";
  });
  return blocks;
}

function run(command, cwd) {
  return new Promise((done) => {
    execFile("bash", ["-c", command], { cwd, env: { ...process.env, HOME: cwd }, encoding: "utf8", maxBuffer: 1 << 26 }, (error, stdout, stderr) => {
      done(error ? `${stderr}${stdout}`.trim().slice(0, 400) || String(error) : null);
    });
  });
}

test("every offline example in the CLI README runs as printed (#1028)", async () => {
  const blocks = exampleBlocks(readFileSync(README, "utf8"))
    .map((block) => block.filter(({ command }) => !needsMore(command)))
    .filter((block) => block.length > 0);
  assert.ok(blocks.flat().length >= 65, `only ${blocks.flat().length} examples found`);
  const failures = [];
  const worker = async () => {
    for (let block = blocks.shift(); block; block = blocks.shift()) {
      // The repository's files under the paths the examples name; what they write stays in the folder.
      const cwd = mkdtempSync(join(tmpdir(), "agon-readme-"));
      try {
        ["packages", "tests"].forEach((name) => symlinkSync(join(ROOT, name), join(cwd, name)));
        for (const { line, command } of block) {
          const failure = await run(command, cwd);
          if (failure) failures.push(`README.md:${line} ${command.slice(CLI.length, CLI.length + 90)}\n  ${failure}`);
        }
      } finally {
        rmSync(cwd, { recursive: true, force: true });
      }
    }
  };
  await Promise.all([worker(), worker()]);
  assert.deepEqual(failures, []);
}, 180_000);

// ## TODO: Test Permutations
// - an example with a trailing comment or a redirect still runs
// - the examples in packages/adapters-cli/src/mcp/README.md
