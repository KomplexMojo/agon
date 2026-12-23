# Group plan: Z3 roles against each companion's own Strategy (#303)

The question: do two or three companions do better when a solver hands out their roles (who strikes which
warden, who guards, who draws a chase) than when each follows its own greedy Strategy? Tracker #295 asks every
new solver domain to beat its fallback on the shared ledger (`tests/helpers/solver-ledger.mjs`, #298) before it
is adopted. This page holds the rule, written before any encounter was scored, and then the numbers.

## The two sides

Both play the same seeded encounters through the real runtime for up to 40 ticks: the real Actor persona
proposes, core decides. Every companion is `strategy_focused`.

- **Fallback:** no plan. Each companion adopts its own goal every turn, as shipped (#308).
- **Solver:** a 0/1 assignment of roles to companions, solved by the shipped Z3 adapter at the start and again
  whenever someone falls, handed over as ordinary `strategy.js` goals. The plan sees every actor's vitals and
  slots, and taking a new plan costs no turn. Both are more than the game would allow, and both favour the solver.

## The rule, fixed before measuring (2026-12-23)

- An encounter ranks by how it ended, in this order: the ward still stands, companions standing, wardens down,
  turns left when it was over. The plan's own objective is never the rank: Z3 maximises that by construction.
- The solver passes only if it ranks strictly better on at least 10% of the encounters
  (`minSolverBetterFraction: 0.10`) and worse on at most 5% (`maxFallbackBetterFraction: 0.05`). A plan made
  from estimates can lose a fight that greed wins, so some losses are allowed, but it must win at least twice
  as often as it loses.
- **A fail is final for this shape of plan:** `actor_strategy_plan` is not added to `CONSTRAINT_DOMAINS`, since
  the game's version would know less than this one.
- **A pass is not yet an adoption.** The same ledger must then pass with the plan built only from what the
  companions can observe, and the Allocator needs a base cost per role, which is Darren's to set.
- If it is adopted and a later run of the same ledger fails, it is un-adopted in that change.
- The plan's weights may be tuned on the `tuning` encounters only. The verdict comes from the `verdict`
  encounters, which are run once, after the weights are fixed.
- Reported, not judged: solve times, whether a plain loop over the same assignments gives Z3's answer, and on
  the first 40 encounters the best that any fixed opening assignment does in play (the ceiling).
