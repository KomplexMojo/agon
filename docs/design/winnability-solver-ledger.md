# Winnable check: Z3 against a search over core (#304)

The question: given a built level, can its delver reach the exit alive within T turns? Tracker #295 asks
every solver problem to beat its deterministic fallback on the shared ledger (`tests/helpers/solver-ledger.mjs`,
#298) before it is adopted. This page holds the rule, written before the run, and then the numbers.

## The two sides

- **Fallback:** a bounded search that steps core itself (`createActorRegistry` + `createActorTurn`) on a detached
  copy of the level. No rule is restated, so nothing can drift. It is bounded by a count of core turns, never by
  a clock. Past that bound it answers `deferred`.
- **Solver:** a linear integer model over T turns (position, health, mana, stamina, blocker durability), posed to
  the same Z3 adapter the adopted domains use, with move legality, costs and field harm read off core as data.
  A plan it returns is replayed on core before it counts.

## The rule, fixed before measuring (2026-12-23)

- Truth is the same search with no turn bound and no pruning of dominated states.
- An answer ranks `[1]` when it agrees with truth, `[0]` when it contradicts it, and `null` when it is deferred,
  errors, or its plan does not replay on core.
- **Adopt** only if the solver is strictly better on at least 10% of the cases and the fallback is never better
  (`minSolverBetterFraction: 0.10`, `maxFallbackBetter: 0`).
- Anything else is **reject**: no `context.problemKind` for this question is added to
  `configurator_satisfiability`, and the check ships on the search alone.
- If it is adopted and a later run of the same ledger returns `reject`, it is un-adopted in that change.
- Solve times are reported, not judged.
- The cases cover every harmful kind in core's affinity table and both sides of each opposed pair, a blocker on
  the only route, a mana pool on both sides of what breaking it costs, and a health pool on both sides of what
  the field takes.
