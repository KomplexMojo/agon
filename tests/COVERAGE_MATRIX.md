# Game-Element Coverage Matrix

Tracks that every game element works as intended through the **CLI/MCP**. Graphical clients live in the private
Primordial repository, which tests its own drawing; here the terminal client's tests are in `tests/ui-ascii/`.

The element vocabulary is the canonical source of truth in
[`game-elements.js`](../packages/runtime/src/contracts/game-elements.js)
(`GAME_AFFINITY_KINDS`, `GAME_AFFINITY_EXPRESSIONS`, `GAME_VITAL_KEYS`,
`GAME_MOTIVATION_KINDS`). The element matrix **imports these constants directly**, so a new
element adds a test case by itself.

## Suite layers

| Layer | File | Drives |
|---|---|---|
| **CLI/MCP per element** | [`integration/element-matrix-cli.test.mjs`](integration/element-matrix-cli.test.mjs) | `agon create`; asserts each element round-trips into sim-config / initial-state / spec |
| **Ladder: author, build, run** | [`integration/complexity-ladder.test.mjs`](integration/complexity-ladder.test.mjs) + [`fixtures/scenarios/complexity-ladder/`](fixtures/scenarios/complexity-ladder/) | escalating T0 to T3 fixtures through the full pipeline |
| **Scenarios: play and check rules** | [`simulations/`](simulations/) | levels run headless and checked against rules that always hold |

Run: `pnpm run test:vitest -- tests/integration/element-matrix-cli.test.mjs`
· `pnpm run test:vitest -- tests/integration/complexity-ladder.test.mjs`

## Element coverage

| Element | Asserted |
|---|---|
| Every affinity kind, on a hazard | round-trips to `sim-config.layout.data.hazards[].affinity.kind` |
| Every affinity expression, on a hazard | round-trips to `spec…levelGen.hazards[].expression`; which of them a hazard may use is still an open question, so a second test records what the CLI does without judging it |
| Every motivation, on a delver | round-trips to `spec.authoring.request.objects[].attributes` |
| Every vital key | present and well formed on actors; the budget maximizer rescales sizes, so exact values are not asserted |
| Room sizes | `small ≤ medium < large` on the grid |
| Resource permanence modes | wire into the spec; the retired V1 loot keys are rejected |

What each motivation does in play is specified in `tests/personas/actor/`.

### Complexity ladder
| Tier | Intent |
|---|---|
| T0 smoke | one room, hazard, delver and warden |
| T1 medium | several rooms, mixed motivations, a hazard |
| T2 stress | every affinity, all four expressions, actors with several affinities, three large rooms |
| T3 budget edge | a tiny budget and a heavy roster: `create` succeeds and `budget-receipt.status` is `denied` |

## Negative coverage
- Unknown affinity kind: `ok:false` with explained errors.
- Hazard coordinates beyond a small room's interior: `ok:false`.
- Retired resource keys: rejected.
