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

## Result (2026-12-23, re-run after #990 and #991): reject

A field now wears down a blocker beside it. The corridor's gate was strengthened so that it outlasts the horizon on
its own and falls in time to casts, and the model was taught the same wear. The verdict and the counts are those of
the run before the rule change; only the times differ.

`node scripts/testing/winnability-ledger.mjs --limit-ms 60000 --jobs 3`, 70 cases, all with a settled truth. A Z3
solve still running after 60 seconds is stopped and counts as no answer; the median and longest times below
include starting its process.

| Cases | Search right | Search `deferred` | Z3 right | Z3 stopped at 60 s | Wrong, either side |
|---|---|---|---|---|---|
| 56 corridors (4 open cells, T = 7) | 56 | 0 | 56 | 0 | 0 |
| 14 rooms (16 open cells, T = 10) | 8 | 6 | 0 | 14 | 0 |

- The solver was better on 0% of the cases (10% needed) and the search was better on 8 (0 allowed).
- Median time: search 22 ms (longest 2.1 s), Z3 5.9 s (longest: the limit).
- The six rooms the search defers are the ones where a win needs one more cast than the mana allows. Z3 answered
  none of them. The unbounded search settles them, so a larger `maxCoreTurns` is the remedy there, not a solver.
- Where Z3 finishes, it agrees with core on every case, so this is a verdict on the solver and not on a wrong
  model. `tests/scripts/winnability-ledger.test.mjs` keeps that so.

Why it loses (unverified, read from the two designs and not measured): the question has one actor and one action a turn, and what a state is worth is mostly settled by
"every pool at least as full, no later". The search uses that directly; the model does not state it and carries
integer variables for every position on every turn: 342 of them for a corridor, 1,555 for a room.

Truth is the same search without its bound and pruning, so the ledger cannot show an action both leave out.
Every case holds its push at one stack and intensity 1, where there is no lower level to equip.

What this does not show: other cell sizes and horizons, levels with several hazards or blockers (outside the
model's scope), and the adapter's other engines. On three corridor problems Z3's plain solver with booleans took about
half the time of the adapter's optimizer, which is not enough to change any row.

This is the fourth full run, and all four gave the same verdict. The first is discarded because `winnability.js` was
edited while it ran. In the first two, z3-solver's finalizers could also free nodes while a solve was running, which
corrupts its memory: one identical problem crashed, hung or answered `unknown` at random (#1017). The last two runs keep them
out. "0 of 14" is a statement about 60 seconds: in the first run one room finished, in 53.

So `configurator_satisfiability` gains no problem kind for this question. The check is
`packages/runtime/src/personas/configurator/winnability.js`, on the search alone.
