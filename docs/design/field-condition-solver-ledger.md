# Field conditions: Z3 against a plain search (#302)

The question: what is the cheapest set of emitters that makes every cell of a region favour an affinity kind by at
least k? Tracker #295 asks each solver problem to beat its deterministic fallback on the shared ledger
(`tests/helpers/solver-ledger.mjs`, #298) before it is adopted. This page holds the rule, written before any code,
and then the numbers.

## What core does, since the issue was written

The issue calls the problem linear in stacks per cell. Core has changed since (#290, #340): fields do not add up. On
a cell the strongest emit of each kind counts, and opposite kinds then cancel by intensity. So "favour K by k" means
that one K emitter with intensity at least k plus the strongest opposite one there reaches the cell. Choosing emitters
is therefore a weighted covering problem: each candidate (cell, range, intensity) covers some of the region at the
Allocator's price, and every cell needs one that covers it.

## The two sides

- **Fallback:** cheapest-per-new-cell greedy, then a branch-and-bound search that improves on it, stopped after a
  fixed number of steps and never by a clock. It returns the best cover found.
- **Solver:** the same candidates as 0/1 variables, one covering row per cell, at most one emitter per cell, token
  cost minimised, posed through the same host path and Z3 adapter as object placement.

Both start from the same candidate list, built by projecting each emitter with core's own field code.

## The rule, fixed before measuring (2026-12-23)

- An answer ranks by its token cost, lower being better, after core confirms the condition holds on every cell of
  the region. An answer core does not confirm, or no answer, ranks `null`.
- **Adopt** only if the solver is strictly cheaper on at least 10% of the cases and the fallback is never better
  (`minSolverBetterFraction: 0.10`, `maxFallbackBetter: 0`).
- Anything else is **reject**: the feature ships on the plain search, and no problem kind is added.
- If it is adopted and a later run returns `reject`, it is un-adopted in that change.
- The search's step bound is fixed at 20,000 before the first comparison and is not tuned afterwards.
- A Z3 solve that has not finished after 60 seconds is stopped and counts as no answer.
- Z3's finalizers are kept out of the run (#1017), and no source file is edited while it runs.
- The cases cover all ten kinds, so both sides of every opposed pair; k from 1 to 3; rooms from 4x4 to 9x9 with
  interior walls; with and without an opposite emitter already in the room.
- The greedy answer alone is reported too, but does not decide the verdict.

## Result (2026-12-23): reject

`node scripts/testing/field-condition-ledger.mjs --jobs 3 --limit-ms 60000`, 120 cases. "Proven" counts the search's
answers that are proven cheapest.

| Room | Cases | Search proven | Same cost | Z3 cheaper | Z3 stopped at 60 s | Z3 dearer |
|---|---|---|---|---|---|---|
| 4x4 to 6x6 | 60 | 59 | 59 | 1 | 0 | 0 |
| 7x7 | 20 | 10 | 16 | 4 | 0 | 0 |
| 8x8 | 20 | 0 | 1 | 9 | 10 | 0 |
| 9x9 | 20 | 0 | 1 | 10 | 9 | 0 |

- The solver was cheaper on 24 of 120 (20%, above the 10% asked), but gave no answer on 19 (0 allowed). The rule
  needs both, so it is rejected, no problem kind is added, and the feature ships on the plain search.
- Where Z3 is cheaper it saves 0.9% to 19.4%, 9.7% in the middle. It is never dearer when it answers.
- Median time: search 0.27 s (longest 4.2 s); Z3 0.70 s over the 101 solves that finished (longest 55.9 s).
- The search beats greedy alone on 100 of the 120.

This is a closer call than #304's. The solver finds real savings in rooms of 8x8 and up, and fails on one thing: it
does not reliably finish there, and nothing stops it but a clock, which the tracker rules out for deciding outcomes. If
the adapter gains a deterministic limit (#1004 suggests Z3's `rlimit`), a solve that hits it could fall back to the
search's answer, and this ledger is worth running again under a rule written for that arrangement.

An earlier full run gave the same verdict (23 cheaper, 19 unanswered). It was repeated because the search then changed
how it proves an answer cheapest. Not shown: regions smaller than a room, several opposite emitters, and rooms joined by
corridors.
