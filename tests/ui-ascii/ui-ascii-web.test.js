/**
 * The game in a browser tab (`--web`): a local server runs the same game controller
 * and shows the same screen as HTML. Keys go in as the terminal's key strings.
 */
const assert = require("node:assert/strict");

const { createGame } = require("../../packages/ui-ascii/src/game.js");
const { loadBundledLevels } = require("../../packages/ui-ascii/src/levels.js");
const { ansiToHtml, lanAddresses, startWebGame } = require("../../packages/ui-ascii/src/web.mjs");

async function serve(options) {
  const game = await createGame({ levels: loadBundledLevels(), showHelp: false });
  const server = await startWebGame(game, { port: 0, ...options });
  const base = `http://127.0.0.1:${server.address().port}`;
  const stop = () => new Promise((done) => { server.closeAllConnections(); server.close(done); });
  return { game, base, stop };
}

test("ANSI colour becomes inline styles and text is escaped", () => {
  assert.equal(ansiToHtml("\u001b[48;2;1;2;3m\u001b[38;2;4;5;6m<@>\u001b[0m."),
    '<span style="color:rgb(4,5,6);background:rgb(1,2,3)">&lt;@&gt;</span>.');
});

test("cells: true wraps every glyph so the phone board can fill square tiles", () => {
  assert.equal(ansiToHtml("\u001b[48;2;1;2;3m\u001b[38;2;4;5;6m..\u001b[0m?", { cells: true }),
    '<span style="color:rgb(4,5,6);background:rgb(1,2,3)">.</span>'
    + '<span style="color:rgb(4,5,6);background:rgb(1,2,3)">.</span><span>?</span>');
});

test("the page loads, a key plays a turn, and q does not end the game", async () => {
  const { game, base, stop } = await serve();
  try {
    const page = await (await fetch(`${base}/`)).text();
    assert.match(page, /<pre id="screen">/);
    const before = game.state().turns;
    const html = await (await fetch(`${base}/key`, { method: "POST", body: "." })).text();
    assert.equal(game.state().turns, before + 1);
    assert.match(html, /<span style=/, "the screen arrives in colour");
    await fetch(`${base}/key`, { method: "POST", body: "q" });
    assert.match(await (await fetch(`${base}/screen`)).text(), /Tick/);
    assert.equal((await fetch(`${base}/nowhere`)).status, 404);
  } finally {
    await stop();
  }
});

test("arrow keys arrive as the terminal's escape sequences", async () => {
  const { game, base, stop } = await serve();
  try {
    const before = game.state().turns;
    await fetch(`${base}/key`, { method: "POST", body: "\u001b[C" });
    assert.equal(game.state().turns, before + 1);
  } finally {
    await stop();
  }
});

test("the page sends shift+arrow as the terminal does, so it sprints (#1062)", async () => {
  const { runInNewContext } = require("node:vm");
  const { intentForKey } = require("../../packages/ui-ascii/src/keymap.js");
  const { base, stop } = await serve();
  try {
    const page = await (await fetch(`${base}/`)).text();
    const sent = [];
    let press;
    runInNewContext(/<script>([\s\S]*)<\/script>/.exec(page)[1], {
      window: {},
      document: { getElementById: () => ({}), querySelectorAll: () => [], addEventListener: (type, handler) => { press = handler; } },
      EventSource: class {},
      fetch: async (url, { body }) => { sent.push(body); return { text: async () => "" }; },
    });
    const keys = [["ArrowRight", false], ["ArrowRight", true], ["ArrowUp", true], ["Tab", true], ["D", true], ["Enter", false]];
    for (const [key, shiftKey] of keys) press({ key, shiftKey, preventDefault() {} });
    await vi.waitFor(() => assert.equal(sent.length, keys.length));
    const intents = sent.map(intentForKey);
    assert.deepEqual(intents.slice(0, 3), [
      { type: "move", direction: "east" }, { type: "move", direction: "east", sprint: true }, { type: "move", direction: "north", sprint: true }]);
    assert.deepEqual(sent.slice(3), ["\t", "D", "\r"]);
  } finally {
    await stop();
  }
});

test("--web --record keeps the played game in its file, key by key (#1062)", async () => {
  const { spawn } = require("node:child_process");
  const { mkdtempSync, readFileSync, rmSync } = require("node:fs");
  const { tmpdir } = require("node:os");
  const { join, resolve } = require("node:path");
  const dir = mkdtempSync(join(tmpdir(), "agon-web-record-"));
  const file = join(dir, "game.json");
  const child = spawn(process.execPath, [resolve(__dirname, "../../packages/ui-ascii/src/cli.mjs"), "--web", "--port", "0", "--record", file]);
  try {
    const port = await new Promise((found, failed) => {
      child.stdout.on("data", (text) => { const at = /localhost:(\d+)/.exec(text); if (at) found(at[1]); });
      child.on("exit", (code) => failed(new Error(`the server stopped (${code})`)));
    });
    const commands = () => JSON.parse(readFileSync(file, "utf8")).payload.commands;
    assert.equal(commands().length, 0);
    for (const turns of [1, 2]) {
      await fetch(`http://127.0.0.1:${port}/key`, { method: "POST", body: "." });
      assert.equal(commands().length, turns);
    }
  } finally {
    child.kill();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("--web refuses a --record path it cannot write before the game starts (#1062)", async () => {
  const { spawnSync } = require("node:child_process");
  const { resolve } = require("node:path");
  const result = spawnSync(process.execPath, [resolve(__dirname, "../../packages/ui-ascii/src/cli.mjs"), "--web", "--port", "0", "--record", resolve(__filename, "game.json")],
    { encoding: "utf8", timeout: 15_000 });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /^Cannot write --record /);
});

test("--web leaves an earlier recording alone until a key is played (#1062)", async () => {
  const { spawn } = require("node:child_process");
  const { mkdtempSync, readFileSync, rmSync, writeFileSync } = require("node:fs");
  const { tmpdir } = require("node:os");
  const { join, resolve } = require("node:path");
  const dir = mkdtempSync(join(tmpdir(), "agon-web-record-"));
  const file = join(dir, "game.json");
  writeFileSync(file, "an earlier game");
  const child = spawn(process.execPath, [resolve(__dirname, "../../packages/ui-ascii/src/cli.mjs"), "--web", "--port", "0", "--record", file]);
  try {
    const port = await new Promise((found, failed) => {
      child.stdout.on("data", (text) => { const at = /localhost:(\d+)/.exec(text); if (at) found(at[1]); });
      child.on("exit", (code) => failed(new Error(`the server stopped (${code})`)));
    });
    assert.equal(readFileSync(file, "utf8"), "an earlier game");
    await fetch(`http://127.0.0.1:${port}/key`, { method: "POST", body: "." });
    assert.equal(JSON.parse(readFileSync(file, "utf8")).payload.commands.length, 1);
  } finally {
    child.kill();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the page carries touch buttons that send the terminal's keys", async () => {
  const { base, stop } = await serve();
  try {
    const page = await (await fetch(`${base}/`)).text();
    for (const key of ["k", "j", "h", "l", ".", "i", "f", "o", encodeURIComponent("\t"), encodeURIComponent("\u001b")]) {
      assert.ok(page.includes(`data-key="${key}"`), `a button sends ${JSON.stringify(key)}`);
    }
  } finally {
    await stop();
  }
});

test("--lan prints the machine's external IPv4 addresses only", () => {
  assert.deepEqual(lanAddresses({
    lo0: [{ family: "IPv4", address: "127.0.0.1", internal: true }],
    en0: [{ family: "IPv6", address: "fe80::1", internal: false }, { family: "IPv4", address: "192.168.1.20", internal: false }],
  }), ["192.168.1.20"]);
});

// #500: the analysis console is evaluation only, so it exists only with --debug.
test("the analysis console is absent without --debug and present with it", async () => {
  const plain = await serve();
  try {
    assert.doesNotMatch(await (await fetch(`${plain.base}/`)).text(), /id="debug"/);
    assert.equal((await fetch(`${plain.base}/debug`)).status, 404);
  } finally { await plain.stop(); }
  const debug = await serve({ debug: true });
  try {
    assert.match(await (await fetch(`${debug.base}/`)).text(), /id="debug"/);
    await fetch(`${debug.base}/key`, { method: "POST", body: "." });
    const data = await (await fetch(`${debug.base}/debug`)).json();
    assert.ok(data.actors.length > 0 && data.actors.every((actor) => actor.vitals && Array.isArray(actor.affinities)));
    assert.equal(data.tick, 1);
    assert.ok(Array.isArray(data.events) && Array.isArray(data.field));
  } finally { await debug.stop(); }
});

// #514: a level built with `agon create --out-dir` carries its receipt and price list into the console.
test("the analysis console carries the build's budget receipt and price list", async () => {
  const { copyFileSync, mkdtempSync, rmSync } = require("node:fs");
  const { tmpdir } = require("node:os");
  const { join } = require("node:path");
  const { BUNDLED_LEVELS_DIR, loadLevelFromRunDir } = require("../../packages/ui-ascii/src/levels.js");
  const dir = mkdtempSync(join(tmpdir(), "agon-costing-"));
  try {
    copyFileSync(join(BUNDLED_LEVELS_DIR, "first-steps.sim-config.json"), join(dir, "sim-config.json"));
    copyFileSync(join(BUNDLED_LEVELS_DIR, "first-steps.initial-state.json"), join(dir, "initial-state.json"));
    copyFileSync(join(__dirname, "../fixtures/artifacts/budget-receipt-artifact-v1-basic.json"), join(dir, "budget-receipt.json"));
    copyFileSync(join(__dirname, "../fixtures/artifacts/price-list-artifact-v1-basic.json"), join(dir, "price-list.json"));
    const level = loadLevelFromRunDir(dir);
    assert.equal(level.costing.receipt.status, "approved");
    const game = await createGame({ levels: [level], showHelp: false });
    const server = await startWebGame(game, { port: 0, debug: true });
    try {
      const data = await (await fetch(`http://127.0.0.1:${server.address().port}/debug`)).json();
      assert.equal(data.costing.receipt.totalCost, 0);
      assert.equal(data.costing.prices.items.length, 2);
    } finally { server.closeAllConnections(); await new Promise((done) => server.close(done)); }
    assert.equal(loadBundledLevels()[0].costing, undefined, "bundled levels carry none");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ## TODO: Test Permutations
// - t switches real time on and the events stream pushes a new screen each beat
// - Esc closes an open panel without ending the game
// - several keys in one POST are applied in order
