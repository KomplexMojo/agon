/**
 * The dependency map of the whole workspace, stated as an allowlist (charter -> "Dependency Direction").
 *
 * The older guards each forbid one edge, so an edge nobody thought of passed: `adapters-cli` imported
 * `ui-ascii` through a dynamic `import()`, which the charter forbids by name ("Terminal UI"), and
 * nothing failed. Here every edge must be listed: a package on another package, a package on an npm
 * module, and one directory of the runtime on another where the direction matters.
 *
 * Imports are read by `import-graph.js`: static, re-export, `require("…")` and dynamic `import("…")`.
 * The self-tests at the bottom prove each rule fires.
 */
const assert = require("node:assert/strict");
const { existsSync, readFileSync, readdirSync } = require("node:fs");
const { join, resolve } = require("node:path");
const { ROOT, collectSourceFiles, importSpecifiers, isInside, maskSource, resolveImportTarget, toRepoPath } = require("./import-graph.js");

const PACKAGES = join(ROOT, "packages");
const PERSONAS = ["orchestrator", "director", "configurator", "allocator", "actor", "moderator", "annotator"];

/** What each package may import: other packages, `node:` built-ins, npm modules, and repo files outside packages/. */
const PACKAGE_RULES = {
  "core-ts": { packages: [], node: false, npm: [] },
  runtime: { packages: ["core-ts"], node: false, npm: ["jsonrepair"] },
  "adapters-web": { packages: ["runtime"], node: false, npm: ["z3-solver"] },
  "adapters-cli": {
    packages: ["runtime"], node: true, npm: ["@anthropic-ai/sdk", "@modelcontextprotocol/sdk", "z3-solver"],
    // The agon_test_* tools are for this repository's own tests and read its recipe list.
    files: ["scripts/testing/recipe-catalog.mjs"],
  },
  "adapters-test": { packages: ["runtime"], node: true, npm: [] },
  // Its own program: adapters launch it, and nothing but the published bundle imports it.
  "ui-ascii": { packages: ["runtime"], node: true, npm: [] },
  // The published bundle's entries: re-exports only, so it may name every outer package, never core-ts.
  engine: { packages: ["runtime", "adapters-cli", "adapters-web", "ui-ascii"], node: false, npm: [] },
};

/** Runtime directories that must stay below the rest, and what each may import inside runtime. */
const RUNTIME_LAYERS = {
  contracts: [],
  ports: ["contracts"],
  personas: ["contracts"],
};
/** Persona code that reads a render module: known, tracked, and exact (an unused row fails). */
const RUNTIME_LAYER_EXCEPTIONS = {
  "packages/runtime/src/personas/actor/proposal-helpers.js -> packages/runtime/src/render/visualization-snapshot.js":
    "the terrain characters of a level's tile rows are declared with the drawing code",
  "packages/runtime/src/personas/configurator/guidance-level-builder.js -> packages/runtime/src/render/affinity-palette.js":
    "the Configurator paints its guidance preview (framework-game-boundary.json skinConsumers, #741)",
};

/** Import cycles that exist today: exact, and only allowed to go. */
const KNOWN_CYCLES = [
  // Actor state and the rules that read it, in core.
  ["rules/actor-affinity.ts", "rules/actor-cast.ts", "rules/actor-receiver.ts", "rules/actor-upkeep.ts",
    "state/actor-holdings.ts", "state/actor-inventory.ts", "state/actor-registry.ts"].map((file) => `packages/core-ts/src/${file}`),
  ["packages/runtime/src/controls/message-catalogue.js", "packages/runtime/src/controls/messages.js"],
];

/** `import(expression)`: the graph cannot read its target, so each site is listed with why it is safe. */
const COMPUTED_IMPORTS = {
  "packages/adapters-cli/src/cli/agon-persona.mjs": "loads a persona by name; its table is checked below",
};

function packageOf(repoPath) {
  const [top, name] = repoPath.split("/");
  return top === "packages" ? name : null;
}

const npmName = (specifier) => specifier.split("/").slice(0, specifier.startsWith("@") ? 2 : 1).join("/");

/** Where one import goes: { package } | { node } | { npm } | { file } | { unresolved }. */
function destination(file, specifier) {
  if (specifier.startsWith("node:")) return { node: specifier };
  if (specifier.startsWith("@agon-engine/")) return { package: specifier.split("/")[1], path: specifier };
  if (!specifier.startsWith(".")) return { npm: npmName(specifier) };
  // An npm module may be imported by its path, so that a browser can load it unbundled.
  const inModules = specifier.match(/node_modules\/(.+)$/);
  if (inModules) return { npm: npmName(inModules[1]) };
  const target = resolveImportTarget(file, specifier);
  if (!target) return { unresolved: specifier };
  const path = toRepoPath(target);
  const name = packageOf(path);
  return name ? { package: name, path } : { file: path };
}

/** The rule one import breaks, or null. */
function packageViolation(from, to, rules = PACKAGE_RULES) {
  const rule = rules[from];
  if (!rule) return `package ${from} has no row in PACKAGE_RULES`;
  if (to.unresolved) return "does not resolve";
  if (to.node) return rule.node ? null : `${from} may not use Node built-ins`;
  if (to.npm) return rule.npm.includes(to.npm) ? null : `${from} may not depend on ${to.npm}`;
  if (to.file) return rule.files?.includes(to.file) ? null : `${from} may not import files outside packages/`;
  return to.package === from || rule.packages.includes(to.package) ? null : `${from} may not import ${to.package}`;
}

function layerViolation(fromPath, toPath) {
  const layer = (path) => path.match(/^packages\/runtime\/src\/([^/]+)\//)?.[1];
  const from = layer(fromPath);
  const to = layer(toPath);
  if (!from || !to || from === to || !RUNTIME_LAYERS[from]) return null;
  return RUNTIME_LAYERS[from].includes(to) ? null : `runtime/${from} may not import runtime/${to}`;
}

/** Strongly connected groups of more than one file, each sorted. */
function findCycles(graph) {
  let count = 0;
  const index = new Map(); const low = new Map(); const stack = []; const cycles = [];
  const visit = (node) => {
    index.set(node, count); low.set(node, count); count += 1; stack.push(node);
    for (const next of graph.get(node) ?? []) {
      if (!index.has(next)) { visit(next); low.set(node, Math.min(low.get(node), low.get(next))); }
      else if (stack.includes(next)) low.set(node, Math.min(low.get(node), index.get(next)));
    }
    if (low.get(node) !== index.get(node)) return;
    const group = stack.splice(stack.indexOf(node));
    if (group.length > 1) cycles.push(group.sort());
  };
  for (const node of graph.keys()) if (!index.has(node)) visit(node);
  return cycles.sort((a, b) => (a[0] < b[0] ? -1 : 1));
}

const packageNames = readdirSync(PACKAGES, { withFileTypes: true })
  .filter((entry) => entry.isDirectory() && existsSync(join(PACKAGES, entry.name, "src"))).map((entry) => entry.name);
const edges = packageNames.flatMap((name) => collectSourceFiles(join(PACKAGES, name, "src")).sort()
  .flatMap((file) => importSpecifiers(readFileSync(file, "utf8"))
    .map((specifier) => ({ from: toRepoPath(file), name, specifier, to: destination(file, specifier) }))));

test("the scan sees every package", () => {
  assert.deepEqual([...packageNames].sort(), Object.keys(PACKAGE_RULES).sort(),
    "a new package needs a row in PACKAGE_RULES: say what it may import");
  for (const name of packageNames) if (name !== "adapters-test") assert.ok(edges.some((edge) => edge.name === name), `${name}: no imports read`);
});

test("every import between packages, to npm and to Node is one its package may make", () => {
  const violations = edges.map((edge) => [edge, packageViolation(edge.name, edge.to)]).filter(([, rule]) => rule)
    .map(([edge, rule]) => `${edge.from} -> ${edge.specifier}: ${rule}`);
  assert.deepEqual(violations, []);
});

test("PACKAGE_RULES allows nothing that is unused, apart from room to read runtime contracts", () => {
  const unused = [];
  for (const [name, rule] of Object.entries(PACKAGE_RULES)) {
    const used = edges.filter((edge) => edge.name === name).map((edge) => edge.to);
    for (const other of rule.packages) {
      if (name === "adapters-test" && other === "runtime") continue; // doubles may read contracts; none does today
      if (!used.some((to) => to.package === other)) unused.push(`${name} -> ${other}`);
    }
    for (const file of rule.files ?? []) if (!used.some((to) => to.file === file)) unused.push(`${name} -> ${file}`);
    // adapters-web names z3-solver in its package file and loads it from the page.
    for (const npm of rule.npm) if (name !== "adapters-web" && !used.some((to) => to.npm === npm)) unused.push(`${name} -> ${npm}`);
  }
  assert.deepEqual(unused, []);
});

test("runtime contracts, ports and personas import only the layers below them", () => {
  const found = new Set(edges.filter((edge) => edge.name === "runtime" && edge.to.path && layerViolation(edge.from, edge.to.path))
    .map((edge) => `${edge.from} -> ${edge.to.path}`));
  const known = Object.keys(RUNTIME_LAYER_EXCEPTIONS);
  assert.deepEqual([...found].filter((edge) => !known.includes(edge)), [], "a layer imports upward");
  assert.deepEqual(known.filter((edge) => !found.has(edge)), [], "this exception is gone from the code: delete its row");
});

test("no import cycles beyond the known ones", () => {
  const graph = new Map();
  for (const { from, to } of edges) {
    if (!graph.has(from)) graph.set(from, new Set());
    if (to.path && to.path !== from) graph.get(from).add(to.path);
  }
  assert.deepEqual(findCycles(graph), KNOWN_CYCLES);
});

test("an import the graph cannot read is listed, and the persona table names public barrels only", () => {
  const sites = packageNames.flatMap((name) => collectSourceFiles(join(PACKAGES, name, "src")))
    .filter((file) => /\bimport\s*\(\s*[^"'`\s)]/.test(maskSource(readFileSync(file, "utf8"), { strings: false })
      // Code inside a template literal is text this package writes out, not an import it makes.
      .replace(/`[^`]*`/g, "``")))
    .map(toRepoPath).sort();
  assert.deepEqual(sites, Object.keys(COMPUTED_IMPORTS).sort());
  const table = readFileSync(join(PACKAGES, "adapters-cli/src/cli/agon-persona.mjs"), "utf8")
    .match(/PERSONA_MODULES = Object\.freeze\(\{([\s\S]*?)\}\)/)[1];
  assert.deepEqual([...table.matchAll(/personas\/(\w+)\/([\w.-]+)`/g)].map((match) => `${match[1]}/${match[2]}`).sort(),
    PERSONAS.map((persona) => `${persona}/persona.js`).sort());
});

// ── The guard guarded: each rule must fire on the thing it forbids ───────────

test("import-graph reads every form of import", () => {
  const source = [
    'import a from "./a.js";', "import {", "  b,", '} from "./b.js";', 'import "./c.js";', 'export * from "./d.js";',
    'const e = await import("./e.js");', 'const f = require("./f.js");', 'import type { G } from "./g.ts";',
    '// import x from "./comment.js";', '/* require("./block.js") */',
  ].join("\n");
  assert.deepEqual(importSpecifiers(source).sort(), ["./a.js", "./b.js", "./c.js", "./d.js", "./e.js", "./f.js", "./g.ts"]);
});

test.each([
  ["core-ts", "runtime"], ["core-ts", "adapters-cli"], ["runtime", "adapters-cli"], ["runtime", "ui-ascii"], ["runtime", "engine"],
  ["adapters-cli", "ui-ascii"], ["adapters-cli", "core-ts"], ["adapters-cli", "adapters-web"], ["adapters-web", "core-ts"],
  ["adapters-test", "adapters-cli"], ["ui-ascii", "core-ts"], ["ui-ascii", "adapters-cli"], ["engine", "core-ts"],
])("%s may not import %s", (from, to) => {
  assert.ok(packageViolation(from, { package: to }));
});

test("the other package rules fire", () => {
  assert.ok(packageViolation("core-ts", { node: "node:fs" }));
  assert.ok(packageViolation("runtime", { node: "node:crypto" }));
  assert.ok(packageViolation("runtime", { npm: "@anthropic-ai/sdk" }));
  assert.ok(packageViolation("runtime", { file: "tests/helpers/x.js" }));
  assert.ok(packageViolation("runtime", { unresolved: "./gone.js" }));
  assert.ok(packageViolation("a-new-package", { package: "runtime" }));
  assert.equal(packageViolation("runtime", { package: "core-ts" }), null);
});

test("a dynamic import of another package is seen as that package", () => {
  const file = resolve(PACKAGES, "adapters-cli/src/cli/commands/play.mjs");
  const [specifier] = importSpecifiers('const { x } = await import("../../../../ui-ascii/src/keymap.js");');
  assert.equal(destination(file, specifier).package, "ui-ascii");
  assert.ok(isInside(file, PACKAGES));
});

test("the layer and cycle rules fire", () => {
  const at = (path) => `packages/runtime/src/${path}`;
  assert.ok(layerViolation(at("contracts/a.js"), at("personas/_shared/b.js")));
  assert.ok(layerViolation(at("ports/a.js"), at("commands/b.js")));
  assert.ok(layerViolation(at("personas/actor/a.js"), at("runner/b.js")));
  assert.equal(layerViolation(at("personas/actor/a.js"), at("contracts/b.js")), null);
  assert.equal(layerViolation(at("runner/a.js"), at("personas/actor/persona.js")), null);
  assert.deepEqual(findCycles(new Map([["a", new Set(["b"])], ["b", new Set(["c"])], ["c", new Set(["a"])], ["d", new Set(["a"])]])), [["a", "b", "c"]]);
  assert.deepEqual(findCycles(new Map([["a", new Set(["b"])], ["b", new Set()]])), []);
});

// ## TODO: Test Permutations
// - a type-only import across packages is judged like any other.
// - `export { x } from` over several lines crosses a package.
