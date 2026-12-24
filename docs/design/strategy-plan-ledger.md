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

Casts and steps are free, and mana, stamina and durability pools are dealt alike, so each of the seven harmful
kinds can fell a warden about as well as the next. Every actor carries its own light.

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

## Result (2026-12-23): reject

`node scripts/testing/strategy-plan-ledger.mjs --ceiling 40`:

| 140 encounters | Plan better | Plan worse | Same | Won by greed | Won by the plan |
|---|---|---|---|---|---|
| allowed by the rule | 14 or more | 7 or fewer | | | |
| measured | 39 (28%) | **36 (26%)** | 65 | 76 | 74 |

"Won" means every warden down with the ward standing. The plan changes how about half the encounters end, and
helps about as often as it hurts. So `actor_strategy_plan` is not adopted: no domain, no price, and
`strategy_focused` companions keep the Strategy they have.

- **Z3 answered every question, and a plain loop scored the same.** In all 391 solves a loop over the same assignments
  scored the same on the plan's objective, in 0.05 ms (median) against Z3's 14 ms. With three companions and five roles there
  are at most 125 assignments, so at this party size there is no search for a solver to win. A better estimate
  could be shipped as ordinary Actor code. Where several assignments tie, the two pick differently: the loop's
  picks ended 37 better and 39 worse, so the 39 to 36 above is within the noise of breaking ties.
- **Tuning found a mild gain that did not carry over.** The best of 36 weight settings (`--grid`) was 22 better and
  14 worse on the 60 tuning encounters. It requires no guard and ignores the striker's own risk.
- **There is something to win, but this estimate does not find it.** In 26 of the first 40 encounters some fixed
  opening assignment, picked by playing every one of them out, ended better than greed. The plan did as well as the
  best of them in 13. Picking the best of up to 125 played endings is hindsight, so 26 is an upper figure, not a
  target.

**The channel's own noise.** The greedy rule dealt every tick through the plan's channel ended 3 encounters better
and 6 worse than greed, so up to 7 losses is a strict limit. The plan is far past it either way. Traces on
an earlier set showed two causes: a dealt goal can name a warden its striker cannot see, and it keeps the memory of
casts that did nothing, which a self-adopted goal drops when it changes.
#1093 removed both of those: ordered and self-adopted fights now follow the same rules, and all 140 ended alike.
#1119 then added one difference: a badly hurt companion on its own goal retreats, and one under orders does not.
Measured with both, 11 of the 140 end differently, and the ordered side ends better in all 11. In encounter 2001 the
same side wins, with one more companion standing and three turns sooner under orders.
After #1144 and #1147, 19 of the 140 end differently: 16 end better under orders and 3 worse.

**Run again after #1129 (2026-12-24): still reject.** Ties no longer go to the actor whose name sorts first, so the
fights changed. The plan is better in 39 encounters and worse in 32, where 7 are allowed. Greed wins 61 and the plan
70. The greedy rule dealt through the plan's channel ends 12 of the 140 differently, 11 better and 1 worse. In five
tuning encounters that part, switching retreats off makes four end alike and the fifth (2008) end a turn apart.
After #1164 (a shoved caster's cast still lands) the verdict is again reject: 40 better and 29 worse. Greed wins 64
and the plan 74, and the dealt greedy rule ends 14 of the 140 differently, 13 better and 1 worse.

**A first run was thrown out.** It gave 38 better and 59 worse on other encounters. Review found that its estimate
counted a stamina or mana hit as lost health while those pools were too deep to empty, so water, wind and dark
hardly hurt anyone. The estimate, the pools, the weights and the
seeds were replaced, and the new verdict set was run once. The thresholds are the ones written before the first
run. The new encounters and estimate came after it.

**What this does not show.** Parties above three companions; companions that heal, are `stealthy`, or carry light
for one that has none; levels where mana or stamina runs short; flanking, which core gives no advantage. Wardens
here only attack. The Actor's targeting was main's: #1021 (#830) changes how attackers choose a target, so re-run
the ledger if this question is opened again.
