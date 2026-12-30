/**
 * `agon play` — show or play a level in the terminal UI (`packages/ui-ascii`), or
 * watch a recorded run in it (`--watch`), which is also how `agon tick` and the MCP
 * tick tools draw a run.
 *
 * The terminal UI is its own program, so this adapter launches it as a child
 * process and never imports it: adapters-cli and ui-ascii are both outer-layer
 * consumers of runtime, and neither depends on the other. With keys (or for an
 * MCP caller) it runs the UI non-interactively and returns its JSON result;
 * without, it hands the terminal to the UI until the player quits.
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const UI_ASCII_SOURCE = resolve(HERE, "../../../ui-ascii/src/cli.mjs");
/** The terminal client: its source file in this repo, or the program built beside `agon` in the published package (#994). */
export const UI_ASCII_CLI = existsSync(UI_ASCII_SOURCE) ? UI_ASCII_SOURCE : resolve(HERE, "../../ui-ascii/cli.mjs");
const AGON_CLI = resolve(HERE, "agon.mjs");
/** ui-ascii arguments naming the level; `source` is exactly one of its keys. */
export function levelArgs(source = {}) {
  if (source.dir) return ["--run", source.dir];
  if (source.simConfigPath || source.initialStatePath) {
    return ["--sim-config", source.simConfigPath, "--initial-state", source.initialStatePath];
  }
  if (source.level) return ["--level", source.level];
  return [];
}

function quote(arg) {
  return /^[\w./:=-]+$/.test(arg) ? arg : `'${String(arg).replace(/'/g, "'\\''")}'`;
}

/** The command a person runs in their own terminal to play this level, or to watch a run. */
export function launchCommand(source = {}, { cwd = process.cwd(), watch = false, tick } = {}) {
  const agon = relative(cwd, AGON_CLI) || AGON_CLI;
  const args = source.dir
    ? ["--dir", source.dir]
    : levelArgs(source);
  const watching = watch ? ["--watch", ...(Number.isInteger(tick) ? ["--tick", String(tick)] : [])] : [];
  return ["node", agon, "play", ...args, ...watching].map(quote).join(" ");
}

/** ui-ascii arguments for the keys to play: terminal characters, then `--logical-keys` JSON (#811). */
function keyArgs(keys, logicalKeys) {
  return ["--keys", keys, ...(logicalKeys === undefined ? [] : ["--logical-keys", logicalKeys])];
}

/** ui-ascii arguments for recording or replaying a game (#204). */
export function captureArgs({ recordPath, replayPath } = {}) {
  return [...(recordPath ? ["--record", recordPath] : []), ...(replayPath ? ["--replay", replayPath] : [])];
}

/**
 * Run the UI with `keys` and return its result:
 * `{ ok, level, turns, status, screen, warnings? }`, or `{ ok: false, error }`.
 */
export function playAsciiScripted({ source, keys = "", logicalKeys, color = false, fog = true, recordPath, replayPath }) {
  const result = spawnSync(
    process.execPath,
    [UI_ASCII_CLI, ...levelArgs(source), "--json", "--no-window", ...(color ? ["--color"] : []), ...(fog ? [] : ["--no-fog"]),
      ...captureArgs({ recordPath, replayPath }), ...keyArgs(keys, logicalKeys)],
    { encoding: "utf8" },
  );
  if (result.status !== 0) {
    return { ok: false, error: (result.stderr || result.stdout || `ui-ascii exited ${result.status}`).trim() };
  }
  return JSON.parse(result.stdout);
}

/**
 * One call on a game kept in a session file (`agon play-session`): the UI replays the file
 * if it exists (else starts the level `source` names), seats `actor`, acts `commands`
 * (structured, labels allowed) and `keys`, writes the file back, and returns
 * `{ ok, session, level, turns, status, active, party, inSight, notices, results?, hud, screen }`,
 * or `{ ok: false, error }`.
 */
export function playSessionScripted({ sessionPath, source = {}, keys = "", logicalKeys, commands, actor, color = false, fog = true }) {
  const result = spawnSync(
    process.execPath,
    [UI_ASCII_CLI, "--session", sessionPath, ...levelArgs(source), "--json", "--no-help", "--no-window",
      ...(color ? ["--color"] : []), ...(fog ? [] : ["--no-fog"]),
      ...(actor !== undefined ? ["--actor", String(actor)] : []),
      ...(commands !== undefined ? ["--commands", JSON.stringify(commands)] : []),
      ...keyArgs(keys, logicalKeys)],
    { encoding: "utf8" },
  );
  if (result.status !== 0) {
    return { ok: false, error: (result.stderr || result.stdout || `ui-ascii exited ${result.status}`).trim() };
  }
  return JSON.parse(result.stdout);
}

/** ui-ascii arguments for watching the run recorded in `runDir` from `tick`. */
export function watchArgs({ runDir, tick }) {
  return ["--run", runDir, "--watch", ...(Number.isInteger(tick) ? ["--tick", String(tick)] : [])];
}

/**
 * Watch a recorded run non-interactively: the UI's screen at `tick` after `keys`,
 * as `{ ok, tick, maxTick, level, status, screen }`, or `{ ok: false, error }`.
 * `help: false` leaves the key help off the screen (for a caller that is not a person at a terminal).
 */
export function watchAsciiScripted({ runDir, tick, keys = "", logicalKeys, color = false, help = true }) {
  const result = spawnSync(
    process.execPath,
    [UI_ASCII_CLI, ...watchArgs({ runDir, tick }), "--json", ...(color ? ["--color"] : []), ...(help ? [] : ["--no-help"]), ...keyArgs(keys, logicalKeys)],
    { encoding: "utf8" },
  );
  if (result.status !== 0) {
    return { ok: false, error: (result.stderr || result.stdout || `ui-ascii exited ${result.status}`).trim() };
  }
  return JSON.parse(result.stdout);
}

/** Hand the terminal to the UI to watch a recorded run; resolves with its exit code. */
export function watchAsciiInteractive({ runDir, tick, color }) {
  const colorArgs = color === false ? ["--no-color"] : color === true ? ["--color"] : [];
  return new Promise((resolveExit, reject) => {
    const child = spawn(process.execPath, [UI_ASCII_CLI, ...watchArgs({ runDir, tick }), ...colorArgs], { stdio: "inherit" });
    child.on("error", reject);
    child.on("exit", (code) => resolveExit(code ?? 1));
  });
}

/** Hand the terminal to the UI; resolves with its exit code. */
export function playAsciiInteractive({ source, color, fog = true, realtime, web = false, port, lan = false, debug = false, recordPath, replayPath }) {
  const colorArgs = [
    ...(color === false ? ["--no-color"] : color === true ? ["--color"] : []),
    ...(fog ? [] : ["--no-fog"]),
    ...(realtime === undefined ? [] : ["--realtime", String(realtime)]),
    ...(web ? ["--web"] : []),
    ...(port === undefined ? [] : ["--port", String(port)]),
    ...(lan ? ["--lan"] : []),
    ...(debug ? ["--debug"] : []),
    ...captureArgs({ recordPath, replayPath }),
  ];
  return new Promise((resolveExit, reject) => {
    const child = spawn(process.execPath, [UI_ASCII_CLI, ...levelArgs(source), ...colorArgs], { stdio: "inherit" });
    child.on("error", reject);
    child.on("exit", (code) => resolveExit(code ?? 1));
  });
}
