// The published engine bundle (@agon-engine/engine) must cover exactly the public API and
// load as plain Node ESM with no TypeScript stripping (Node never strips types in node_modules).
import { describe, it, expect } from "vitest";
import { readFileSync, mkdirSync, mkdtempSync, existsSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { execFileSync, spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { buildEngine, engineExports } from "../../scripts/build/engine-bundle.mjs";

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../..");
const pkg = JSON.parse(readFileSync(path.join(root, "packages/engine/package.json"), "utf8"));

describe("engine bundle", () => {
  it("package.json exports equal the apiSurface-derived map (run build:engine -- --write-exports)", () => {
    expect(pkg.exports).toEqual(engineExports());
  });

  it("builds and every export loads without TypeScript source", async () => {
    const outDir = path.join(mkdtempSync(path.join(tmpdir(), "agon-engine-")), "dist");
    await buildEngine({ outDir });
    for (const target of Object.values(engineExports())) {
      if (target === "./package.json") continue;
      const file = path.join(outDir, target.replace("./dist/", ""));
      expect(existsSync(file), file).toBe(true);
      if (!/\.m?js$/.test(file)) continue; // data files are not modules
      const mod = await import(pathToFileURL(file).href);
      expect(Object.keys(mod).length, target).toBeGreaterThan(0);
    }
  }, 60000);

  // #822: the package installs an `agon` command and says how to use the entries.
  it("the agon bin is a built executable with a shebang, and the README names every entry", async () => {
    expect(pkg.bin).toEqual({ agon: "./dist/adapters-cli/cli/agon.mjs" });
    expect(Object.values(engineExports())).toContain(pkg.bin.agon);
    const outDir = path.join(mkdtempSync(path.join(tmpdir(), "agon-engine-")), "dist");
    await buildEngine({ outDir });
    expect(readFileSync(path.join(outDir, pkg.bin.agon.replace("./dist/", "")), "utf8").startsWith("#!/usr/bin/env node\n")).toBe(true);
    const readme = readFileSync(path.join(root, "packages/engine/README.md"), "utf8");
    for (const key of Object.keys(pkg.exports).filter((k) => /^\.\/[a-z]+(\/browser)?$/.test(k))) {
      expect(readme, key).toContain(`@agon-engine/engine/${key.slice(2)}`);
    }
  }, 60000);

  // #988: npm installs a command as a symlink, and the built command then did nothing and exited 0.
  it("each built executable runs through a symlink, once, with one shebang line", async () => {
    const outDir = path.join(mkdtempSync(path.join(tmpdir(), "agon-engine-")), "dist");
    await buildEngine({ outDir });
    const bin = mkdtempSync(path.join(tmpdir(), "agon-engine-bin-"));
    const runLinked = (built, args) => {
      const file = path.join(outDir, built);
      expect(readFileSync(file, "utf8").match(/^#!.*$/gm), built).toEqual(["#!/usr/bin/env node"]);
      const link = path.join(bin, path.basename(built, ".mjs"));
      symlinkSync(file, link);
      return spawnSync(process.execPath, [link, ...args], { encoding: "utf8" });
    };
    const agon = runLinked("adapters-cli/cli/agon.mjs", ["--help"]);
    expect(agon.status, agon.stderr).toBe(0);
    expect(agon.stdout.match(/^Usage:/gm)).toHaveLength(1);
    const kept = spawnSync(process.execPath, ["--preserve-symlinks-main", path.join(bin, "agon"), "--help"], { encoding: "utf8" });
    expect(kept.stdout).toMatch(/^Usage:/);
    // The character screen once started the terminal client as well, which refused its options.
    const character = runLinked("ui-ascii/character-cli.mjs", ["--spec", "count=1;id=hero;affinity=fire", "--keys", "d", "--json"]);
    expect(character.status, character.stderr).toBe(0);
    expect(character.stderr).toBe("");
    expect(JSON.parse(character.stdout).ok).toBe(true);
  }, 60000);

  it("the playtest module finds its data file and a working agon command line (#796)", async () => {
    const outDir = path.join(mkdtempSync(path.join(tmpdir(), "agon-engine-")), "dist");
    await buildEngine({ outDir });
    const mod = await import(pathToFileURL(path.join(outDir, "adapters-cli/cli/playtest-scenarios.js")).href);
    expect(existsSync(mod.AGON_CLI), mod.AGON_CLI).toBe(true);
    expect(mod.loadPlaytestScenarios().scenarios.length).toBeGreaterThan(0);
    const work = mkdtempSync(path.join(tmpdir(), "agon-engine-run-"));
    const out = execFileSync(process.execPath, [mod.AGON_CLI, "create", "--room", "size=small;count=1", "--delver", "count=1;affinity=fire;motivation=attacking", "--warden", "count=1;affinity=dark;motivation=defending", "--out-dir", work], { encoding: "utf8" });
    expect(out.match(/"command":"create"/g)).toHaveLength(1); // the command ran once, not twice
    expect(JSON.parse(out).ok).toBe(true);
  }, 60000);

  // #994: `agon play` starts the terminal client as a program of its own, which the package lacked.
  it("the built agon plays a level it created, and a bundled one", async () => {
    const outDir = path.join(mkdtempSync(path.join(tmpdir(), "agon-engine-")), "dist");
    await buildEngine({ outDir });
    const work = path.join(mkdtempSync(path.join(tmpdir(), "agon-engine-play-")), "level");
    const agon = (...args) => execFileSync(process.execPath, [path.join(outDir, "adapters-cli/cli/agon.mjs"), ...args], { encoding: "utf8" });
    agon("create", "--room", "size=medium;count=1", "--delver", "count=1;id=hero;motivation=user_controlled;affinity=fire",
      "--budget-tokens", "20000", "--seed", "1", "--out-dir", work);
    expect(agon("play", "--dir", work, "--keys", ".")).toContain("Find the exit");
    const run = path.join(path.dirname(work), "run");
    agon("run", "--sim-config", path.join(work, "sim-config.json"), "--initial-state", path.join(work, "initial-state.json"), "--ticks", "1", "--out-dir", run);
    expect(agon("play", "--dir", run, "--watch", "--keys", "l")).toContain("Agon run"); // how `agon tick` draws a run too
    expect(agon("play", "--level", "first-steps", "--keys", ".")).toContain("first-steps");
    expect(Object.values(engineExports())).not.toContain("./dist/ui-ascii/cli.mjs"); // started by agon, never imported
  }, 60000);

  // The optional-peer shim once imported itself instead of the installed package, so the published
  // `agon create` refused every level that needs the solver ("z3-solver is not installed") and the
  // game's deploy failed. `node_modules/z3-solver` is linked beside the build, so it resolves as it does
  // for a game. Built outside the repo: the source guards scan packages/ in parallel (#967).
  it("the built agon command line reaches an installed z3-solver (optional peer)", async () => {
    const app = mkdtempSync(path.join(tmpdir(), "agon-engine-app-"));
    const outDir = path.join(app, "dist");
    try {
      mkdirSync(path.join(app, "node_modules"));
      symlinkSync(realpathSync(path.join(root, "packages/engine/node_modules/z3-solver")), path.join(app, "node_modules/z3-solver"));
      await buildEngine({ outDir });
      const work = mkdtempSync(path.join(tmpdir(), "agon-engine-peer-"));
      const cli = path.join(outDir, "adapters-cli/cli/agon.mjs");
      const args = ["create", "--seed", "1", "--budget-tokens", "5000", "--room", "size=medium;count=3",
        "--delver", "count=1;affinity=earth;motivation=attacking",
        "--hazard", "affinity=wind;expression=emit;stacks=2;intensity=2;proximityRadius=1;mana=regen:40:40:6",
        "--tactic", "minefield;hazards=3", "--out-dir", work];
      let out;
      try { out = execFileSync(process.execPath, [cli, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }); }
      catch (error) { out = `${error.stdout}${error.stderr}`; }
      expect(out).not.toMatch(/is not installed|placement_constraints_need_solver/);
      expect(JSON.parse(out.trim().split("\n").at(-1)).ok).toBe(true);
    } finally {
      rmSync(app, { recursive: true, force: true });
    }
  }, 90000);
});
