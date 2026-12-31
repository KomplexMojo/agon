// #822, #1193: each public name is importable from one entry. The deprecated aliases are gone, so
// the table in docs/engine-api.md is empty; a name two entries export fails here.
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");

const ROOT = resolve(__dirname, "../..");
// `/authoring/browser` is left out: it is a subset of `/authoring` by design (#846).
const ENTRIES = ["client", "authoring", "skin", "vocabulary", "terminal", "harness"];

const entry = (name) => import(resolve(ROOT, `packages/engine/src/${name}.js`));

/** The rows of the alias table: `| home | alias | names |`. */
function aliasRows() {
  const doc = readFileSync(resolve(ROOT, "docs/engine-api.md"), "utf8");
  const section = doc.split("### One home per name")[1].split("\n## ")[0];
  assert.match(section, /^\| Home \| Deprecated alias on \| Names \|$/m, "the alias table is gone");
  return section.match(/^\| `\/.*$/gm) ?? [];
}

test("the alias table is empty and no name is exported by two entries", async () => {
  assert.deepEqual(aliasRows(), []);
  const homes = new Map();
  for (const name of ENTRIES) {
    for (const exported of Object.keys(await entry(name))) homes.set(exported, [...(homes.get(exported) ?? []), name]);
  }
  assert.deepEqual([...homes].filter(([, entries]) => entries.length > 1), []);
});

test("traitKinds is gone from /authoring: affinityTraitKinds on /client is the name", async () => {
  assert.equal((await entry("authoring")).traitKinds, undefined);
  assert.equal((await entry("client")).affinityTraitKinds().length > 0, true);
});

// ## TODO: Test Permutations
// - a name exported by three entries is reported with all three
