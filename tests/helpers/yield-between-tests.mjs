import { afterEach } from "vitest";

/**
 * #1127 — let the event loop turn after every test. Many tests run the CLI with `spawnSync`, and Vitest
 * starts the next test without a turn in between, so a file of them never reads the main process's
 * replies. Past 60 seconds Vitest then fails the run with `Timeout calling "onTaskUpdate"` although
 * every test passed. `setImmediate` runs after pending messages have been read.
 */
afterEach(() => new Promise((resolve) => { setImmediate(resolve); }));
