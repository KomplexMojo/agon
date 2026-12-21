# core-ts

Package-specific rules. Root `CLAUDE.md` has the rules that apply everywhere; this is what only
matters while you're inside `core-ts`.

**Only deterministic logic.** State transitions, validation, render-frame generation, effects
emitted as data. No IO, no env access, no clock, no external imports. Any IO or import introduced
here moves to the correct layer before the change lands.

**Typecheck gate.** `pnpm run typecheck` stays at zero (gate: `tsconfig.typecheck.json`, enforced
by `tests/architecture/typecheck-gate.test.js`). The gate covers **core-ts and its tests only** —
the code genuinely clean under `strict`. Do not widen it casually: the five `_shared/*.mts`
modules carry **180 errors** that leak into every scope importing them, so widening is a fix-first
project, not a config change. ⚠️ `checkJs` is **off**, so an all-`.js` package reports 0 because
there is nothing to check — read the file count `pnpm run typecheck:report` prints alongside.

Enforcement: `tests/architecture/` guards most of this mechanically (root `CLAUDE.md` →
Enforcement Checklist has what to check before they do).
