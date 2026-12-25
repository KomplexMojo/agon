/**
 * A document that names a file which is not there sends its reader nowhere, and it is the first sign
 * that the rest of the page is out of date. Every relative link, and every repository path written out
 * in the living documents, must exist. History, design records and the changelog describe the past.
 */
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { existsSync, readFileSync } = require("node:fs");
const { dirname, join, normalize, resolve } = require("node:path");

const ROOT = resolve(__dirname, "../..");
const PAST = /^(?:docs\/history\/|docs\/design\/|CHANGELOG\.md$|\.claude\/(?!skills\/(?:persona|architecture|agon|agentic|structured)-)|\.cursor\/|\.agents\/|local-codex\/|tests\/fixtures\/)/;
const REPO_PATH = /(?<![\w./*<{-])((?:packages|tests|docs|scripts|examples|\.github|\.githooks)\/[\w./-]*\w)(?![\w./-]*[\w*<{])/g;
/** Named on purpose though absent, with the reason. */
const ABSENT = {
  "packages/engine/dist": "built by `pnpm run build:engine`, not committed",
  "docs/adr": "created with the first decision record (docs/agents/domain.md)",
  "packages/runtime/src/commands/card-authoring.js": "deleted (#754); the charter's line waits for its next signed-off edit",
  "scripts/game/playtest.sh": "lives in the private Primordial repository",
  "tests/adapters-cli/example-new-case.test.js": "the MCP README's example of a test to create",
  "scripts/benchmark-preflight.sh": "lives in the private agon-ops repository (#871)",
};

const documents = execFileSync("git", ["ls-files", "*.md"], { cwd: ROOT, encoding: "utf8" }).split("\n").filter((path) => path && !PAST.test(path));

/** The links and paths `text` names that `exists` does not know. */
function missingPaths(document, text, exists) {
  const missing = new Set();
  for (const [, target] of text.matchAll(/\]\(([^)#\s]+)(?:#[^)]*)?\)/g)) {
    if (!/^[a-z]+:/i.test(target) && !exists(normalize(join(dirname(document), target)))) missing.add(target);
  }
  for (const [, path] of text.matchAll(REPO_PATH)) {
    const plain = path.replace(/\.$/, "");
    if (!(plain in ABSENT) && !exists(plain)) missing.add(plain);
  }
  return [...missing];
}

test("the living documents name only files and links that exist", () => {
  assert.ok(documents.length > 25);
  const missing = documents.flatMap((document) => missingPaths(document, readFileSync(join(ROOT, document), "utf8"), (path) => existsSync(join(ROOT, path)))
    .map((path) => `${document}: ${path}`));
  assert.deepEqual(missing, []);
});

test("every README is in docs/readme-index.md", () => {
  const index = readFileSync(join(ROOT, "docs/readme-index.md"), "utf8");
  const readmes = execFileSync("git", ["ls-files", "*README.md"], { cwd: ROOT, encoding: "utf8" }).split("\n").filter(Boolean);
  assert.deepEqual(readmes.filter((path) => !index.includes(`\`${path}\``)), []);
});

test("a missing link and a missing path are both caught", () => {
  const exists = (path) => path === "docs/here.md";
  assert.deepEqual(missingPaths("docs/a.md", "[x](here.md) [y](gone.md) `docs/here.md` `packages/gone/x.js` https://x/y", exists), ["gone.md", "packages/gone/x.js"]);
});
