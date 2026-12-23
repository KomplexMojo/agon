// #822: the published engine carries type declarations, read from the source and its JSDoc. Checked as
// a game sees them: through the package's own `exports`, in a strict TypeScript program.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";
import { engineExports, libraryModules } from "../../scripts/build/engine-bundle.mjs";
import { buildEngineTypes } from "../../scripts/build/engine-types.mjs";

const root = path.resolve(import.meta.dirname, "../..");
const ENTRIES = ["client", "authoring", "authoring/browser", "skin", "vocabulary", "terminal", "harness"];

/** What a game writes: right calls compile, and each marked line must be refused. */
const CONSUMER = `
import { createPlaySession, createGameController, buildBoardFrame, windowSizeForViewport, playWindowBounds, rejectionMessage } from "@agon-engine/engine/client";
import { authorLevel } from "@agon-engine/engine/authoring/browser";
import { loadPlaytestScenarios, scenarioArgs, createArgs } from "@agon-engine/engine/authoring";
import { createGame, renderScreen } from "@agon-engine/engine/terminal";
import { validateResourceBundleDressing } from "@agon-engine/engine/skin";
import { createCharacterSheet } from "@agon-engine/engine/authoring";
import { createHarnessSession, createRecordedHarnessProvider, resolveCapabilityProfile } from "@agon-engine/engine/harness";
import { GAME_VITAL_KEYS } from "@agon-engine/engine/vocabulary";
import { createPlaySession as byPath } from "@agon-engine/engine/runtime/render/client-surface.js";

export async function play(simConfig: object, initialState: object) {
  // adapters and hibernationRadius have no JSDoc line and no default; they are still options.
  const session = await createPlaySession({ simConfig, initialState, fog: true, adapters: {}, hibernationRadius: 8 });
  session.view();
  const same: typeof createPlaySession = byPath;
  return { session, same };
}
export const kinds: readonly string[] = GAME_VITAL_KEYS;
export const uses = [createGameController, windowSizeForViewport];

// Defaults of null, [] and {} do not say what else is taken.
playWindowBounds({ width: 20, height: 20, windowSize: 11, center: { x: 1, y: 1 } });
createRecordedHarnessProvider({ replies: [{ content: "{}" }] });
createPlaySession({ simConfig: {}, initialState: {}, fogMemory: "structure" });
// Arguments the code leaves out.
const [scenario] = loadPlaytestScenarios().scenarios;
export const args = [...scenarioArgs(scenario, 1), ...createArgs(scenario, 1, "2026-01-01T00:00:00.000Z")];
export const words: string = rejectionMessage("BlockedByWall");
validateResourceBundleDressing({});
// Results can be read, and are not frozen at their first value.
export async function read() {
  const built = await authorLevel([...args]);
  const frame = buildBoardFrame({ view: {} });
  const game = await createGame({ levels: [{ name: "one", simConfig: built.buildResult.simConfig, initialState: {} }], fog: true });
  const tools: boolean = resolveCapabilityProfile({}).nativeTools;
  return [frame.cells[0][0].glyph, frame.entities[0].id, game.screen({ color: "256" }), game.toggleSlotAffinity("a", "b"), tools];
}
renderScreen({ view: {}, levelName: "one", color: "256", windowSize: 11 });
// A union keeps what it knows: done is a name or null, not anything.
type Done = ReturnType<ReturnType<typeof createCharacterSheet>["apply"]> extends { done: infer D } ? D : never;
export const done: 0 extends 1 & Done ? "any" : "known" = "known";
// @ts-expect-error a function none of whose options is described still names them
createHarnessSession({ autor: 1 });
// @ts-expect-error a game's options are the controller's
createGame({ levles: [], fog: "yes" });

// @ts-expect-error fog is a boolean
createPlaySession({ simConfig: {}, initialState: {}, fog: "yes" });
// @ts-expect-error there is no such option
createPlaySession({ simConfig: {}, initialState: {}, fogg: true });
// @ts-expect-error there is no such export
import { createPlaySesion } from "@agon-engine/engine/client";
`;

let game;
let program;
beforeAll(() => {
  game = mkdtempSync(path.join(tmpdir(), "agon-engine-types-"));
  const installed = path.join(game, "node_modules/@agon-engine/engine");
  mkdirSync(installed, { recursive: true });
  copyFileSync(path.join(root, "packages/engine/package.json"), path.join(installed, "package.json"));
  buildEngineTypes({ outDir: path.join(installed, "dist"), modules: libraryModules() });
  writeFileSync(path.join(game, "package.json"), '{ "type": "module" }');
  writeFileSync(path.join(game, "game.ts"), CONSUMER);
  writeFileSync(path.join(game, "entries.ts"), ENTRIES.map((entry, index) => `export * as entry${index} from "@agon-engine/engine/${entry}";`).join("\n"));
  program = ts.createProgram([path.join(game, "game.ts"), path.join(game, "entries.ts")], {
    module: ts.ModuleKind.NodeNext, moduleResolution: ts.ModuleResolutionKind.NodeNext, target: ts.ScriptTarget.ES2022,
    strict: true, noEmit: true, skipLibCheck: false, types: ["node"], typeRoots: [path.join(root, "node_modules/@types")],
  });
}, 120000);
afterAll(() => rmSync(game, { recursive: true, force: true }));

describe("engine types", () => {
  it("every module a game can import has declarations beside it", () => {
    const modules = Object.values(engineExports()).filter((target) => target.endsWith(".js"));
    expect(modules.length).toBe(Object.keys(libraryModules()).length);
    for (const target of modules) {
      expect(existsSync(path.join(game, "node_modules/@agon-engine/engine", target.replace(/\.js$/, ".d.ts"))), target).toBe(true);
    }
  });

  // skipLibCheck is off, so this also refuses a declaration that misses one of its own function's options.
  it("a strict game compiles, its mistakes do not, and the declarations hold on their own", () => {
    const problems = ts.getPreEmitDiagnostics(program).map((diagnostic) => (
      `${path.relative(game, diagnostic.file?.fileName ?? "")}: ${ts.flattenDiagnosticMessageText(diagnostic.messageText, " ")}`));
    expect(problems).toEqual([]);
  });

  it("each named entry's types name everything the module exports", async () => {
    const checker = program.getTypeChecker();
    const entries = checker.getExportsOfModule(checker.getSymbolAtLocation(program.getSourceFile(path.join(game, "entries.ts"))));
    for (const [index, entry] of ENTRIES.entries()) {
      const namespace = checker.getAliasedSymbol(entries.find((symbol) => symbol.name === `entry${index}`));
      const typed = new Set(checker.getExportsOfModule(namespace).map((symbol) => symbol.name));
      const actual = Object.keys(await import(pathToFileURL(path.join(root, `packages/engine/src/${entry}.js`)).href));
      expect(actual.filter((name) => !typed.has(name)), entry).toEqual([]);
      expect(actual.length, entry).toBeGreaterThan(0);
    }
  });
});

// ## TODO: Test Permutations
// - a function that passes on `...options` accepts an option it does not name
// - no declaration under dist/types is left unreached by an entry
