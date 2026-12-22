/**
 * The engine release this source is (#863). Stamped on saves so a stale one can say which
 * engine made it. `tests/architecture/engine-version.test.js` fails unless it equals
 * `packages/engine/package.json` `version`, so a release bump changes both together.
 */
export const ENGINE_VERSION = "0.14.0";
