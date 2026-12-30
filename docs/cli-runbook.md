# CLI Runbook

The CLI is a Node adapter over the shared runtime command kernel. It uses fixture-backed adapters by default and the
synchronous `core-ts` package for simulation. Every command and flag is in
[`packages/adapters-cli/README.md`](../packages/adapters-cli/README.md); the package installs the same command as
`npx agon`.

## Setup

```bash
pnpm install
pnpm run test
```

## Make a level, play it, run it, check it

```bash
node packages/adapters-cli/src/cli/agon.mjs create --room "size=medium;count=2" \
  --delver "count=1;affinity=fire;motivation=user_controlled" --warden "count=1;affinity=dark;motivation=defending" \
  --tactic auto --out-dir /tmp/agon/level
node packages/adapters-cli/src/cli/agon.mjs play --dir /tmp/agon/level                       # play it (add --web for a browser tab)
node packages/adapters-cli/src/cli/agon.mjs run --sim-config /tmp/agon/level/sim-config.json \
  --initial-state /tmp/agon/level/initial-state.json --ticks 20 --out-dir /tmp/agon/run      # play it headless
node packages/adapters-cli/src/cli/agon.mjs inspect --tick-frames /tmp/agon/run/tick-frames.json --out-dir /tmp/agon/inspect
node packages/adapters-cli/src/cli/agon.mjs replay --sim-config /tmp/agon/level/sim-config.json \
  --initial-state /tmp/agon/level/initial-state.json --tick-frames /tmp/agon/run/tick-frames.json --out-dir /tmp/agon/replay
node packages/adapters-cli/src/cli/agon.mjs content-id --file /tmp/agon/level/sim-config.json
```

- `create` prints the level's price and refuses one that cannot be built. `--check-winnable` adds a proof that a level
  with no opponents can be won, and `--require-winnable` fails the command unless it can.
- `replay` writes `replay-summary.json`; `match` says whether the run reproduced, and `firstMismatch` where it did not.

## Design with an agent

A harness session changes a level through four steps, and each step is checked and priced by the engine:
`harness observe`, `harness propose`, `harness validate`, `harness commit`. `harness run` lets a model take the steps,
and `harness replay` repeats a saved failure with no model. See the `harness` section of the CLI README.

## Fixture Adapters

Use fixture flags to keep runs deterministic:

```bash
node packages/adapters-cli/src/cli/agon.mjs solve --scenario "two actors conflict" --solver-fixture tests/fixtures/artifacts/solver-result-v1-basic.json
node packages/adapters-cli/src/cli/agon.mjs ipfs --cid bafy... --json --fixture tests/fixtures/adapters/ipfs-price-list.json
node packages/adapters-cli/src/cli/agon.mjs blockchain --rpc-url http://local --address 0xabc --fixture-chain-id tests/fixtures/adapters/blockchain-chain-id.json --fixture-balance tests/fixtures/adapters/blockchain-balance.json
node packages/adapters-cli/src/cli/agon.mjs llm --model fixture --prompt "hello" --fixture tests/fixtures/adapters/llm-generate.json
```

## Validation

```bash
pnpm run test
pnpm run sim:sweep
```
