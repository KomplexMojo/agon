/**
 * What both terminal programs here (`cli.mjs` and `character-cli.mjs`) need: how to colour, and
 * whether a file is the program Node was started with. It lives apart from them because a program
 * must not import the other one: bundled into one file, both would count as the started program.
 */
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

/**
 * True when `moduleUrl` is the file Node was started with. npm installs a command as a symlink, so
 * real paths are compared (#988); both sides, because `--preserve-symlinks-main` keeps the link in
 * the module's own URL. `agon-impl.mjs` has the same check: neither package imports the other.
 */
export function isEntryFile(moduleUrl, scriptPath = process.argv[1]) {
  if (!scriptPath) return false;
  try {
    return realpathSync(scriptPath) === realpathSync(fileURLToPath(moduleUrl));
  } catch {
    return false; // argv[1] names no file, e.g. an argument to `node -e`
  }
}

/**
 * Colour by default on a terminal; never when NO_COLOR is set (no-color.org)
 * or --no-color is passed; --color forces it, e.g. for a piped --keys demo.
 */
export function shouldUseColor(options, { isTTY = false, env = {} } = {}) {
  if (options.color === false) return false;
  if (options.color === "always") return true;
  if (env.NO_COLOR !== undefined && env.NO_COLOR !== "") return false;
  return Boolean(isTTY);
}

/**
 * How many colours to write (#286). 24-bit when the terminal says it takes it
 * (`COLORTERM=truecolor|24bit`) or when the output is captured rather than shown
 * (not a terminal); otherwise xterm-256, which every colour terminal reads —
 * macOS Terminal does not set COLORTERM and misreads 24-bit codes.
 */
export function colorDepth({ isTTY = false, env = {} } = {}) {
  if (/^(truecolor|24bit)$/i.test(String(env.COLORTERM || ""))) return "truecolor";
  return isTTY ? "256" : "truecolor";
}

/** The `color` a screen takes: false, or the depth to write it at. */
export function resolveColor(options, terminal) {
  return shouldUseColor(options, terminal) ? colorDepth(terminal) : false;
}
