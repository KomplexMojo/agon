/**
 * Ports & Adapters — the RUNTIME side of the boundary.
 *
 * `dependency-direction.test.js` already guards two of the three layers:
 *   - core-ts imports nothing outside core-ts, and does no IO / clock / random;
 *   - runtime imports no adapter or UI package.
 *
 * Nothing guarded the third: **runtime may not perform IO itself.** "Does not
 * import adapters-cli" and "does not open a file" are different claims, and only
 * the first was enforced. The runtime happened to be clean — every write goes
 * through an injected host function (`requireHostFunction(host, "writeJson")`)
 * — but that was a convention, not a rule, so the next milestone that needs to
 * persist something could reach for `node:fs` and no test would object.
 *
 * That is not hypothetical here: AM.0b's job is literally "make `run` write a
 * world-state artifact". A milestone about writing state is exactly where the
 * layer dies quietly.
 *
 * The clock and randomness checks are the same rule in its other half. PX.3
 * (packages/runtime/src/personas/_shared/require-clock.js) established that a
 * clock is injected and never defaulted, and its own header says the enforcement
 * is "the architectural test asserting neither default has come back" — but that
 * test only ever covered personas. `runner/runtime-fsm.mjs` and
 * `render/visualization-snapshot.js` both still read the wall clock, and the
 * latter put `Date.now()` into a PERSISTED artifact id, so replaying a run
 * produced a different snapshot. A rule enforced on one directory and not its
 * neighbours reads as enforced.
 *
 * WHAT THIS FORBIDS IS THE CAPABILITY, NOT A SPELLING. Each entry below names a
 * capability (reach the filesystem, reach the network, read wall-clock time) and
 * matches every form the codebase could express it in — `require`, static
 * import, dynamic import, and bare global — because a guard that matches one
 * syntax of a defect is how the previous five instances of this trap survived.
 */
"use strict";

const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const { ROOT, collectSourceFiles, maskSource, toRepoPath } = require("./import-graph.js");

const RUNTIME_ROOT = resolve(ROOT, "packages/runtime/src");

/**
 * Capabilities the runtime must reach only through an injected port/adapter.
 * `pattern` matches executable source with comments and string literals masked.
 */
/**
 * ⚠️ `scope` IS LOAD-BEARING, and this guard shipped broken without it.
 *
 * The first version masked comments AND string literals before matching, then
 * used patterns like `from "node:fs"` — which live *inside* a string literal.
 * Masking had already blanked them, so every import-based check could never
 * match anything. Perturbing the guard (adding a real `import … from "node:fs"`
 * to ports/solver.js) reported ZERO violations and exposed it.
 *
 * The global-identifier checks (`fetch(`, `Date.now`, `localStorage`) genuinely
 * do need strings masked, or prose in an error message matches. So the two
 * classes need different source views:
 *
 *   scope: "imports"  → comments masked, STRINGS PRESERVED (specifiers live there)
 *   scope: "code"     → comments AND strings masked (identifiers must be executable)
 *
 * A guard that matched only the spellings its own author happened to test is the
 * exact trap this repo has now hit six times. Perturb every pattern class, not
 * one representative of it.
 */
const FORBIDDEN_RUNTIME_CAPABILITIES = [
  // ── Filesystem, process, network: adapter territory ──────────────────────
  {
    scope: "imports",
    label: "filesystem access (node:fs / fs)",
    pattern: /(?:require\s*\(\s*["'](?:node:)?fs(?:\/promises)?["']|from\s*["'](?:node:)?fs(?:\/promises)?["']|import\s*\(\s*["'](?:node:)?fs(?:\/promises)?["'])/,
    remedy: "take the write/read as an injected host function, as commands/kernel.js does with requireHostFunction(host, \"writeJson\").",
  },
  {
    scope: "imports",
    label: "child process / worker spawn",
    pattern: /(?:require\s*\(\s*["'](?:node:)?(?:child_process|worker_threads)["']|from\s*["'](?:node:)?(?:child_process|worker_threads)["']|import\s*\(\s*["'](?:node:)?(?:child_process|worker_threads)["'])/,
    remedy: "spawning belongs in an adapter; the runtime emits an effect and the adapter fulfils it.",
  },
  {
    scope: "mixed",
    label: "network access (node:http/https/net or fetch)",
    // `fetch` must be the GLOBAL, not a member: `adapters.externalFacts.fetch(effect)`
    // in ports/effects.js is an injected adapter being called, which is the
    // boundary working correctly. Requiring no preceding `.` or `?.` keeps the
    // guard pointed at the capability instead of at the word.
    pattern: /(?:require\s*\(\s*["'](?:node:)?(?:http|https|net|dgram)["']|from\s*["'](?:node:)?(?:http|https|net|dgram)["']|import\s*\(\s*["'](?:node:)?(?:http|https|net|dgram)["']|(?<![.\w$])fetch\s*\(|\bXMLHttpRequest\b|\bWebSocket\b)/,
    remedy: "all external IO lives in adapters-web / adapters-cli / adapters-test and is reached via ports/effects.js.",
  },
  {
    scope: "code",
    label: "browser storage",
    pattern: /\b(?:localStorage|sessionStorage|indexedDB)\b/,
    remedy: "browser storage is adapters-web territory.",
  },
  {
    scope: "code",
    label: "environment access (process.env / process.argv)",
    pattern: /\bprocess\s*\.\s*(?:env|argv|cwd)\b/,
    remedy: "configuration arrives as an argument, not from the ambient environment.",
  },
  // ── Determinism: the other half of the same rule (PX.3) ──────────────────
  {
    scope: "code",
    label: "wall-clock read (Date.now)",
    pattern: /\bDate\s*\.\s*now\s*\(/,
    remedy: "take an injected clock. See personas/_shared/require-clock.js — a defaulted clock degrades replay silently.",
  },
  {
    scope: "code",
    label: "wall-clock read (new Date() with no argument)",
    pattern: /\bnew\s+Date\s*\(\s*\)/,
    remedy: "take an injected clock returning an ISO-8601 string; `new Date(value)` for parsing a supplied value is fine.",
  },
  {
    scope: "code",
    label: "nondeterministic randomness (Math.random)",
    pattern: /\bMath\s*\.\s*random\s*\(/,
    remedy: "derive from the run seed, as personas/actor/controller.js does.",
  },
  {
    scope: "code",
    label: "ambient randomness (Web Crypto)",
    pattern: /\b(?:randomUUID|getRandomValues|randomBytes)\s*\(/,
    remedy: "seed-derive it, or take the generator as an argument. Reaching globalThis.crypto is an ambient capability, same class as Math.random.",
  },
  {
    scope: "imports",
    label: "crypto module import",
    pattern: /(?:require\s*\(\s*["'](?:node:)?crypto["']|from\s*["'](?:node:)?crypto["']|import\s*\(\s*["'](?:node:)?crypto["'])/,
    remedy: "hashing belongs behind an injected function; randomness belongs to the seed.",
  },
  {
    scope: "code",
    label: "high-resolution clock (performance.now / process.hrtime)",
    pattern: /\b(?:performance\s*\.\s*now|process\s*\.\s*hrtime)\s*\(/,
    remedy: "still a wall clock. Take an injected clock.",
  },
  {
    scope: "code",
    label: "timers (setTimeout / setInterval)",
    pattern: /(?<![.\w$])(?:setTimeout|setInterval|setImmediate|requestAnimationFrame)\s*\(/,
    remedy: "a tick is the only passage of time here. Waiting and pacing belong to the client or the adapter.",
  },
  {
    scope: "code",
    label: "console output",
    pattern: /\bconsole\s*\.\s*\w+\s*\(/,
    remedy: "return the warning or emit a log effect; the adapter prints it.",
  },
  {
    scope: "imports",
    label: "host environment modules (os / dns / readline / tty)",
    pattern: /(?:require\s*\(\s*["'](?:node:)?(?:os|dns|readline|tty)["']|from\s*["'](?:node:)?(?:os|dns|readline|tty)["']|import\s*\(\s*["'](?:node:)?(?:os|dns|readline|tty)["'])/,
    remedy: "the host's shape is adapter knowledge; the runtime receives what it needs as arguments.",
  },
];

/**
 * Sites accepted for now, each with the reason it is not a violation.
 * ⚠️ This list may SHRINK. Adding to it needs a stated reason in the same diff —
 * it is the record of where the boundary is bent, not a place to park work.
 */
const ACCEPTED = new Map([
]);

function lineNumberAt(source, index) {
  return source.slice(0, index).split(/\r?\n/).length;
}

/** The capabilities `raw` uses, as `{ label, remedy, line }`. */
function capabilitiesIn(raw) {
  const views = { code: maskSource(raw, { strings: true }), imports: maskSource(raw, { strings: false }) };
  views.mixed = views.imports;
  return FORBIDDEN_RUNTIME_CAPABILITIES.flatMap(({ label, pattern, remedy, scope }) => {
    const match = pattern.exec(views[scope]);
    return match ? [{ label, remedy, line: lineNumberAt(views[scope], match.index) }] : [];
  });
}

test("runtime performs no IO, environment, clock or randomness access of its own", () => {
  const violations = [];

  for (const file of collectSourceFiles(RUNTIME_ROOT).sort()) {
    const repoPath = toRepoPath(file);
    for (const { label, remedy, line } of capabilitiesIn(readFileSync(file, "utf8"))) {
      if (ACCEPTED.has(`${repoPath}::${label}`)) continue;
      violations.push(`${repoPath}:${line} — ${label}\n      → ${remedy}`);
    }
  }

  assert.equal(
    violations.length,
    0,
    "runtime must reach every capability through an injected port or adapter.\n"
      + "The dependency-direction guard only proves the runtime does not IMPORT an adapter package;\n"
      + "these are the capabilities it must not exercise directly:\n"
      + violations.map((v) => `  ${v}`).join("\n"),
  );
});

test("the accepted-exception list is a record of bent boundaries, not a parking space", () => {
  // A boundary exception without a stated reason is indistinguishable from drift
  // that someone silenced. If the list ever grows, every entry must say why.
  for (const [key, reason] of ACCEPTED.entries()) {
    assert.ok(
      typeof reason === "string" && reason.trim().length >= 20,
      `accepted exception "${key}" must carry a substantive reason (got: ${JSON.stringify(reason)})`,
    );
  }
});

// ── The guard guarded: this file once shipped with patterns that could never match (see `scope`). ──
const FORMS = {
  "filesystem access (node:fs / fs)": ['import { readFile } from "node:fs/promises";', 'const fs = require("fs");', 'await import("node:fs");'],
  "child process / worker spawn": ['import { spawn } from "node:child_process";', 'require("worker_threads");'],
  "network access (node:http/https/net or fetch)": ['import http from "node:http";', "await fetch(url);", "new WebSocket(url);"],
  "browser storage": ['localStorage.setItem("a", b);', "indexedDB.open(name);"],
  "environment access (process.env / process.argv)": ["process.env.HOME;", "process.cwd();"],
  "wall-clock read (Date.now)": ["Date.now();", "Date . now ( );"],
  "wall-clock read (new Date() with no argument)": ["new Date();", "new Date( );"],
  "nondeterministic randomness (Math.random)": ["Math.random();"],
  "ambient randomness (Web Crypto)": ["globalThis.crypto.randomUUID();", "crypto.getRandomValues(a);"],
  "crypto module import": ['import { createHash } from "node:crypto";', 'require("crypto");'],
  "high-resolution clock (performance.now / process.hrtime)": ["performance.now();", "process.hrtime();"],
  "timers (setTimeout / setInterval)": ["setTimeout(f, 1);", "setInterval(f, 1);"],
  "console output": ['console.warn("x");'],
  "host environment modules (os / dns / readline / tty)": ['import os from "node:os";', 'require("node:readline");'],
};

test("every forbidden capability has forms to prove, and each form is caught", () => {
  assert.deepEqual(Object.keys(FORMS).sort(), FORBIDDEN_RUNTIME_CAPABILITIES.map(({ label }) => label).sort());
  for (const [label, forms] of Object.entries(FORMS)) {
    for (const form of forms) assert.ok(capabilitiesIn(form).some((found) => found.label === label), `${label} misses: ${form}`);
  }
});

test("a capability in a comment is not a use, nor is an injected adapter or a parsed date", () => {
  for (const form of Object.values(FORMS).flat()) assert.deepEqual(capabilitiesIn(`// ${form}`), [], form);
  for (const fine of ["new Date(value);", "adapters.externalFacts.fetch(effect);", 'const note = "never call Date.now()";', "host.setTimeout(f);"]) {
    assert.deepEqual(capabilitiesIn(fine), [], fine);
  }
});
