// #822: a name two entry points both export has one home; the other is a deprecated alias, listed in
// docs/engine-api.md. A new shared name fails here until its home is chosen.
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");

const ROOT = resolve(__dirname, "../..");
// `/authoring/browser` is left out: it is a subset of `/authoring` by design (#846).
const ENTRIES = ["client", "authoring", "skin", "vocabulary", "terminal", "harness"];

/** The table's rows as `name -> { home, alias }`. */
function documentedHomes() {
  const doc = readFileSync(resolve(ROOT, "docs/engine-api.md"), "utf8");
  const section = doc.split("### One home per name")[1].split("\n## ")[0];
  const homes = new Map();
  for (const [, home, alias, names] of section.matchAll(/^\| `\/([a-z]+)` \| `\/([a-z]+)` \| (.+) \|$/gm)) {
    for (const [, name] of names.replace(/\(.*?\) *$/, "").matchAll(/`(\w+)`/g)) {
      assert.ok(!homes.has(name), `${name} is listed twice`);
      homes.set(name, { home, alias });
    }
  }
  return homes;
}

test("every name shared by two entries has one documented home, and is the same value in both", async () => {
  const surfaces = {};
  for (const entry of ENTRIES) surfaces[entry] = await import(resolve(ROOT, `packages/engine/src/${entry}.js`));
  const homes = documentedHomes();
  const shared = new Map();
  for (const entry of ENTRIES) for (const name of Object.keys(surfaces[entry])) shared.set(name, [...(shared.get(name) ?? []), entry]);
  for (const [name, entries] of shared) if (entries.length < 2) shared.delete(name);

  assert.deepEqual([...homes.keys()].sort(), [...shared.keys()].sort(), "the table and the entries disagree on which names are shared");
  for (const [name, { home, alias }] of homes) {
    assert.deepEqual([home, alias].sort(), [...shared.get(name)].sort(), `${name}: the table names the wrong entries`);
    assert.equal(surfaces[alias][name], surfaces[home][name], `${name}: the alias is not the same value as its home`);
  }
});

test("traitKinds is the same list as affinityTraitKinds, its home name", async () => {
  const { traitKinds } = await import(resolve(ROOT, "packages/engine/src/authoring.js"));
  const { affinityTraitKinds } = await import(resolve(ROOT, "packages/engine/src/client.js"));
  assert.deepEqual(traitKinds(), affinityTraitKinds());
});

// ## TODO: Test Permutations
// - a name on three entries fails until the table can say which two are aliases
