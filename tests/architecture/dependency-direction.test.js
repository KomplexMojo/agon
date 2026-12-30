const assert = require("node:assert/strict");
const { readFileSync, realpathSync } = require("node:fs");
const { resolve } = require("node:path");
const { ROOT, collectSourceFiles, importSpecifiers, isInside, maskSource, resolveImportTarget, toRepoPath } = require("./import-graph.js");

const PACKAGES_ROOT = resolve(ROOT, "packages");
const CORE_ROOT = resolve(PACKAGES_ROOT, "core-ts/src");
const RUNTIME_ROOT = resolve(PACKAGES_ROOT, "runtime/src");
const UI_ASCII_ROOT = resolve(PACKAGES_ROOT, "ui-ascii/src");

const FORBIDDEN_RUNTIME_DEPENDENCIES = new Set([
  "adapters-web",
  "adapters-cli",
  "adapters-test",
  "engine",
  "ui-web",
  "ui-ascii",
]);
const FORBIDDEN_CORE_IO = [
  { label: "fs", pattern: /\bfs\b/ },
  { label: "fetch(", pattern: /\bfetch\s*\(/ },
  { label: "process.", pattern: /\bprocess\s*\./ },
  { label: "Date.now", pattern: /\bDate\s*\.\s*now\b/ },
  // Core holds no dates at all, so the constructor is refused with or without an argument.
  { label: "new Date", pattern: /\bnew\s+Date\b/ },
  { label: "performance.now", pattern: /\bperformance\s*\.\s*now\b/ },
  { label: "timers", pattern: /\b(?:setTimeout|setInterval|setImmediate|queueMicrotask|requestAnimationFrame)\s*\(/ },
  { label: "crypto", pattern: /\bcrypto\b|\b(?:randomUUID|getRandomValues|randomBytes)\s*\(/ },
  { label: "globalThis", pattern: /\bglobalThis\b/ },
  { label: "console", pattern: /\bconsole\s*\./ },
  // Charter: "Core APIs remain synchronous and deterministic."
  { label: "asynchronous code", pattern: /\b(?:async|await)\b|\bPromise\b/ },
  { label: "locale-dependent text", pattern: /\.\s*(?:toLocale\w*|localeCompare)\s*\(|\bIntl\s*\./ },
  { label: "Math.random", pattern: /\bMath\s*\.\s*random\b/ },
  { label: "localStorage", pattern: /\blocalStorage\b/ },
  { label: "indexedDB", pattern: /\bindexedDB\b/ },
  { label: "require(", pattern: /\brequire\s*\(/ },
];

function lineNumberAt(source, index) {
  return source.slice(0, index).split(/\r?\n/).length;
}

function formatViolations(heading, violations) {
  return `${heading}\n${violations.map((violation) => `  ${violation}`).join("\n")}`;
}

test("core-ts imports and re-exports resolve only inside core-ts/src", () => {
  const violations = [];
  const coreRealRoot = realpathSync(CORE_ROOT);

  for (const file of collectSourceFiles(CORE_ROOT).sort()) {
    const source = readFileSync(file, "utf8");
    for (const specifier of importSpecifiers(source)) {
      if (!specifier.startsWith(".")) {
        violations.push(`${toRepoPath(file)} -> ${specifier} (bare or absolute specifier)`);
        continue;
      }

      const target = resolveImportTarget(file, specifier);
      if (!target) {
        violations.push(`${toRepoPath(file)} -> ${specifier} (does not resolve)`);
      } else if (!isInside(realpathSync(target), coreRealRoot)) {
        violations.push(`${toRepoPath(file)} -> ${specifier} (escapes packages/core-ts/src)`);
      }
    }
  }

  assert.equal(
    violations.length,
    0,
    formatViolations("core-ts dependency direction violation(s):", violations),
  );
});

test("core-ts source contains no IO, environment, clock, or randomness access", () => {
  const violations = [];

  for (const file of collectSourceFiles(CORE_ROOT).sort()) {
    const source = readFileSync(file, "utf8");
    // Mask comments and literal contents, then use token boundaries plus
    // call/member shapes. This ignores prose and longer identifiers such as
    // `offsets`, while still catching executable references.
    const executableSource = maskSource(source, { strings: true });

    for (const { label, pattern } of FORBIDDEN_CORE_IO) {
      const match = pattern.exec(executableSource);
      if (match) {
        violations.push(`${toRepoPath(file)}:${lineNumberAt(executableSource, match.index)} (${label})`);
      }
    }
  }

  assert.equal(
    violations.length,
    0,
    formatViolations("core-ts purity violation(s):", violations),
  );
});

test("runtime does not import adapter or UI packages", () => {
  const violations = [];

  for (const file of collectSourceFiles(RUNTIME_ROOT).sort()) {
    const source = readFileSync(file, "utf8");
    for (const specifier of importSpecifiers(source)) {
      const dependency = specifier
        .split("/")
        .find((segment) => FORBIDDEN_RUNTIME_DEPENDENCIES.has(segment));
      if (dependency) {
        violations.push(`${toRepoPath(file)} -> ${specifier} (${dependency})`);
      }
    }
  }

  assert.equal(
    violations.length,
    0,
    formatViolations("runtime dependency direction violation(s):", violations),
  );
});

// The charter keeps UI code on runtime helpers: "Browser UI code must call
// runtime helpers rather than importing core-ts directly." ui-ascii is the
// terminal UI, so it gets the same rule, stated as an allowlist: its own files,
// runtime, and Node built-ins (it owns terminal and file IO). Adapters and the
// other UI are siblings, not dependencies.
test("ui-ascii imports only itself, runtime, and node built-ins", () => {
  const violations = [];
  const allowedRoots = [realpathSync(UI_ASCII_ROOT), realpathSync(RUNTIME_ROOT)];

  for (const file of collectSourceFiles(UI_ASCII_ROOT).sort()) {
    const source = readFileSync(file, "utf8");
    for (const specifier of importSpecifiers(source)) {
      if (specifier.startsWith("node:")) continue;
      if (!specifier.startsWith(".")) {
        violations.push(`${toRepoPath(file)} -> ${specifier} (bare specifier; use node: built-ins or runtime)`);
        continue;
      }
      const target = resolveImportTarget(file, specifier);
      if (!target) {
        violations.push(`${toRepoPath(file)} -> ${specifier} (does not resolve)`);
      } else if (!allowedRoots.some((root) => isInside(realpathSync(target), root))) {
        violations.push(`${toRepoPath(file)} -> ${specifier} (outside ui-ascii and runtime)`);
      }
    }
  }

  assert.equal(
    violations.length,
    0,
    formatViolations("ui-ascii dependency direction violation(s):", violations),
  );
});

test.each([
  ["fs", "fs.readFileSync(p)"], ["fetch(", "fetch(url)"], ["process.", "process.env.X"], ["Date.now", "Date.now()"],
  ["new Date", "new Date(0)"], ["performance.now", "performance.now()"], ["timers", "setTimeout(f, 1)"],
  ["Math.random", "Math.random()"], ["crypto", "crypto.subtle"], ["globalThis", "globalThis.x"], ["console", "console.log(1)"],
  ["asynchronous code", "async function f() {}"], ["locale-dependent text", "a.localeCompare(b)"],
  ["localStorage", "localStorage.x"], ["indexedDB", "indexedDB.open(n)"], ["require(", 'require("x")'],
])("the core purity rule for %s fires on code and not on prose", (label, code) => {
  const { pattern } = FORBIDDEN_CORE_IO.find((rule) => rule.label === label);
  assert.ok(pattern.test(maskSource(code, { strings: true })), `${label} misses: ${code}`);
  assert.ok(!pattern.test(maskSource(`// ${code}\nconst note = ${JSON.stringify(code)};`, { strings: true })), `${label} matches prose`);
});
