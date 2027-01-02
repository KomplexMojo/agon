# adapters-cli — CLI Adapters

`adapters-cli` provides Node-based command-line tools that exercise runtime artifacts and
support deterministic workflows (solve, run, replay, inspect). These CLIs are **adapters**:
they do not contain core simulation logic and they do not mutate `core-ts` state directly.

This package exists to enable automation, debugging, and batch execution outside the UI.

Minimum-install baseline:
- the default author/build/preview/run workflow is expected to work without live IPFS,
  blockchain, or Ollama services;
- the TypeScript core is synchronous and does not require a binary build step;
- adapter demos remain fixture-first so they can be exercised offline.

---

## How to Read This README

Start with the workflow map below, then jump to the command family you need. The long command examples later in the file are reference material; they intentionally preserve exact CLI invocations for automation and regression checks.

| Need | Start with | Produces |
| --- | --- | --- |
| Author a room, delver, warden, hazard, or resource | `create`, `configure`, `room-plan`, `delver-plan`, `warden-plan` | `spec.json`, `bundle.json`, `sim-config.json`, `initial-state.json` |
| Build from an existing BuildSpec | `build` | Canonical persisted handoff artifacts |
| Run or replay deterministic simulation artifacts | `run`, `replay` | TickFrames, effects log, run summary, final world state |
| Inspect prior outputs | `show`, `content-id`, `diff`, `runs list`, `inspect`, `narrate` | Structured summaries and narrative artifacts |
| Use LLM planning with captured inputs | `llm-plan`, `scenario`, `llm` | Captured LLM artifacts plus build/run outputs |
| Exercise external adapters directly | `ipfs`, `blockchain`, `llm`, publish/load variants | Adapter response artifacts |

## Typical Local Workflow

1. Author or build a scenario into artifacts.
2. Inspect `bundle.json` and `manifest.json`, or load them in the UI.
3. Run the scenario from `sim-config.json` and `initial-state.json`.
4. Inspect, narrate, diff, or replay the emitted TickFrames.

The default output root is `artifacts/runs/<runId>/<command>`, which keeps each command stage readable and chainable.

## Scope

CLI adapters:
- Construct runtime artifacts (IntentEnvelope, PlanArtifact, SimConfigArtifact, TickFrame, SolverRequest, etc.).
- Invoke adapter modules and emit artifacts for ports (e.g., solver, telemetry, persistence).
- Produce deterministic logs suitable for replay.

They do **not**:
- Embed simulation rules (those live in `core-ts`).
- Replace personas (they act as a driver and record artifacts for downstream personas).

---

## `agon-persona` — run one persona standalone

A second entry point alongside `agon`. Artifact in, artifact out, one process:

```bash
agon-persona <persona> --in <spec.json> --out <result.json>
agon-persona <persona> < spec.json > result.json      # stdin/stdout when --in/--out are absent
```

`<persona>` is one of `orchestrator`, `director`, `configurator`, `actor`,
`allocator`, `annotator`, `moderator`.

| Flag | Meaning |
|---|---|
| `--in <path>` | `agon/PersonaInvocation` artifact (default: stdin) |
| `--out <path>` | `agon/PersonaResult` artifact (default: stdout) |
| `--help` | Usage; exits 0 without reading input |

**It is a first-class entry point, not a test harness** — it happens to be used
heavily by the G1 CLI-differential tests, whose mechanism is to capture the inputs
the production path handed a persona, run the persona standalone on those same
inputs, and compare the artifacts. A mismatch means glue computed a different
answer than the owning persona would have. Independently of that it buys
per-persona golden fixtures, single-persona replay, and the ability to bisect a bad
build by running one persona in isolation.

The envelope pair is defined in `packages/runtime/src/contracts/artifacts.ts`
(`PERSONA_INVOCATION_SCHEMA` / `PERSONA_RESULT_SCHEMA`) and maps 1:1 onto the
persona `advance({phase, event, payload, tick})` signature, so no persona code
changed to add this.

```jsonc
{ "schema": "agon/PersonaInvocation", "schemaVersion": 1,
  "meta": { "id": "…", "runId": "…", "createdAt": "…", "producedBy": "…" },
  "persona": "allocator",
  "clock": "2026-07-29T00:00:00.000Z",   // REQUIRED — never defaulted
  "state": null,                          // null is the only supported value today
  "seed": null,                           // actor only
  "priceList": null,                      // allocator only
  "invocation": { "phase": "observe", "event": "budget", "payload": {}, "tick": 0 } }
```

Two rules the CLI enforces, both to stop silent degradation:

- **`clock` is required and never defaulted.** 28 persona factories default to a real
  wall clock, so a caller that forgets to inject one still "works" while determinism
  quietly degrades (finding PX.3). Here it is mandatory.
- **A non-null `state` is refused, not ignored.** No persona can yet be rebuilt from
  its own `view()` — every factory takes a state *label*, not a context (finding
  PX.4) — so resuming is impossible and pretending otherwise would be worse than
  failing. `restore(view)` is planned; until then the CLI rejects the input.

Invalid input exits non-zero with a structured JSON error on stderr listing **every**
problem, not just the first. The result carries `subscribed`, which distinguishes
"this persona does not subscribe to that phase, so no round ran" from "a round ran
and changed nothing" — each persona subscribes to only some tick phases (the
Director to `decide` alone). Working fixtures for all seven live in
`tests/fixtures/persona-cli/`.

---

## CLI Commands

Where the code lives (#862): `src/cli/agon-impl.mjs` holds only the `COMMANDS` table, `executeCommand` and
`main`; each command family has a file under `src/cli/commands/` (`build`, `run`, `authoring`, `plans`, `llm`,
`external`, `sandbox`, `inspection`, `scenario`, `play`), with helpers two families share in `shared.mjs`,
`authoring-shared.mjs` and `run-shared.mjs`.

Default output layout: `artifacts/runs/<runId>/<command>`. Older layouts
(`artifacts/build_<runId>`, `artifacts/<command>_<timestamp>`) can be preserved
by passing `--out-dir`.

### Structured stdout contract
The automation-facing authoring and execution commands emit exactly one JSON object line to stdout on success:
`build`, `create`, `configure`, `room-plan`, `hazard-plan`, `resource-plan`, `delver-plan`, `warden-plan`, `run`, `inspect`, `narrate`, `llm-plan`, `scenario`, `show`, `content-id`, `diff`, and `runs list`.

Success shape:
```json
{"ok":true,"command":"create","runId":"run_123","outDir":"/abs/path/artifacts/runs/run_123/create","actorIds":["delver_1"],"roomIds":["room_1"],"artifactPaths":{"spec":"/abs/path/.../spec.json","bundle":"/abs/path/.../bundle.json","manifest":"/abs/path/.../manifest.json","telemetry":"/abs/path/.../telemetry.json","sim_config":"/abs/path/.../sim-config.json","initial_state":"/abs/path/.../initial-state.json","resource_bundle":"/abs/path/.../resource-bundle.json"}}
```

Notes:
- `artifactPaths` contains absolute paths for the emitted artifacts that exist for that command.
- Default build-like commands persist the canonical handoff plus transport files; use `--emit-intermediates` to also persist request/plan/solver/capture sidecars.
- `actorIds` and `roomIds` are included when they can be derived from the emitted or input artifacts.
- Incidental human-readable logs are written to stderr or suppressed so stdout remains machine-parseable.

Error shape:
```json
{"ok":false,"command":"create","error":"create requires at least one authored object via --room, --floor-tile, --hazard, --delver, or --warden."}
```

Errors still exit non-zero.

### `build`
Agent-only builder that consumes a single JSON build spec and emits the canonical persisted
handoff for downstream personas. By default it writes `spec.json`, the budget triplet when
present, `sim-config.json`, `initial-state.json`, `resource-bundle.json`, `bundle.json`,
`manifest.json`, and `telemetry.json`. A spec with a level but no `budget` is priced against the
Allocator's reference budget (2500 tokens), so it still gets a price list and receipt (#276); only a
spec that brings its own receipt and no budget is taken as already priced. `--emit-intermediates` additionally writes `intent.json`,
`plan.json`, solver artifacts, and captured-input sidecars. Manifest/bundle include a filtered
`schemas` list for emitted artifacts.
Every build's `telemetry.json` carries `data.solverDecisions` (#299): one entry per solver-hosted
decision (object placement, and budget fit for `llm-plan --budget-loop`), each with its `domain`,
`decision` (`solver` when the solver's answer was used, or it stopped at its limit and the level was refused, `fallback` when the persona's characterized
fallback answered, `none` when no search was posed), the `status` and `reason` behind it (e.g.
`deferred` / `solver_domain_unavailable`), and the solver's `objectiveValues` when it answered.
Every build command hosts the solver (`build`, `llm-plan`, `create`, `configure` and the `*-plan`
commands, #296); `AGON_SOLVER_ENGINE=fixture` turns it off, and a placement then reports
`fallback (solver_domain_unavailable)`. `AGON_SOLVER_RECORD=<file>` appends every solver answer to `<file>` as a JSON line `{ key, result }` (keyed by runtime `ports/solver.js#solverAnswerKey`) without changing it; the phone app build uses it so the browser, which has no solver, replays z3's placement (#557).
Build specs may include `adapters.capture` entries for ipfs/blockchain/llm; provide fixture paths
for deterministic runs (live network requires `AGON_ALLOW_NETWORK=1`).

### `llm-plan`
Runs the Orchestrator LLM session against a scenario fixture or freeform text and emits build outputs
plus a captured LLM artifact for replay. Requires `AGON_LLM_LIVE=1` to query the LLM.
If `AGON_LLM_LIVE` is off, scenario mode falls back to the scenario's `summaryPath` fixture. Text mode can
still run offline by using `--fixture` or the default stub summary fixture.
Fixture responses are required unless `AGON_ALLOW_NETWORK=1` or the base URL is local.
Strict mode (`AGON_LLM_STRICT=1`) disables repair/sanitization; contract errors fail the
flow but still emit a capture artifact with `payload.errors`.
In live mode, single-pass llm-plan requires at least one room and one actor; missing
entries trigger a repair pass before failing. If the summary does not match catalog
entries, llm-plan reruns a catalog-focused repair pass and fails if still unmatched.
Budget loop mode (`--budget-loop` or `AGON_LLM_BUDGET_LOOP=1`) runs a multi-phase
layout-only → actors-only loop with remaining budget hints and stop reasons
(`done`, `missing`, `no_viable_spend`). Each phase is captured as a distinct
`CapturedInputArtifact` with `payload.phase` and deterministic phase-indexed ids.
llm-plan requires a total budget (`--budget-tokens` or scenario `budgetTokens`) to be set.
Layout tile costs come from the Allocator's price list — `base-costs.json` prices both
`tile_floor` and `tile_hallway` at 1 token, and `tile` items in a supplied price list
override those. There is no separate default table: the one that used to live in
`contracts/domain-constants.js` disagreed with `base-costs.json` about hallways (1 vs 3)
and was deleted in CR.9 M5. **Hallway tiles are charged.** They were counted and then
zeroed before pricing, so a level's connectors were free; a medium room card's minimum
spend is now 64 tokens (48 room floor + 16 connector) rather than 48.
Budget pools can be customized with `--budget-pool id=weight` (repeatable) and
`--budget-reserve N` to reserve tokens before pooling. Defaults are
player=0.2, layout=0.4, wardens=0.4, resource=0.0.
Multi-phase fixtures can be provided as a JSON array or as `{ "responses": [...] }`
to feed sequential LLM responses.

Inputs/outputs:
- Input: `--scenario path` (E2E scenario JSON with catalog + summary paths) or
  `--text`/`--prompt` + `--catalog` for direct freeform mode, plus `--model`,
  optional `--goal`/`--budget-tokens`, `--fixture` for deterministic responses,
  `--run-id`, `--created-at`, optional `--budget-pool`/`--budget-reserve`,
  optional `--emit-intermediates`.
- Output dir: `artifacts/runs/<runId>/llm-plan` by default, or `--out-dir`.
- Outputs: `spec.json`, optional `budget.json`, `price-list.json`, `budget-receipt.json`,
  `sim-config.json`, `initial-state.json`, `resource-bundle.json`, plus `bundle.json`,
  `manifest.json`, `telemetry.json`.
- `--emit-intermediates` additionally persists `intent.json`, `plan.json`,
  `budget-allocation.json` (budget loop), and `captured-input-llm-*.json`.

### `scenario`
Single natural-language entrypoint that composes `llm-plan --text`, `run`, and `inspect`
into one deterministic pipeline for automation callers. It also supports `--from-run <runId>`
to resume from a prior run's emitted `sim-config.json` and `initial-state.json` without manual
path wiring. It stays in the CLI adapter layer and reuses the existing command kernel
implementations for each stage.

Inputs/outputs:
- Input: either `--text` + `--catalog`, optional `--model`, `--goal`, `--budget-tokens`,
  `--base-url`, `--fixture`, optional budget-loop flags, `--created-at`; or `--from-run <runId>`
  to reuse prior stage outputs discovered under `artifacts/runs/<runId>/*`; or
  `--sim-config <path> --initial-state <path>` (both required) to replay a level by its files,
  which is how the MCP server replays a level made earlier in its session. All modes accept
  `--ticks`, `--seed`, optional `--run-id`, and `--out-dir`.
- Output dir: `artifacts/runs/<runId>` by default, or `--out-dir` as the pipeline root.
- Outputs: `llm-plan/spec.json`, `llm-plan/sim-config.json`, `llm-plan/initial-state.json`,
  `run/tick-frames.json`, `run/effects-log.json`, `run/run-summary.json`, and
  `inspect/inspect-summary.json`. In `--from-run` mode the scenario summary also includes
  `source_sim_config` and `source_initial_state`.

### `show`
Queries a prior run and prints a structured summary of the generated actors, rooms, artifacts,
and budget spend. This is the read-only follow-up command for automation callers that need to
inspect what a previous run created without rerunning the pipeline.

Inputs/outputs:
- Input: `--run-id <runId>`.
- Stdout: structured JSON including `runId`, `actors[]`, `rooms[]`, `artifactPaths{}`, and
  `budgetSpend`. Each `commands[]` entry whose `telemetry.json` records solver decisions carries
  `solverDecisions`, the one-line summary (e.g. `placement: fallback (solver_domain_unavailable)`). A `run --from-run` directory writes no `sim-config.json`/`initial-state.json`;
  its actors and rooms are read from the level embedded in its `bundle.json`.
- Error: structured JSON error when the requested run directory does not exist under the selected
  output root.

### `content-id`
Prints local content ids (#923): `sha256:<64 hex>` of an artifact's canonical JSON, the same whatever
its key order. Read-only; nothing is uploaded.

- `--file <path>`: any artifact JSON. Stdout: `{ ok, command, contentId, schema, schemaVersion }`.
- `--run-id <id>`: a stored run. Stdout: `level` with a `ContentRef` each for `sim-config.json` and
  `initial-state.json`, and `receipt` with one for the `budget-receipt.json` beside them, or null. For
  a run played from another run's level (`run --from-run`), which has no level files of its own, the
  refs come from its `run-proof.json`.
- `meta` is part of the id: two builds of one level are equal only with the same `--run-id` and `--created-at`.

### `diff`
Compares two previously recorded runs without rerunning the pipeline. It reuses the same
artifact discovery rules as `run --from-run`: source `sim-config.json` / `initial-state.json`
come from the resolved run source directory, while `tick-frames.json` and `run-summary.json`
come from the highest-priority execution stage under each run (`run`, then `replay`, then
other run-like stages). A run made with `run --from-run <level>` holds no level files of its
own, so its level comes from the copy embedded in that stage's `bundle.json`; two plays of one
level can be compared directly.

Inputs/outputs:
- Input: `--run-a <runId>` and `--run-b <runId>`.
- Stdout: structured JSON including per-run tick totals, effect totals and damage totals, and per
  actor: whether it was present, `vitalsA`/`vitalsB` (as the level starts), `finalVitalsA`/`finalVitalsB`
  (after the last tick, null when the run recorded no board) and `damageReceivedA`/`damageReceivedB`.
- `divergesAtTick` is the first tick on which the runs did something different: an action, a refusal,
  an effect, or anything on the board after it. `divergence.difference` names the first field, as
  `{ path, a, b }`.
- Damage is what others' casts and fields took from an actor, over all its vitals, net per tick and
  before regeneration, as the battle log records it. What an actor spends itself is not damage. It is
  null for a run that recorded no battle log.
- Error: structured JSON error when either run directory is missing or no comparable run outputs
  can be found.

### `runs list`
Lists prior runs from the output root with their status, inputs, and key outputs in newest-first
order. This is the index command for automation callers that need to enumerate recent runs before
drilling into a specific `runId` with `show`. A command folder that cannot be read (a file that is not JSON) is
listed with `status: "unreadable"` and an `error` naming the file; the other runs are listed as usual.

Inputs/outputs:
- Input: optional `--limit N`, `--since <ISO date>`, and `--out-dir`.
- Stdout: JSON array of run summaries sorted newest-first:
  `[{runId, createdAt, command, actorCount, roomCount, ticks, outDir}]`
- `--limit N` caps the number of returned runs.

### `play`
Shows or plays a level in the terminal UI (`packages/ui-ascii`), which it launches as a separate
program; adapters-cli never imports it.

```bash
node packages/adapters-cli/src/cli/agon.mjs play --dir <create-out-dir>         # interactive
node packages/adapters-cli/src/cli/agon.mjs play --from-run <runId> --keys "dd."  # scripted: print the final screen
node packages/adapters-cli/src/cli/agon.mjs play --level trap-rooms --json        # { ok, level, turns, status, screen, launch, warnings? }
```

Inputs/outputs:
- One level source: `--dir` (an `agon create --out-dir` or run directory), `--from-run <runId>`,
  `--sim-config` + `--initial-state`, or `--level <bundled name>`; none plays the bundled levels in order.
- With no `--keys` and no `--json` the UI takes the terminal until the player quits (it needs a TTY).
- `--logical-keys '["ArrowUp","Enter","d"]'` (also `play-session`, and `logicalKeys` on the MCP play tools) plays keys by name, after `--keys`: the arrows, `Shift+` arrows (sprint), `Enter`, `Tab`, `Escape`, `Space`, or any single character.
- `--keys` applies keys without a terminal and prints the final screen; `--json` prints the structured
  result instead, `launch` being the command to play that level interactively. `--color`/`--no-color`
  pass through. Fog of war is always on for play; `--no-fog` is a debug view of the whole map, `--window N` sets the play window (odd, default sized to the terminal) and `--no-window` shows the whole board instead (scripted and MCP runs always do). MCP: `agon_play_ascii`.
- A level is played as written. Delvers or wardens below the viability floor, and a level with no Allocator
  budget receipt (not built by `agon create`, #279), are reported as `warning:` lines on stderr, and as `warnings`
  with `--json`.
- `--realtime <ms>` (interactive play only) passes a turn every `<ms>` milliseconds while the player waits; `t` toggles it
- `--web` plays in a browser tab instead of the terminal, served on `http://localhost:8765` (`--port <n>` to change; `--lan` also serves the local network for a phone on the same Wi-Fi and prints its address; `--debug` adds the analysis console, for evaluation only: every actor in full, the field per tile, an event log); not with `--keys`/`--json`
  in game. Play is turn-based by default (#291).
- `--record <path>` saves the played commands as a `CapturedInputArtifact`; `--replay <path>` re-runs a saved
  game on its level, then play continues (both pass through to the UI; see `packages/ui-ascii/README.md`).
- `--keys` takes the game's own keys (see `packages/ui-ascii/README.md`), including the affinity keys:
  `i` then a digit equips (or unequips), Tab and `+`/`-` there run an equipped affinity at fewer stacks, `f` or a slot's digit then Tab/Enter casts, `g` takes loot.
  For example `--keys "i1ff"` equips the first affinity and casts it at the nearest actor in sight.

### `play-session`
A game that lasts across calls, for a caller that is not at a terminal (the MCP tools
`agon_play_start`, `agon_play_act`, `agon_play_view`, `agon_play_legal`, `agon_play_switch`, `agon_play_order`, `agon_play_advance`, `agon_play_tick`,
`agon_play_end`). The game is kept in
`artifacts/play-sessions/<name>.json` (`--session`, default `game`; `AGON_PLAY_SESSIONS_DIR` moves it) as a
player `CapturedInputArtifact` that names its level, so it survives a restart and replays exactly. Each call
re-runs it in the terminal UI, applies the call's seat change, commands and keys, and saves it again.

```bash
agon play-session start --session g --dir <create-out-dir>            # or --from-run / --sim-config + --initial-state / --level
agon play-session act --session g --keys "dd" --commands '[{"kind":"cast_affinity","params":{"targetId":"W1"}}]'
agon play-session switch --session g --actor D2                       # seat another party member; free
agon play-session order --session g --actor D3 --strategy follow:D1:2  # new standing orders; one turn
agon play-session advance --session g --ticks 20 --until orders_done  # let orders play out
agon play-session tick --session g --actor-commands '{"W1":{"kind":"wait"},"H2":{"kind":"wait"}}'  # one tick for several ai_controlled actors (#680)
agon play-session view --session g --save artifacts/games/g.json      # look, and keep a copy
agon play-session legal --session g                                   # `legal`: commands the seat can try now
agon play-session end --session g                                     # final board; removes the live file
agon play-session start --session g2 --load artifacts/games/g.json    # reopen a copy
```

- Output: `{ ok, action, name, session, level, turns, status, active, party, aiControlled?, orders?, inSight, legal, battleLog, results?, hud, screen, saved?, ended? }`.
  `party` is every actor authored `user_controlled` (the actors a player may seat); an actor authored `ai_controlled` (any role, hazards too) may also be seated, commanded and ordered by an AI through the same tools and is listed under `aiControlled`. Both lists give each actor a short label
  (`D1`, `D2`), position, motivations and status; `legal` is the commands the seat can try now (#653; a step or sprint through a cell out of sight carries `unseen: true`, since a barrier can stand there unseen and core refuses it with ActorCollision, #672; a move onto or across a trap or a pickup is offered, and its label names it, #1007; so is a move through a barrier the seat raised itself, #1044), `legalNote` appears when stamina is why no step is offered (what a step costs, soak included, what you have, what waiting gives back, #671), `battleLog` the last 20 lines of the Annotator's battle log for the seat, newest last; `inSight` is every other actor and trap the seated actor sees now (an actor your side has hit adds `condition: { band, age, struckVital?, struckBand? }`, how hurt it looked (and the armour or other vital the hit wore down) and how many ticks ago, `unknown` once faded; never its vitals, #692; a fighter that does not cast because its casts do nothing to someone adds `holdsBack: { reason, targetId, targetLabel }`, #1180),
  with labels and motivations (the stack that explains how each acts on its own).
- `--actor <id|label>` seats a party member before anything is played; a companion or warden answers `not_playable`
  in `results`. `--commands` is a JSON array of `{ kind, params?, actorId? }` (the play commands `move`, `wait`,
  `equip_affinity`, `unequip_affinity`, `cast_affinity`, `raise_barrier` (a push raising barriers into an empty tile, `params.target {x,y}`, #460), `take`) or `{ kind: "switch", actorId }`; actor ids and
  targets may be labels, and `actorId` commands that member without seating it. Commands run before `--keys`.
  Every command but a switch is one turn for the whole level.
- `order --actor <id|label> --strategy <s>` gives a party member, or a companion (a `friendly` actor on the seated actor's side), a new
  strategy (compact goals, JSON or a `.json` file, as `strategy=` on `create` below; ids may be labels). Giving it is
  the seated actor's turn and taking it the ordered actor's, so one turn passes. A hostile, or an actor on your side that is not `friendly`, answers `not_yours`; a
  malformed strategy `invalid_strategy` with the reason. `orders` in the output lists every actor following a
  strategy: the goal it is on (`doing`, `goal` of `goals`) and its status (`active`; `searching`, target out of
  sight; `stalled`, with a reason; `done`; `ignored`, its thinking motivation does not reach the strategy).
- `advance [--ticks n] [--until orders_done|contact]` lets the level run up to `n` ticks (default 1, or 50 with
  `--until`): the seated actor follows its own strategy if it has one, else waits. It stops early once every
  strategy is done, stalled or ignored (`orders_done`), or a hostile comes into a party member's sight (`contact`),
  or when the level ends for the seat (`exited`, `defeated` or `won`);
  `results[0]` is `{ ticks, stoppedBy }`. `--commands` takes `{ kind: "order", actorId, strategy }` and
  `{ kind: "advance", ticks?, until? }` too.
- `start` refuses a name that is running; the others refuse a name that is not, and take no level options.
  `view` and `end` play nothing.
- Every call also writes `artifacts/play-sessions/hud.txt`, one line about the seated actor, which
  `scripts/play/statusline.mjs` prints as a Claude Code status line (opt in from your own settings).

**Watching a run.** `--watch` shows a run `agon run` recorded instead of playing a level, in the same UI, tick by tick:

```bash
node packages/adapters-cli/src/cli/agon.mjs play --watch --dir <run-out-dir>              # interactive: left/right step, [ ] jump, q quits
node packages/adapters-cli/src/cli/agon.mjs play --watch --from-run <runId> --tick 5 --json # { ok, tick, maxTick, level, status, screen, launch }
```

- The run is `--dir` (an `agon run --out-dir`, or an `artifacts/runs/<runId>` directory) or `--from-run <runId>`
  (under `artifacts/runs`). `--tick` opens at that tick (default 0); `--keys` takes the watch keys
  (`.`/`l` next tick, `,`/`h` previous, `[`/`]` first/last).
- Every actor and trap is drawn where the run recorded it at that tick (no fog), with the HUD following the
  actor the game would seat as the player (`@`). The board is the runtime run viewer's (`runner/run-viewer.js`),
  read from the run's recorded registry snapshots; nothing is re-simulated.
- `agon tick state|forward|backward` and the MCP tick tools (`agon_show_state`, `agon_tick_forward`,
  `agon_tick_backward`) draw their `ascii` field this way: it is this screen at the cursor tick, without the key help.
  MCP: `agon_play_ascii` with `watch: true`.

### `create` / `configure`
Generic additive agent-facing authoring commands that normalize freeform text plus
structured object flags into an inline `AgentCommandRequestArtifact`, compile that
request into `BuildSpec`, and run the existing deterministic build/configurator flow.
These commands do not replace `room-plan`, `hazard-plan`, `resource-plan`,
`delver-plan`, `warden-plan`, `build`, or `configurator`; they provide a
single multi-object entrypoint for automation callers.

`--hazard` is the canonical affinity-danger input. CLI output uses
`HazardArtifact` and `hazard` terminology throughout.

Inputs/outputs:
- Input: optional `--text`, repeatable `--room`, `--floor-tile`, `--hazard`,
  `--resource`, `--delver`, `--warden`, `--place`, `--tactic`, `--objective` and `--favour`, optional `--seed`, `--goal`, `--dungeon-affinity`,
  optional `--budget-tokens`, optional `--budget` + `--price-list`, plus standard
  `--run-id`, `--created-at`, `--out-dir`.
- With no budget input (no `--budget-tokens`, `--budget`, or budget in the text), the Allocator's reference
  budget applies (`levelAuthoring().referenceBudgetTokens`, 2500 tokens), recorded as source `allocator_default`.
  Every level is priced and gets a receipt; a level that does not fit is refused (#274).
- `--budget-tokens` is a hard cap for agent-authored spend. If `--text` or `--goal` also says
  `budget <N> tokens`, and/or `--budget` supplies `budget.tokens`, all values must agree or
  the command fails validation.
- `--grade <H..S>` (`grade` on `agon_create`, #422) builds at a difficulty grade, H (easiest) to S (ultra hard): the
  Allocator's grade table (`base-costs.json`) sets the budget (H 1,000 · G 1,350 · F 1,800 · E 2,350 · D 3,100 ·
  C 4,100 · B 5,450 · A 7,100 · S 9,450) and the dungeon/delver split (50/50 at H and G, rising to 80/20 at S),
  applied to the pools so the delver pool holds the delver share. An unknown grade is refused, naming the known
  ones. The grade is stamped on the level (`meta.cost.grade` on the sim-config and the other build artifacts, and
  on the budget receipt), shown in the play header (`Agon — <level> (grade C)`) and echoed in the result as
  `grade: { grade, budgetTokens, dungeonPercent, delverPercent }`. An explicit `--budget-tokens` still wins and is
  reported as `grade.budgetOverride`. Primordial's `bash scripts/game/playtest.sh <scenario> --grade C` builds a
  playtest at that grade and records it in the report.
- `--floor-tile` format: `count=<n>[;id=<id>]`
- Positioned `--hazard` format: `x=<n>;y=<n>;affinity=<kind>[;expression=<kind>][;stacks=<range>][;intensity=<n>][;blocking=<true|false>][;id=<id>][;vitals=<vital>:<max>:<regen>|<vital>:<current>:<max>:<regen>,...]`
  Hazard `x`/`y` are room-relative offsets into the first declared room's interior.
  Level generation maps them to absolute grid coordinates; persisted
  `sim-config.json` hazards carry the mapped absolute coordinates. Coordinates
  outside the room interior are rejected with a structured `hazard_outside_room`
  error. `blocking=true` hazards are valid on floor tiles and do not count toward
  the `--floor-tile` walkable target. A blocking hazard only seals the
  spawn-to-exit route when it has no durability to lose (durability max 0);
  a destroyable one is passable, so it never causes `path_obstruction` (#297).
- In multi-room requests, the `--floor-tile` budget is distributed across all
  declared rooms. Budgets below the minimum viable interior per room are
  rejected instead of leaving declared rooms uncarved.
- `--hazard` format: `affinity=<kind>;expression=<push|pull|emit|draw>;proximityRadius=<n>[;stacks=<range>][;intensity=<n>][;mana=one-time:<amount>|regen:<current>:<max>:<regen>][;durability=one-time:<amount>|regen:<current>:<max>:<regen>][;id=<id>]`
  Produces a `HazardArtifact` written to `hazard-<n>.json` in the output directory.
- `--resource` format: a resource carries a **vital payload**, an **affinity payload**, or both.
  - Vital payload: `permanenceMode=<consumable|level|permanent>;vital=<health|mana|stamina>;delta=<n>[;regen=<n>][;id=<id>]`
    Through MCP (`agon_create`), a structured resource may also give the vital as the actor-style map,
    `vital: { health: { delta: 10 } }` (or `vitals:`), which is spelled as the flat fields above. One vital per
    resource, and the map takes only `delta`, `regen` and `permanenceMode` (#185).
  - Affinity payload: `affinity=<fire|water|earth|wind|growth|decay|corrode|fortify|light|dark>;expression=<push|pull|emit|draw>;stacks=<n>;mana=<n>[;manaRegen=<n>][;id=<id>]`
  - `slots=<n>` (slot-unlock loot) is retired and refused (Darren, 2026-10-30): an actor equips at most three
    affinities and carries the rest as a pack.
  - Legacy: `tier=<level|permanent>;stat=<vitalMax|vitalRegen|affinity|affinityStack|pushExpression>;delta=<n>;dropRate=<n>[;id=<id>]`

  Produces a `ResourceArtifact` (schemaVersion 4) written to `resource-<n>.json` in the output directory.

  **Taking.** Walking onto a resource takes nothing. A living delver or warden spends its turn on a
  `take` action, from the resource's tile or any of the eight around it. Each payload is a separate
  holding with its own `take`, and the first actor to claim one gets it.

  **Affinity payload.** The affinity goes into the actor's pack; using it takes an `equip`. What it
  brings depends on what the actor already holds of the same affinity and expression:
  - **Nothing:** it gains the affinity at the payload's `stacks`, with `mana` as a charge of its own.
    Casts and upkeep pay from that charge, not from the actor's mana. With `manaRegen=0` (or omitted)
    the grant is **temporary**: it is gone once its charge cannot pay for another use. With
    `manaRegen>0` it is **permanent**: the charge refills, up to `mana`.
  - **One from an earlier pickup, with its charge:** stacks, charge and regen add up in one entry, which
    lasts or runs out as a whole.
  - **One of its own, paid from its mana:** it gains the stacks only, and keeps them. The payload's
    `mana` and `manaRegen` are not used. An actor at water+1 that takes a water+2 resource stays at water+3.

  There is no tier or permanence flag on the affinity payload.

  **Vital payload.** It applies at once. `permanenceMode` governs the `delta` only (`consumable` raises
  the actor's current vital; `level`/`permanent` raise its max). `regen` is a third, independent grant handed
  over on top, whatever the mode — `vital=health;delta=5;regen=2` means "+5 health now and +2
  health per tick from now on". A granted vital regen is permanent, and `delta` may be omitted
  when `regen` is given (a regen-only resource).

  **Cost.** Resources are charged against the build budget by the price list, using `resource_*`
  items that carry a free-floating premium (`round(1.5 × base)`) — a resource grants power to
  whoever takes it, unlike a hazard, which only threatens and pays no premium. An affinity payload pays it
  too, for its base, expression, range, intensity, mana and mana regen (#1043). Placing the resource adds 6 tokens
  for its body. So the permanent water+2 resource below costs 211 tokens and the temporary one 186. The budget is
  what limits how many a level can afford; there is deliberately no hard per-level cap.

  ```bash
  # Temporary water affinity — held until its 50 mana cannot pay for another use
  node packages/adapters-cli/src/cli/agon.mjs resource-plan \
    --resource "affinity=water;expression=emit;stacks=2;mana=50" --budget-tokens 5000

  # Permanent water affinity — regen refills the pool, so it never expires
  node packages/adapters-cli/src/cli/agon.mjs resource-plan \
    --resource "affinity=water;expression=emit;stacks=2;mana=50;manaRegen=5" --budget-tokens 5000

  # Heal 5 now and regenerate 2/tick forever, plus a fire affinity, from one resource
  node packages/adapters-cli/src/cli/agon.mjs resource-plan \
    --resource "permanenceMode=consumable;vital=health;delta=5;regen=2;affinity=fire;expression=push;stacks=1;mana=20" \
    --budget-tokens 5000
  ```
- `--delver` accepts `goals=max_mana[:<priority>],mana_regen[:<priority>]` to record qualitative
  vitals goals as optimization directions over the existing deterministic vitals and regen cost model.
- Affinity range and intensity (#340): in `affinities=<kind>:<expression>:<range>:<intensity>` the third part
  is the range (how far a cast reaches, or a field's radius) and the optional fourth is the intensity (strength;
  default 1). A hit is the expression's base × intensity² (push/pull 2, emit/draw 1). A hazard takes the same pair as
  `stacks=<range>;intensity=<n>`. Example: `affinities=fire:push:6:2` throws a fireball 6 tiles for 2 × 2² = 8.
- `--delver` and `--warden` accept `recipe=<name>` (#715): a named configuration from the Configurator's catalogue
  (`agon recipes` lists them), expanded into `affinity`, `affinities` (range and intensity), `equip` (every affinity) and
  `vitals` as if typed, then authored and priced like any spec. Fields the spec writes win: `vitals=` entries replace
  the recipe's vital by vital, `affinities=` replaces its affinities and equip order, `equip=`/`affinity=` replace
  theirs. `kind=<kind>` sets a `{K}` recipe's kind (`recipe=spellward;kind=water`). A warden keeps the recipe's first
  two affinities and the result's `warnings` say what was left out. An unknown name is refused, naming the known ones:
  ```bash
  agon create --grade F --room "size=medium;count=3" --delver "recipe=shadowblade;motivation=user_controlled" --warden "recipe=lantern-bearer"
  ```
- `--delver` and `--warden` accept `strategy-recipe=<name>` (#719): one of the Actor's strategy recipes (`agon recipes
  --kind strategy`), written in as the spec's `strategy=` plus the motivations it needs: its posture (aggressive
  recipes are `attacking`), its mobility when it names one, and `strategy_focused` (none for a `user_controlled` or
  `ai_controlled` actor, which already follows tactics). An explicit `motivation=` kind in one of those families
  must fit, or the spec is refused naming both; a role default that does not fit gives way. It cannot sit beside
  `strategy=`. No new price: the added motivations are priced as usual.
  ```bash
  agon create --grade F --room "size=medium;count=3" --delver "recipe=sapper;strategy-recipe=structure-breaker"
  ```
- `--delver` and `--warden` accept `slots=<n>` and `equip=<kind>:<expression>[:<stacks>],...`. `slots` sets how many
  affinities the actor can equip at once, from 1 to its preset (delver 3, warden 2; core caps any actor at 3). Buying
  slots above the preset is retired (Darren, 2026-10-30): affinities past the slots are held as a pack, and equipping
  one in play takes a turn and puts the oldest equipped one back. `equip` lists its starting equips in equip order; each
  must be an affinity the actor holds (`affinities=`, else its `affinity` at the default expression), and `:<stacks>`
  runs it at fewer stacks than it holds. Any mix may be equipped, opposite emits included. The Configurator validates
  both and writes the actor's `affinitySlots`, `activeAffinityKey`, `equippedAffinityKeys` and `equippedAffinityStacks`.
  An actor given `equip=` starts with exactly that list equipped, and with none at all when `equip=` is left out. When
  the list leaves a held attack (a harmful kind's push, pull, emit or draw) in the pack while a slot is still free, `agon
  create` prints a `warning:` line and adds it to the JSON result's `warnings` (#722); the level is still built:
  ```bash
  node packages/adapters-cli/src/cli/agon.mjs create --room "size=small;count=1" \
    --delver "count=1;affinity=earth;affinities=earth:push:3,growth:emit:1,corrode:draw:1,fire:pull:1;equip=earth:push:2,growth:emit"
  ```
- `--place` (repeatable, `place` on `agon_create`) asks for placement as relationships, solved by the Configurator's
  placement search: `<subject>[;near=<target>:<d>][;far=<target>:<d>][;count=<n>][;onRoute|offRoute][;spread|clump]`.
  The subject is `hazard|resource|delver|warden:<id|n|*>` (an id, a 1-based number, or all of that kind); a target
  is `spawn`, `exit`, `room:<id>` or one hazard, resource, delver or warden. Distances are king moves; a room counts
  from its nearest cell. `count=<n>` with `near=` means at least n of the subjects; `onRoute` is a cell every
  spawn-to-exit route passes; `spread`/`clump` push the subjects apart or draw them together. A delver or warden
  named in a constraint is placed by the search instead of being seated by the usual rules. The result's
  `placementReport` lists how each constraint held; one that cannot hold refuses the level, naming it.
  ```bash
  node packages/adapters-cli/src/cli/agon.mjs create --room "size=medium;count=2" \
    --hazard "id=trap1;affinity=fire;expression=emit;stacks=2;proximityRadius=1" \
    --delver "count=1;affinity=wind;motivation=exploring+user_controlled" \
    --warden "count=3;affinity=earth;motivation=stationary" \
    --place "hazard:trap1;near=exit:1" --place "warden:*;near=hazard:trap1:2;count=2"
  ```
- `--tactic` (repeatable, `tactics` on `agon_create`) asks for a placement tactic: `<ambush|retinue|minefield|shrine|torch|boss_room|maze>[;key=value...]`.
  The Director reads it and refuses an unknown tactic, naming the known ones; the list rides in the plan
  (`directives.tactics`) and the BuildSpec (`plan.hints.tactics`), and the result echoes it as `tactics`. Each tactic
  gets a row in `placementReport`. A creature a tactic seats keeps off the cells round every resource, so the resource's
  cage closes, unless `--place` puts it there; with too little room for that the level still builds and the row's `note`
  names who stands there (#1186). `ambush[;guards=<n>][;resources=<n>][;room=<id>][;visible=true]` (#398) puts that
  many of the level's resources (default 1) in a room (`room=`, else one picked from the seed, never the entry room)
  and seats that many of its wardens (default 2) there out of sight of the room's doorways; `visible=true` seats them
  in the open within 2 of the loot instead. A room that can't hide them all hides what fits and the row says so
  (`hidden`, `note`). `retinue[;leader=<warden id>][;size=<n>]` (#400) gives the leader (default: the first warden
  no `--place` constraint names) `size` minions (default 3) seated within 2 of it. Each minion's loadout comes from the
  affinity table by role, in order: *shield* emits the leader's kind; *support* pushes the restoring kind for the
  leader's defeat vital; *striker* uses the leader's kind in the first harmful expression the leader lacks. Minions
  are ordinary wardens (the leader's motivations, floor vitals with no health or durability regen, #1173) priced by the Allocator; a retinue the warden share
  can't afford shrinks and its row says so (`leader`, `minions: [{ id, role }]`, `note`).
  `minefield[;room=<id>][;hazards=<n>][;range=<n>][;kinds=<kind>+<kind>...]` (#418) fills one room on the
  spawn-to-exit route (`room=`, else picked from the seed) with `hazards` emit hazards (default 4) of range `range`
  (default 1), seated in a cluster across the short way through, none touching another, and every one far enough from
  a safe line (doorway to doorway along the room's edge) that its field has faded to nothing there, by core's falloff.
  One free resource sits in the minefield as the reward. Kinds are drawn from the affinity table's damaging kinds by
  the seed, no two opposite, unless `kinds=` names them. A minefield needs no `--hazard`: the tactic adds the hazard
  share, the Allocator prices the hazards from it, and one it can't afford shrinks. The row has `room`,
  `hazards: [{ id, kind }]`, `reward`, `safeLine: { length, from, to, clearance, cells }`, `shortRoute: { length }`, `note`.
  `shrine[;room=<id>][;count=<n>][;range=<n>][;kinds=<kind>+<kind>...]` (#486) seats `count` emit hazards (default 1)
  of range `range` (default 1) whose field restores a vital, in a room the spawn-to-exit route does not pass through
  (`room=`, else picked from the seed; a route room when the level has no other), near the room's centre and touching
  no other hazard. Kinds are drawn from the affinity table's restoring kinds by the seed unless `kinds=` names them;
  `kinds=` must name restoring kinds. A shrine that restores health is reported as a healing well. Like a minefield it
  needs no `--hazard`: the Allocator prices it from the hazard share, and one the share can't afford is dropped. The row
  has `room`, `hazards: [{ id, kind }]`, `shrines: [{ id, kind, restores, name }]`, `note`.
  `boss_room[;leader=<warden id>][;room=<id>][;size=<n>][;minions=<n>][;hazards=<n>][;resources=<n>][;bypass=true]` (#983)
  shapes the level: before anything is carved, one room is made larger than every other by `size`
  steps (1 to 4, default 1; two tiles a side each), and `leader` (default: the free warden the Allocator prices highest)
  is seated in it with `minions` like a retinue's, `hazards` emit hazards of the leader's kind and `resources` of the
  level's own loot (all default 0). `room=` picks it, else the seed picks a middle room. `bypass=true` adds a way from
  spawn to exit that avoids the room, and no divider, cage or blocking hazard is put on it; it does not limit the boss's reach
  or pursuit. The floor is paid from the rooms share: a room it can't afford shrinks and the row says so. One per level.
  The row has `room`, `dimensions`, `leader`, `minions`, `hazards`, `resources`, `avoidable`, `note`. It changes nothing in a
  level that does not ask for it.
  `maze[;loops=<1-6>][;dead_ends=<0-6>]` (#985) adds winding halls to the carved level, so there is more than one way
  through it. Each of the `loops` (default 2) goes around a room every route must pass, then links rooms that are a long
  walk apart; `dead_ends` (default 0) are short blind halls. No divider, cage or blocking hazard is put on the ways
  around. The rooms share pays for the floor: what it can't afford is dropped, dead ends first, and a `--floor-tile` budget
  leaves none to add. The row has `halls: [{ from, to }]`, `deadEnds`, `avoidable` and `mustPass` (the rooms between
  entry and exit a delver can and cannot stay out of), `note`. It does not stop a warden giving chase. One per level; not in `auto`.
  Any `room=` takes a room id or a role: `entry`, `exit`, `centre` (the room nearest the middle, #983) or `between`, the middle room of those the route crosses (#949;
  the layout draws ids per seed). `--place` takes the same roles (`near=room:between:0`). `kind=<affinity>` (#956) themes a
  tactic to one kind: what a minefield, shrine or retinue adds, and which of the level's wardens an ambush picks. A
  retinue's leader keeps its own affinities, and an unnamed leader is a warden of that kind when there is one.
  `torch` (#906) seats cheap light fixtures in a room: `wall=<n>` (2) against its walls, `standing=<n>` (1) inside it,
  `range=<n>` (1), `room=<id>`, `burn=<turns>` (2: turns lit per full pool), `sustain=1` (regen pays the upkeep, so a woken torch stays lit; costs more, #917). Each is a small light emit hazard that dims when its mana runs out and refills; priced from the hazard share. Not in `auto`.
  `--tactic auto` (alone; #401) lets the Director pick the mix from the build seed: a minefield and a shrine (#531) need
  nothing in the level (a minefield does nothing without a room with two doorways), a retinue needs a warden, an ambush a warden and a resource, each with a seeded size (a shrine's `count` is 1 or 2), and about two thirds of the mixes with no retinue and a warden to spare have a boss room (#983). The result's `tactics` lists the picks.
  `--tactic llm` (alone; #402) asks a model for the mix instead, telling it each warden's id, affinity and token cost (#983) (`--fixture` replays a recorded reply; live needs
  `AGON_LLM_LIVE=1`, with `--model`/`--base-url`). The Director refuses unknown tactics and the Configurator checks params
  and the wardens and resources the plan claims; no model, a failed call or an invalid reply falls back to the seeded
  pick. The result's `tacticPlan` says which decided (`decidedBy: llm|seeded`, `reasons`, the model's `response`), and
  `tactics` replays the build with no model.
- `--actors llm` (`actors: "llm"` on `agon_create`; #721) asks a model for the level's delvers and wardens from `--text`.
  The prompt lists every configuration recipe with its Allocator cost per role and one sentence, and the strategy
  recipes; the reply is spec strings (or objects of spec fields) such as `recipe=shadowblade;motivation=user_controlled`.
  They join any typed `--delver`/`--warden` and are parsed the same way, so an unknown recipe is refused. `--fixture`
  (`actorFixture`) replays a recorded reply; live needs `AGON_LLM_LIVE=1`. No model or an unreadable reply is an error,
  there is no seeded cast to fall back to, and it cannot share a fixture with `--tactic llm`. `actorPlan` in the result
  holds the specs, so typing them as `--delver`/`--warden` rebuilds the level with no model.
  `--objective` (repeatable, `objectives` on `agon_create`; #867) sets what the level asks of the player, in place of
  the default (reach the exit): `kind=<reach_exit|defeat|survive|collect|escort|within>[;id=<id>][;required=false]`
  plus the kind's params, `role=<role>` or `actorIds=<a>,<b>` (defeat), `ticks=<n>` (survive, within), `count=<n>`
  and optional `holdingKind=vital|affinity` (collect), `actorId=<id>` (escort). The Configurator refuses an objective
  the built level cannot satisfy, naming it; the SimConfig carries the list and the play session reports it.
  `--favour "room=<id|entry|exit|between|centre>;kind=<affinity>;by=<k>"` (repeatable, `favour` on `agon_create`; #302)
  seats the cheapest emitters that make every open cell of a room favour a kind: its strongest emit there beats the
  opposite kind's by `k` in intensity. They are ordinary hazards paid from the hazard share. The result's `fieldReport`
  has a row per room: `applied`, `emitters`, `tokens`, and `holds`, judged on the finished level, with the `short` cells
  when it does not. A condition that cannot be met or paid for adds nothing and is warned about, not refused; so is a
  role this layout has no room for, and a second kind opposed to one the room was already made to favour. A room id the
  level lacks is refused. An open cell is one the delver can walk to without opening a barrier. Like a hazard tactic,
  the option opens a hazard share, which narrows the others: a tight budget can be denied with it and not without. The
  emitters reach a delver on any cell of the room, a minefield's `safeLine` included.
  `--check-winnable` (`checkWinnable`; #304) reports under `winnable` whether the delver can reach the exit alive:
  `winnable` with a `plan` of play commands, `not_winnable` with `binding` (`health`, `mana`, `stamina`, `blockers`,
  `turns`, `walls`), or `deferred` with a reason, most often `other_actors_act`: a level with wardens or companions is
  not judged. A level that cannot be won often comes back `deferred` (`search_bound`) rather than `not_winnable` when
  there are barriers to chip at, by the delver's attack or by a hazard's field in reach (#991), since every partial hit
  is one more state to try. The check refuses nothing, and it is opt-in because it can add 5 to 15 seconds. `bindingTogether` marks limits that must
  be lifted together; `bindingIncomplete` says the search for what binds ran out first.
  `--require-winnable` (`requireWinnable`) refuses the level unless the answer is `winnable`, `deferred` included.
  `--seed N` (`seed` on `agon_create`) fixes the build seed; a tactic with no `--seed` draws one, and the result reports
  it as `seed`, so the same flags plus `--seed` rebuild the level exactly. `--place` also takes `outOfSight=room:<id>`:
  a cell no doorway of that room can see, by core's line of sight.
  ```bash
  node packages/adapters-cli/src/cli/agon.mjs create --room "size=medium;count=2" \
    --resource "permanenceMode=consumable;vital=health;delta=5;id=loot" \
    --warden "count=2;motivation=defending" --tactic "ambush;guards=2" --seed 7
  ```
- Authored `vitals=` on `--delver` and `--warden` are kept as written (#371): the movement and cast floors fill only
  a stamina regen or mana pool left at 0. A value you set that a floor still raises (a pool below one step, a vital
  below the viability floor of max 10 and regen 1, a delver's regen written as 0) is listed in the result's `vitalsReport` as `{ actorId, vital, field, set, built, floor }`.
  A warden's health or durability regen written as 0 is kept, so an enemy can be made not to heal, and costs nothing
  (#1173); its mana regen is still raised to 1. Leave the regen empty (`health:20:`) to get the floor's 1.
  A vital written exactly as the default (`health:1:0`, `mana:0:0`, `stamina:0:0`, `durability:1:0`) counts as unset.
  A held push or pull that costs more mana than the actor's mana max can never be cast; it is kept, warned on stderr,
  and listed in the result's `unaffordableCasts` as `{ actorId, affinity, range, intensity, mana, manaMax }` (#732).
- A trap (`--hazard`, or one a tactic adds) whose emit or draw costs more mana a turn than its mana max can
  never stay lit. It is kept, warned about on stderr and listed in the result's `unpayableTraps` as
  `{ actorId, affinity, range, intensity, upkeep, manaMax }` (#1185). A trap with no `mana=` has a max of 0.
- `--delver` and `--warden` accept `strategy=`: standing orders each actor the card makes follows on its own turns.
  Compact goals run in order: `reach:exit|reach:<x>/<y>`, `defeat:<id>`, `take:<id>`, `guard:<id>[:radius]`,
  `follow:<id>[:distance]`, `lead:<id>[:distance]` (to the exit), `hold:<x>/<y>:<ticks>`, `survive[:distance]`.
  JSON `{ goals, tactics? }` (inline or a `.json` file) adds tactics, `{ when, do }` rules checked first each turn.
  `goal_oriented` actors follow the goals, `strategy_focused` and `user_controlled` the tactics too; any other actor
  ignores it. The level keeps strategies in `initial-state.json` under `strategies`, keyed by actor id; the result's
  `strategyReport` lists ignored parts (reported, never refused). A target id the level lacks is refused (#1187). Strategies are free;
  the thinking motivation is what is priced.
  ```bash
  node packages/adapters-cli/src/cli/agon.mjs create --room "size=medium;count=2" \
    --delver "count=1;id=hero;affinity=light;motivation=user_controlled" \
    --delver "count=5;id=pal;affinity=earth;motivation=exploring+goal_oriented;strategy=follow:hero-1:2"
  ```
- Every field that names an actor (`escort=`, `leader=`, `strategy=` targets, `--tactic`'s `leader=`, `--place`'s
  `delver:`/`warden:`, `--objective`'s `actorId=`/`actorIds=`) takes the spec's own `id=` (`guard`) or the built id
  (`guard-1`). A spec `id=` with `count` above 1 is refused, naming its actors (#1187).
- `--delver` and `--warden` accept `escort=<id>[:<distance>]` for an `escorting` actor (#251): the ally it keeps near
  and within how many tiles. Leave the id out (`escort=:3`) to keep the default ally, the playable delver; leave the
  distance out for the default, 2. The level keeps escorts in `initial-state.json` under `escorts`, keyed by actor id;
  an ally that is not another actor in the level, or a distance below 1, is refused. `escorting` is priced like
  `patrolling` (3).
  ```bash
  node packages/adapters-cli/src/cli/agon.mjs create --room "size=medium;count=2" \
    --delver "count=1;id=hero;affinity=light;motivation=user_controlled" \
    --delver "count=1;id=pal;affinity=growth;motivation=escorting;escort=hero-1:2"
  ```
- `--delver` and `--warden` accept `leader=<id>` (#408): the actor this one is a minion of. Each turn, after affinity
  upkeep, the leader pays the Allocator's minion upkeep (1 mana per living minion); one it cannot pay lapses that
  minion's bond, so it takes no orders and runs its own motivations until the leader's mana is full again. An escort's
  ally is its leader unless `leader=` names another, and a retinue's minions are bound to their leader. The level keeps
  the bonds in `initial-state.json` under `leaders`, keyed by minion id; a leader that is not another actor in the
  level, or bonds that loop, are refused.
- `--delver` and `--warden` accept `temperament=<n>` (#675), a whole number 0 or more: how adventurous the actor's pick
  among the tactics that fire is. At 0 (the default) it takes the first, as before; above 0 it draws among all of
  them from its seeded coin, earlier ones likelier, so the same seed replays the same. Moves stay ranked as before.
  The Allocator charges n² × 5 tokens (`actor_temperament`). The level keeps it under `temperaments` in
  `initial-state.json`, keyed by actor id.
- `--delver` accepts `minions=<role>[+<role>...]` (roles `shield`, `support`, `striker`; `count=1` only): the delver
  leads a retinue of that many minions, added after any `--tactic` mix (so `--tactic auto` takes them too). The
  Configurator derives each loadout from the delver (a shield emits its kind, a support pushes the restoring kind
  for its health, a striker its kind in a harmful form it lacks); each minion is a delver at the viability floor
  with one slot, `escorting` + `friendly` + `goal_oriented` (it follows the leader and takes orders), seated beside it, and priced from
  the delver share. A striker has `strategy_focused` instead, which costs more, and strikes a hostile within two tiles until it is given an order (#1117). A role the delver cannot fill (no affinity kind) is left out and the tactic row says so.
  ```bash
  node packages/adapters-cli/src/cli/agon.mjs create --room "size=medium;count=2" \
    --delver "count=1;id=hero;affinities=fire:emit:2,fire:push:3;equip=fire:emit;motivation=user_controlled;minions=shield+support"
  ```
- Hard constraints are recorded separately from optimization goals in the embedded authoring request under `spec.json`.
  The current contract treats total budget as a hard constraint and maximize-spend / mana goals as
  optimization directions for later fulfillment waves. A hard budget alone does not imply
  `maximize_budget_spend`; that goal is recorded only when the user explicitly asks for maximize/full-budget behavior.
- Budgeted room/delver requests now fail deterministically when no valid configuration exists.
  Hard-budget failures report `insufficient_budget`; explicit hard-requirement clashes report
  `conflicting_requirements` and name the blocking constraints.
- `create` records `command.action = "author"` in `spec.authoring.request`; `configure` records
  `command.action = "configure"` while preserving the same deterministic parsing rules.
- Output dir: `artifacts/runs/<runId>/create` or `artifacts/runs/<runId>/configure` by default.
- Outputs: `spec.json`, optional `budget.json`, `price-list.json`, `budget-receipt.json`,
  `sim-config.json`, `initial-state.json`, `resource-bundle.json`, plus `bundle.json`,
  `manifest.json`, `telemetry.json`.
- `--emit-intermediates` additionally persists `request.json`, `intent.json`, `plan.json`,
  and sidecars such as `spend-proposal.json`.

### `harness` (#931)

A design-time harness session: an agent (or you, verb by verb) designs a level and the engine decides.

```bash
agon harness observe  --session design
agon harness propose  --session design --args '{"room":[{"size":"small","count":1}],"budgetTokens":600}'
agon harness validate --session design --change-id <changeId>
agon harness commit   --session design --change-id <changeId> --verdict-id <verdict meta.id>
agon harness run      --session design --request "a small vault guarded by two wardens" --provider ollama --model qwen3.5:9b [--base-url http://127.0.0.1:11434]
agon harness run      --session design --request "..." --fixture tests/fixtures/harness/recorded-replies-v1-one-room.json
agon harness run      --session design --request "..." --provider ollama --model qwen3.5:9b --export scenarios/vault.json   # a failed or denied run is saved as a regression scenario
agon harness replay   --scenario scenarios/vault.json   # no model: reproduced (still fails), fixed (engine now does better), diverged (look)
agon harness end      --session design
```

- `commit` and `run` answer with the receipt's totals by category; `--full-receipt` returns every priced line (#955).
- A proposal **adds to** the committed level (#953): name only what is new. Lists run on, single values (`budgetTokens`, `seed`) take the latest given, and the whole level is built and priced again, so rooms may move and the budget is the total. `propose --replace` starts the level over. A second build within one `run` corrects that run's first.
- The session lives in `artifacts/harness-sessions/<name>.json` (or `AGON_HARNESS_SESSIONS_DIR`), so the verbs work across calls.
- `validate` is the `agon create --dry-run` build: the verdict carries `valid`, the engine's `errors`, the Allocator's `price` and `budget`, and `ask` (a question for the person when the request names nothing to build or is over budget).
- `commit` builds only a change its verdict approved on the current state (`stale` otherwise) and writes the level as `agon create` would, under `artifacts/runs/<levelRunId>/create`; play it with `agon play --from-run <levelRunId>`.
- `run` is the agent loop: a model of your choice (`--provider ollama|claude|claude-code --model ...`, live only with `AGON_LLM_LIVE=1`) or recorded replies (`--fixture`). `claude` uses the Anthropic SDK's credentials. `claude-code` (#940) runs the signed-in `claude` CLI headless, so a Claude plan works without an API key (model `haiku`, `--effort low` by default); its transport is logged as `claude-code-cli`, so compare its runs only with each other.
- Every build is dry run first. A refusal is feedback that uses none of the 3 build attempts (`--max-turns`) and is marked `free` in `turns`, so `firstSuccessTurn` still says whether the first call built. There is no separate check tool and no final check (`--final-check` turns it on). Caps: 10 model rounds, 100k tokens, 20 minutes. The output logs the provider, model, policy and per-round timing.
- The model cannot set output paths, ids, file reads or live sub-models: those arguments are dropped.
- `--export <file>` (#935) saves a run that failed, was denied, or only passed after a refusal as an `agon/HarnessScenario`: the request, tools, policy, the model's replies in order, what the run did, and the engine version, provider and model that produced it. A run that passed first time, or ended on a model error, writes nothing. `replay` sends the recorded replies through the current engine with no model and builds nothing on disk; `status` is `reproduced` (the same failure), `fixed` (the engine now does better) or `diverged`. Compare accuracy only between runs of the same model and policy (`source.policyId`), and read pass@1 and pass@3 apart (`expect.firstSuccessTurn`).

### `recipes` / `recipe`

The recipe catalogue (#716, tracker #726). Configuration recipes are the Configurator's named actor
configurations; each row carries the Allocator's quote of its expansion as a delver (`user_controlled`)
and as a warden (`defending`), and its attack/defence/support mix from the affinity table.

```bash
node packages/adapters-cli/src/cli/agon.mjs recipes                       # name, delver cost, archetype, roles, affinities
node packages/adapters-cli/src/cli/agon.mjs recipes --role support --json # only recipes with a support slot
node packages/adapters-cli/src/cli/agon.mjs recipe spellward --role warden --kind water --json
```

`recipe <name>` prints the expansion for `--role` (default delver): vitals, affinities with range and
intensity, equip order, what a warden's two slots leave out (`dropped`), and the price line items.
MCP twins: `agon_recipe_list` (`kind`, `role`) and `agon_recipe_show` (`name`, `role`, `kind`). Use a name as
`recipe=` in a `--delver`/`--warden` spec (see `create` above). An MCP object spec's `affinities` entries
now carry `intensity` too.

Placement tactics (#956): `agon recipes --kind tactic` lists what each tactic adds at its default size and its price for
every kind it can be of, quoted from the same composition the build uses (a boss room or a maze adds only floor, priced when the level is built); `agon recipe retinue --kind water` lists each
addition. Use the row's `spec` as a `--tactic`.

Strategy recipes (#719) are the Actor's: `agon recipes --kind strategy` lists each with its postures, mobility
and whether it is a `z3-candidate`; `agon recipe kite --json` shows its goals and tactics, the kit it expects
(`requires`) and what the list version leaves out (`limits`). They have no price of their own. Use a name
as `strategy-recipe=` in a spec.

### `build-level`

Builds a level from recipes (#1242). `agon build-level --grade C --delver recipe=shadowblade --seed 3 --provider ollama --model <m>` lets a model look recipes up (`recipes_find`, `recipe_show`) and choose one per layer (entry, threat, reward, final) by id (`config:tank`, `encounter:lit-halls`); `--choices <file>` supplies the choices instead and calls no model. The Configurator assembles a single `agon create` request with the maximizer; the Allocator fits it to the dungeon share of the grade budget first, and the host backs choices off in a fixed order (extras, counts, reward, threat, entry; never the final layer) and retries without the maximizer if a pool is over-spent. Flags: `--grade --delver --seed --provider --model --base-url --fixture --choices --budget-tokens --request --run-id --created-at --out-dir --check-challenge`, and `--price-currency --price-input-per-mtok --price-output-per-mtok --price-source` for money. Money is `known:false` without rates (never zero). It writes the level outputs plus `build-plan.json`, `build-usage.json` and `build-cost.json`. `--check-challenge` reports `winnable`, `not_winnable`, `bounded` or `deferred`. `agon recipes --kind encounter` lists the composite encounter recipes. The first prompt carries a shortlist per layer (#1257): the best fits for the delver that the grade's dungeon share can hold, so a build often needs no look-up round; the look-up tools still reach every recipe.

### Built levels

`playtest-scenarios.json` also holds `builtLevels` (#1262): levels a model built with `build-level`, stored as grade, delver, seed and the committed recipe choices, so they rebuild with no model call and the same `planId`. `loadBuiltLevels()` lists them and `builtLevelArgs(level, choicesPath)` gives the `agon build-level --choices` arguments (both on `@agon-engine/engine/authoring`). The current eight come from Haiku 5.5, Sonnet 5.6 and Opus 5.6 at grades H, D and S (seed 11, delver `recipe=shadowblade`); `tests/simulations/built-levels.test.mjs` replays each.

### Scenario authoring example

Author scenarios with `create` and play them with `play`. Actor motivations used by the
sandbox path are `attacking`, `defending`, and `stationary`. Authored actors also
accept `motivation=random` (deterministic seed-derived movement), which `create`
persists into the emitted initial state.

```bash
node packages/adapters-cli/src/cli/agon.mjs create --room "size=medium;count=1" --delver "count=1;affinity=fire;motivation=attacking;vitals=health:10:10:0,mana:10:10:0,stamina:10:10:0" --warden "count=1;affinity=dark;motivation=defending;vitals=health:6:6:0,mana:6:6:0,stamina:6:6:0"
```

Agent workflow notes:
- `spec.authoring.request` is the canonical normalized copy of the freeform request plus parsed object flags.
- `bundle.json` and `manifest.json` are the handoff point into the UI `Diagnostics -> Preview -> Run` flow.
- `Preview` can render generated room images for room-only requests without a binary build step.
- `Build And Load Game` in the UI remains stricter than plain preview: the authored card set still needs at least 1 room, 1 delver, and 1 warden before `Run` is considered playable.
- Authoring, bundle review, and Preview all use the synchronous TypeScript core path.

### Playtest scenarios

`src/cli/playtest-scenarios.json` is the named-level catalogue the scenario sim suite, the LLM sims and the
recipe and power ladders play, and the game's playtest launcher and phone app build from (Darren, 2026-11-06,
#744: one list, so the level a person plays and the one a sim plays are the same). `src/cli/playtest-scenarios.mjs`
turns a scenario and a seed into `agon create` arguments: `scenarioArgs`, `createArgs`, `playerDelverSpec`,
`affinitiesForSeed` (the seed fills `{A}`/`{B}` with one opposed pair, `{C}`/`{D}` another, `{T1}`/`{T2}` two
trait-bearing kinds), `fillFocus`, `traitsInPlay`, plus `AGON_CLI`, the `agon` entry the levels are built with. It is
part of the published API, on `@agon-engine/engine/authoring` (the module is not an import path of its own, #1233).

### `room-plan`
Builds a `BuildSpec` directly from Room authoring flags (no hand-edited JSON required) and
runs the standard build pipeline. This is the Room-first parity command for UI card authoring.

Inputs/outputs:
- Input: one or more `--room` flags (repeatable), optional `--goal`, `--dungeon-affinity`,
  optional `--budget-tokens`, optional `--budget` + `--price-list`, plus standard `--run-id`,
  `--created-at`, `--out-dir`.
- `--room` format: `size=<small|medium|large>;count=<n>`
- Room sides by size: small 3-5, medium 5-8, large 8-12 (the default is medium). A room that
  holds hazards is at least medium, so entrance, exit and hazards fit.
- Rooms carry no affinity (#263); place affinity in a room with `--hazard`.
- `--budget` and `--price-list` can be supplied together to emit `budget-receipt.json`
  from room-plan runs.
- If `--goal` includes a budget phrase such as `budget 400 tokens`, it must agree with
  `--budget-tokens` and any provided `BudgetArtifact`.
- If the hard budget cannot cover the minimum valid room that preserves the requested size/affinities,
  `room-plan` fails with a deterministic `insufficient_budget` explanation instead of silently degrading the room.
- Output dir: `artifacts/runs/<runId>/room-plan` by default, or `--out-dir`.
- Outputs: `spec.json`, optional `budget.json`, `price-list.json`, `budget-receipt.json`,
  `sim-config.json`, `initial-state.json`, `resource-bundle.json`, plus `bundle.json`,
  `manifest.json`, `telemetry.json`.
- `--emit-intermediates` additionally persists `intent.json` and `plan.json`.

### `hazard-plan`
Builds a `BuildSpec` directly from Hazard authoring flags and runs the standard
build pipeline. This is the first-order hazard command for configuring hazard
cards and hazard-only budget checks without routing through mixed-object authoring.

Inputs/outputs:
- Input: one or more `--hazard` flags (repeatable), optional `--goal`,
  `--dungeon-affinity`, optional `--budget-tokens`, optional `--budget` +
  `--price-list`, plus standard `--run-id`, `--created-at`, `--out-dir`.
- `--hazard` format: `affinity=<kind>;expression=<push|pull|emit|draw>;proximityRadius=<n>[;stacks=<range>][;intensity=<n>][;mana=one-time:<amount>|regen:<current>:<max>:<regen>][;durability=one-time:<amount>|regen:<current>:<max>:<regen>][;id=<id>]`
- A budgeted run uses an explicit hazards-only allocation pool, so hazard base,
  affinity, and vital spend are capped against hazards instead of rooms or actors.
- Output dir: `artifacts/runs/<runId>/hazard-plan` by default, or `--out-dir`.
- Outputs: `spec.json`, optional `budget.json`, `price-list.json`,
  `budget-receipt.json`, `hazard-<n>.json`, `sim-config.json`,
  `initial-state.json`, `resource-bundle.json`, plus `bundle.json`,
  `manifest.json`, `telemetry.json`.
- `--emit-intermediates` additionally persists `intent.json` and `plan.json`.

### `resource-plan`
Builds a `BuildSpec` directly from Resource authoring flags and runs the standard
build pipeline. This is the first-order resource command for configuring resource
cards and resource-only budget checks without routing through mixed-object authoring.

Inputs/outputs:
- Input: one or more `--resource` flags (repeatable), optional `--goal`,
  `--dungeon-affinity`, optional `--budget-tokens`, optional `--budget` +
  `--price-list`, plus standard `--run-id`, `--created-at`, `--out-dir`.
- `--resource` format: `permanenceMode=<consumable|level|permanent>;vital=<health|mana|stamina>;delta=<n>[;id=<id>]`, or legacy `tier=<level|permanent>;stat=<vitalMax|vitalRegen|affinity|affinityStack|pushExpression>;delta=<n>;dropRate=<n>[;id=<id>]`
- A budgeted run uses an explicit resources-only allocation pool, so resource
  grants are capped against resources instead of actor or shared spend.
- Output dir: `artifacts/runs/<runId>/resource-plan` by default, or `--out-dir`.
- Outputs: `spec.json`, optional `budget.json`, `price-list.json`,
  `budget-receipt.json`, `resource-artifact-<n>.json`, `sim-config.json`,
  `initial-state.json`, `resource-bundle.json`, plus `bundle.json`,
  `manifest.json`, `telemetry.json`.
- `--emit-intermediates` additionally persists `intent.json` and `plan.json`.

### `delver-plan`
Builds a `BuildSpec` directly from Delver authoring flags (no hand-edited JSON required) and
runs the standard build pipeline. This is the direct delver parity command for CLI card authoring.

Inputs/outputs:
- Input: one or more `--delver` flags (repeatable), optional `--goal`, `--dungeon-affinity`,
  optional `--budget-tokens`, optional `--budget` + `--price-list`, plus standard `--run-id`,
  `--created-at`, `--out-dir`.
- `--delver` format: `count=<n>;affinity=<kind>;motivation=<kind>[+<kind>...][;id=<id>][;affinities=<kind>[:<expression>[:<range>[:<intensity>]]],...][;vitals=<vital>:<max>:<regen>,...|<vital>:<current>:<max>:<regen>,...][;setup-mode=<auto|user|hybrid>][;goals=max_mana[:<priority>],mana_regen[:<priority>]][;slots=<n>][;equip=<kind>:<expression>[:<stacks>],...][;strategy=<goals>|<json>|<file.json>][;escort=<id>[:<distance>]][;leader=<id>][;temperament=<n>][;recipe=<name>[;kind=<kind>]][;strategy-recipe=<name>]`
- If `affinity` is omitted, it falls back to `--dungeon-affinity`; with neither, the actor has no affinity (#263).
- If `motivation` is omitted, default is `attacking`.
- `motivation` takes one kind per family, joined with `+` (or `,`): one mobility kind, one posture
  kind, one cognition kind, plus `user_controlled`, e.g. `motivation=exploring+attacking`. Two kinds
  from one family (`exploring+patrolling`) are refused with the Configurator's reason. The
  `motivation=` key itself is given once per spec; repeating it is rejected.
- Only a delver authored `user_controlled` is playable (`agon play` seats it as `@`); every other
  delver acts on its own motivations. A delver authored `friendly` is a companion: it keeps with its
  allies and takes orders in play. Nothing is tagged playable or friendly automatically.
  `user_controlled` is priced by the Allocator at the dearest autonomous motivation stack + 1, and a
  playable actor is costed for movement stamina because its player moves it.
- A vital whose regen is above its max is built and priced as asked, but regen never fills past max, so the
  excess buys nothing. `create` prints a `warning:` line per such vital on stderr and lists them as
  `cost.wastedRegen` (`{ subjectId, vital, regen, usableRegen, wastedTokens }`) in its JSON.
- `--budget` and `--price-list` can be supplied together to emit `budget-receipt.json`
  from delver-plan runs.
- Delver `goals=` values are optimization directions only; they do not bypass the existing
  deterministic cost model or introduce a parallel config system.
- If explicit vitals conflict with requested affinities or movement support, `delver-plan` fails with
  `conflicting_requirements`; if the hard budget cannot cover the minimum valid delver, it fails with `insufficient_budget`.
- Output dir: `artifacts/runs/<runId>/delver-plan` by default, or `--out-dir`.
- Outputs: `spec.json`, optional `budget.json`, `price-list.json`, `budget-receipt.json`,
  `sim-config.json`, `initial-state.json`, `resource-bundle.json`, plus `bundle.json`,
  `manifest.json`, `telemetry.json`.
- `--emit-intermediates` additionally persists `intent.json` and `plan.json`.

### `warden-plan`
Builds a `BuildSpec` directly from Warden authoring flags (no hand-edited JSON required) and
runs the standard build pipeline. This is the direct warden parity command for CLI card authoring.

Inputs/outputs:
- Input: one or more `--warden` flags (repeatable), optional `--goal`, `--dungeon-affinity`,
  optional `--budget-tokens`, optional `--budget` + `--price-list`, plus standard `--run-id`,
  `--created-at`, `--out-dir`.
- `--warden` format: `count=<n>;affinity=<kind>;motivation=<kind>[+<kind>...][;id=<id>][;affinities=<kind>[:<expression>[:<range>[:<intensity>]]],...][;vitals=<vital>:<max>:<regen>,...|<vital>:<current>:<max>:<regen>,...][;slots=<n>][;equip=<kind>:<expression>[:<stacks>],...][;strategy=<goals>|<json>|<file.json>][;escort=<id>[:<distance>]][;leader=<id>][;temperament=<n>][;recipe=<name>[;kind=<kind>]][;strategy-recipe=<name>]`
- If `affinity` is omitted, it falls back to `--dungeon-affinity`; with neither, the actor has no affinity (#263).
- If `motivation` is omitted, default is `defending`.
- For a warden an AI is to seat, command or give orders to during play, include `ai_controlled` in its `motivation` (e.g. `ai_controlled+defending`); it costs more tokens (#969). A seated actor can also order a `friendly` ally on its own side.
- `motivation` follows the same one-per-family `+` rule as `--delver`; the `motivation=` key itself is given once per spec.
- `--budget` and `--price-list` can be supplied together to emit `budget-receipt.json`
  from warden-plan runs.
- Output dir: `artifacts/runs/<runId>/warden-plan` by default, or `--out-dir`.
- Outputs: `spec.json`, optional `budget.json`, `price-list.json`, `budget-receipt.json`,
  `sim-config.json`, `initial-state.json`, `resource-bundle.json`, plus `bundle.json`,
  `manifest.json`, `telemetry.json`.
- `--emit-intermediates` additionally persists `intent.json` and `plan.json`.

## Agent authoring contract

The canonical additive contract for agent-friendly CLI authoring is
`agon/AgentCommandRequestArtifact` (schema version `1`). This milestone
defines the contract and taxonomy only; it does not replace existing commands.
Current `room-plan`, `hazard-plan`, `resource-plan`, `delver-plan`,
`warden-plan`, `build`, and `configurator` flows remain valid and are the
backward-compatible execution paths.

Top-level shape:
- `meta`: standard artifact metadata (`id`, `runId`, `createdAt`, `producedBy`).
- `command`: normalized agent command envelope with `action`, source text, source id, and `taxonomyVersion`.
- `objects`: normalized authored objects extracted from the command.
- `sharedConfig`: cross-object settings such as `dungeonAffinity`, `budgetTokens`, `levelSize`, and `roomCount`.
- `sharedConfig.constraints.hardBudget`: canonical hard-cap budget input. If text, `--budget-tokens`,
  and `BudgetArtifact.budget.tokens` disagree, the CLI rejects the request instead of guessing precedence.
- `sharedConfig.optimizationGoals`: shared optimization directions such as `maximize_budget_spend` when explicitly requested.
- `objects[].optimizationGoals`: per-object optimization directions such as `maximize_vital_max` and
  `maximize_vital_regen` for delver authoring.
- `validation`: optional deterministic failure summary (`insufficient_budget`, `conflicting_requirements`, etc.)
  with ordered blocking issues for rejected authoring requests.
- `compilation.rules`: explicit mapping from each object kind to downstream build/configurator targets.
- `compatibility`: rollout notes and explicit legacy-flow preservation requirements.

Canonical object taxonomy:
- `room`: authored room cards and room-level composition hints. Default compile targets are `build_spec_plan` and `build_spec_configurator`.
- `floor_tile`: authored floor/wall/barrier tile intent. Default compile target is `build_spec_configurator`.
- `hazard`: authored hazard placement, affinity/vital intent, and hazard-level spend. Default compile target is `build_spec_configurator`.
- `resource`: authored resource reward cards. Default compile target is `build_spec_configurator`.
- `delver`: authored player-facing actor cards. Default compile targets are `build_spec_plan` and `build_spec_configurator`.
- `warden`: authored opposing actor cards. Default compile targets are `build_spec_plan` and `build_spec_configurator`.
- `shared_config`: authored cross-cutting dungeon or run settings. Default compile targets are `build_spec_intent`, `build_spec_plan`, and `build_spec_configurator`.

Compilation target semantics:
- `build_spec_intent`: maps to top-level goal/tags/hints in `BuildSpec.intent`.
- `build_spec_plan`: maps to plan-time hints in `BuildSpec.plan.hints`.
- `build_spec_configurator`: maps to deterministic configurator inputs in `BuildSpec.configurator.inputs`.
- `artifact_extension`: reserved for additive artifacts that do not fit the current `BuildSpec` or configurator boundary yet. For this target, `artifactSchema` is required.

Current compatibility rules:
- `room-plan` remains the direct additive authoring path for `room` requests and any `shared_config` budget/affinity hints it already supports.
- `hazard-plan` remains the direct additive authoring path for `hazard` requests and compatible `shared_config` hints.
- `resource-plan` remains the direct additive authoring path for `resource` requests and compatible `shared_config` hints.
- `delver-plan` remains the direct additive authoring path for `delver` requests and compatible `shared_config` hints.
- `warden-plan` remains the direct additive authoring path for `warden` requests and compatible `shared_config` hints.
- `build --spec` remains the generic entry point once an agent command has been compiled to `BuildSpec`.
- `configurator` remains the direct entry point for deterministic `levelGen`, `actors`, hazard placement, resource drops, and tile-shape payloads.
- `floor_tile` and richer `hazard` requests are intentionally mapped as `build_spec_configurator` work first; when an authored request cannot be represented by current configurator inputs, it must declare `artifact_extension` instead of inventing an unversioned side channel.

Build inputs/outputs:
- Input: `--spec path` (BuildSpec JSON, schema `agon/BuildSpec`).
- Output dir: `artifacts/runs/<runId>/build` by default, or `--out-dir`.
- Outputs: `spec.json`, optional `budget.json`, `price-list.json`, `budget-receipt.json`,
  `sim-config.json`, `initial-state.json`, `resource-bundle.json`, plus `bundle.json`,
  `manifest.json`, `telemetry.json`.
- `--emit-intermediates` additionally persists `intent.json`, `plan.json`, `solver-request.json`,
  `solver-result.json`, and captured inputs as `captured-input-<adapter>-<index>.json`.
- Bundle/manifest: `bundle.json` (inlined artifacts + schemas), `manifest.json` (paths + schemas),
  `telemetry.json` (run-scope record).

### `schemas`
Emit the full runtime schema catalog for UI or agent discovery. With `--out-dir`, writes
`schemas.json`; otherwise prints JSON to stdout.

### `solve`
Stage a constrained scenario (e.g., "two actors conflict") and emit a `SolverRequest`
artifact plus a `SolverResult` (no network). Since 2026-09-04 the default engine is real Z3
(`createHybridConstraintSolverAdapter`); pass `--solver-fixture <path>` to replay a recorded result
instead, or set `AGON_SOLVER_ENGINE=fixture` to force the stub adapter everywhere. An explicitly
supplied fixture path always wins over the engine default.

Stdout is structured JSON: `ok`, `runId`, `outDir`, `status`, optional `reason`,
`artifactPaths`, and `solved`. `solved` is false when the solver deferred or errored. The real
adapter answers only the `allocator_budget_fit` and `configurator_satisfiability` domains, and a
free-text `--scenario` carries no domain, so it reports `solved: false`, status `deferred`,
reason `constraint_domain_unsupported`.

**Asking about a built level (`--dir` + `--question`, #300).** Point `--dir` at a built level
(an `agon create --out-dir`, holding `sim-config.json` and `initial-state.json`) and pick one
question. The owning persona poses the problem and judges the answer; the CLI only chooses
which question to ask.

- `--question place-objects`: the Configurator re-places the level's hazards and resources on
  its walkable cells, keeping spawn connected to exit. Room membership is not recorded on a
  built actor, so the re-placement ranges over the whole level. The level's files are not
  changed.
- `--question budget-fit --budget-tokens N`: the Allocator fits the tiles the level was billed
  for (`billedLayoutTiles`) to `N` tokens, priced with the level's `price-list.json` when it
  has one.

The output adds `answer` (also written to `solve-answer.json`): the persona's verdict, and for
placement its `source` (`solver` or `fallback`) and per-object `placements`. `status` reports
the solver round trip: the adapter's own status when it was asked, `deferred` with reason
`solver_domain_unavailable` when the engine cannot serve the domain (the fallback decided),
or `not_posed` with reason `no_search_needed` when the persona needed no search, e.g. a
layout already under budget. `solver-request.json` and `solver-result.json` are written only
when the adapter was asked. `agon_solve` takes the same `dir`, `question` and `budgetTokens`.

### `run`
Execute a configured simulation run using captured artifacts, emitting TickFrame and
effect logs plus a minimal RunSummary artifact.

When the run's inputs come from an authored `create` outDir (identified by the sibling
pre-run `bundle.json` next to `--sim-config`), `run` also stitches a post-run
`agon/GameplayBundle` from the resolved artifacts and recorded tick frames. It
writes that bundle to `bundle.json` in the run outDir, upgrades the create outDir's
`bundle.json` in place to the same loadable playback shape, and reports both under
`artifactPaths.bundle` and `artifactPaths.create_bundle`. Fixture-driven runs stay
bundle-free so CLI run output remains artifact-for-artifact equivalent to the browser
host's run output. The run also persists the Allocator-issued
`runtime-budget-receipt.json`; when a gameplay bundle is stitched, it includes that
artifact unchanged. The stitched bundle is the one file a client loads to play the run back.

A run has no player, so a `user_controlled` actor does only what its other motivations do; one that only waited is named
under `warnings` (`code: "idle_seat"`). `--autoplay` (#1199) has the computer play every such actor: it drops
`user_controlled` and adds what is missing to move and think (`exploring` when it has no mobility and is not
`attacking`; `goal_oriented` when it has no cognition; `strategy_focused` when its strategy has tactics). The Allocator
prices the changed level as it does any override, the result lists the seats under `autoplay`, and the level as played is
written to `resolved-initial-state.json` with its receipt.

### `configurator`
Build `SimConfigArtifact` + `InitialStateArtifact` outputs from deterministic configurator inputs.
With no `--budget`, the Allocator's reference budget (2500 tokens) and price list apply and
`price-list.json` + `budget-receipt.json` are written (#276); `--budget-receipt` alone is taken as
already priced.

### `replay`
Replay a run deterministically from captured inputs and TickFrames without external IO,
producing a replay summary and regenerated TickFrames.

`replay-summary.json` has `match`: true only when every frame did the same thing (actions, refusals,
effects and the board after the tick) and, when the run has a `run-proof.json`, the replay proves the
same actions, final state, outcome and ticks. `firstMismatch` names the tick of the first frame that
differs, and its `difference` the first field, as `{ path, expected, actual }`. A run can differ on
the way and still end the same, so `match` may be false while `runProof.match` is true, never the reverse.

### `inspect`
Summarize or extract telemetry snapshots for debugging and analysis.

`--build-dir <dir>` names the build that made the level; the stdout summary then carries
`solverDecisions`, one line naming which build decisions the solver made, e.g.
`placement: fallback (solver_domain_unavailable); budget fit: solver` (#299).

When the supplied `--tick-frames` file has a sibling `runtime-budget-receipt.json`,
inspection includes `runtimeBudget` and labels its unit `runtimeBudgetUnits`. Its rows,
actor totals, unattributed subtotal, and run total are the persisted artifact values;
the CLI does not derive prices or recalculate totals.

### Adapter demo commands
These commands exercise the external adapters directly.

- `ipfs`: fetch text/JSON by CID via an HTTP gateway.
- `ipfs-publish`: publish canonical artifact maps to IPFS (or fixture CID) and emit a publish summary.
- `ipfs-load`: load canonical artifact files (bundle/spec/manifest/sim-config/initial-state/...) from an IPFS CID into a local output directory.
- `blockchain`: fetch chain id and optional balance via JSON-RPC.
- `blockchain-mint`: mint a canonical card configuration artifact through the blockchain adapter contract. **Fixture-only today** (`--fixture-mint`): the live path calls `agon_mintCard`, which no chain implements (#836).
- `blockchain-load`: load a minted card configuration artifact by token id through the blockchain adapter contract. **Fixture-only today** (`--fixture-load`): the live path calls `agon_getMintedCard`, which no chain implements (#836).
- `llm` (alias: `ollama`): request a response from an LLM endpoint (Ollama/OpenAI-compatible HTTP API).

### Local run
```
node packages/adapters-cli/src/cli/agon.mjs <command> [options]
```

Example usage:
```
node packages/adapters-cli/src/cli/agon.mjs build --spec tests/fixtures/artifacts/build-spec-v1-basic.json --out-dir artifacts/build_demo
node packages/adapters-cli/src/cli/agon.mjs llm-plan --scenario tests/fixtures/e2e/e2e-scenario-v1-basic.json --model fixture --fixture tests/fixtures/adapters/llm-generate-summary.json --run-id run_llm_plan_fixture --created-at 2025-01-01T00:00:00Z --out-dir artifacts/llm_plan_demo
node packages/adapters-cli/src/cli/agon.mjs llm-plan --scenario tests/fixtures/e2e/e2e-scenario-v1-basic.json --model fixture --fixture tests/fixtures/adapters/llm-generate-summary-budget-loop.json --budget-loop --run-id run_llm_plan_loop --created-at 2025-01-01T00:00:00Z --out-dir artifacts/llm_plan_loop_demo
node packages/adapters-cli/src/cli/agon.mjs llm-plan --text "a dungeon with two fire delvers" --catalog tests/fixtures/pool/catalog-basic.json --budget-tokens 800 --run-id run_llm_plan_text --created-at 2025-01-01T00:00:00Z --out-dir artifacts/llm_plan_text_demo
node packages/adapters-cli/src/cli/agon.mjs llm-plan --prompt "Plan a small fire dungeon." --catalog tests/fixtures/pool/catalog-basic.json --model fixture --goal "Prompt-only goal" --budget-tokens 800 --fixture tests/fixtures/adapters/llm-generate-summary.json --run-id run_llm_plan_prompt --created-at 2025-01-01T00:00:00Z --out-dir artifacts/llm_plan_prompt_demo
node packages/adapters-cli/src/cli/agon.mjs create --text "Create a fire room with a hazard, one delver, and one warden." --room "size=large;count=1" --floor-tile "count=18" --hazard "x=2;y=2;affinity=fire;expression=push;stacks=2" --delver "count=1;affinity=fire;motivation=attacking;setup-mode=user" --warden "count=1;affinity=fire;motivation=defending" --run-id run_create_demo --created-at 2026-04-08T00:00:00Z --out-dir artifacts/create_demo
node packages/adapters-cli/src/cli/agon.mjs configure --text "Configure the hazard layout for the room." --room "size=small;count=1" --hazard "id=hazard_fire;x=1;y=1;affinity=fire;expression=emit;stacks=1" --run-id run_configure_demo --created-at 2026-04-08T00:00:00Z --out-dir artifacts/configure_demo
node packages/adapters-cli/src/cli/agon.mjs room-plan --room "size=small;count=2" --room "size=large;count=1" --run-id run_room_plan_demo --created-at 2025-01-01T00:00:00Z --out-dir artifacts/room_plan_demo
node packages/adapters-cli/src/cli/agon.mjs room-plan --room "size=small;count=1" --budget tests/fixtures/artifacts/budget-artifact-v1-basic.json --price-list tests/fixtures/artifacts/price-list-artifact-v1-basic.json --run-id run_room_plan_budget_demo --created-at 2025-01-01T00:00:00Z --out-dir artifacts/room_plan_budget_demo
node packages/adapters-cli/src/cli/agon.mjs hazard-plan --hazard "affinity=fire;expression=emit;proximityRadius=2;mana=regen:4:4:1" --run-id run_hazard_plan_demo --created-at 2025-01-01T00:00:00Z --out-dir artifacts/hazard_plan_demo
node packages/adapters-cli/src/cli/agon.mjs hazard-plan --hazard "affinity=fire;expression=emit;proximityRadius=2;mana=regen:4:4:1" --budget-tokens 200 --run-id run_hazard_plan_budget_demo --created-at 2025-01-01T00:00:00Z --out-dir artifacts/hazard_plan_budget_demo
node packages/adapters-cli/src/cli/agon.mjs resource-plan --resource "permanenceMode=permanent;vital=mana;delta=6" --run-id run_resource_plan_demo --created-at 2025-01-01T00:00:00Z --out-dir artifacts/resource_plan_demo
node packages/adapters-cli/src/cli/agon.mjs resource-plan --resource "permanenceMode=permanent;vital=mana;delta=6" --budget-tokens 200 --run-id run_resource_plan_budget_demo --created-at 2025-01-01T00:00:00Z --out-dir artifacts/resource_plan_budget_demo
node packages/adapters-cli/src/cli/agon.mjs delver-plan --delver "count=2;affinity=fire;motivation=attacking" --delver "count=1;affinity=earth;motivation=patrolling" --run-id run_delver_plan_demo --created-at 2025-01-01T00:00:00Z --out-dir artifacts/delver_plan_demo
node packages/adapters-cli/src/cli/agon.mjs delver-plan --delver "count=1;affinity=fire" --budget tests/fixtures/artifacts/budget-artifact-v1-basic.json --price-list tests/fixtures/artifacts/price-list-artifact-v1-canonical.json --run-id run_delver_plan_budget_demo --created-at 2025-01-01T00:00:00Z --out-dir artifacts/delver_plan_budget_demo
node packages/adapters-cli/src/cli/agon.mjs delver-plan --delver "count=1;affinity=fire;motivation=attacking;setup-mode=user;affinities=fire:push:3,wind:emit:2;vitals=health:12:12:1,mana:7:7:2,stamina:6:6:1,durability:5:5:0" --budget tests/fixtures/artifacts/budget-artifact-v1-basic.json --price-list tests/fixtures/artifacts/price-list-artifact-v1-basic.json --run-id run_delver_plan_advanced_demo --created-at 2025-01-01T00:00:00Z --out-dir artifacts/delver_plan_advanced_demo
node packages/adapters-cli/src/cli/agon.mjs warden-plan --warden "count=2;affinity=dark;motivation=defending" --warden "count=1;affinity=earth;motivation=stationary" --run-id run_warden_plan_demo --created-at 2025-01-01T00:00:00Z --out-dir artifacts/warden_plan_demo
node packages/adapters-cli/src/cli/agon.mjs warden-plan --warden "count=1;affinity=dark" --budget tests/fixtures/artifacts/budget-artifact-v1-basic.json --price-list tests/fixtures/artifacts/price-list-artifact-v1-basic.json --run-id run_warden_plan_budget_demo --created-at 2025-01-01T00:00:00Z --out-dir artifacts/warden_plan_budget_demo
node packages/adapters-cli/src/cli/agon.mjs warden-plan --warden "count=1;affinity=dark;motivation=defending;affinities=dark:emit:4,earth:pull:1;vitals=health:15:15:0,mana:3:3:1,stamina:4:4:1,durability:8:8:0" --budget tests/fixtures/artifacts/budget-artifact-v1-basic.json --price-list tests/fixtures/artifacts/price-list-artifact-v1-basic.json --run-id run_warden_plan_advanced_demo --created-at 2025-01-01T00:00:00Z --out-dir artifacts/warden_plan_advanced_demo
node packages/adapters-cli/src/cli/agon.mjs schemas --out-dir artifacts/shared/schemas
node packages/adapters-cli/src/cli/agon.mjs solve --scenario "two actors conflict"
node packages/adapters-cli/src/cli/agon.mjs run --sim-config path/to/sim-config.json --initial-state path/to/initial-state.json --ticks 3
node packages/adapters-cli/src/cli/agon.mjs run --sim-config path/to/sim-config.json --initial-state path/to/initial-state.json --ticks 100 --world-state-checkpoints 0,10,25,50,100
node packages/adapters-cli/src/cli/agon.mjs run --from-run run_fixture --ticks 5 --progress 2>&1 >/dev/null
node packages/adapters-cli/src/cli/agon.mjs run --sim-config path/to/sim-config.json --initial-state path/to/initial-state.json --actions path/to/action-sequence.json --ticks 0
node packages/adapters-cli/src/cli/agon.mjs configurator --level-gen path/to/level-gen.json --actors path/to/actors.json --out-dir path/to/out
node packages/adapters-cli/src/cli/agon.mjs configurator --level-gen path/to/level-gen.json --actors path/to/actors.json --budget tests/fixtures/artifacts/budget-artifact-v1-basic.json --price-list tests/fixtures/artifacts/price-list-artifact-v1-basic.json --out-dir path/to/out
node packages/adapters-cli/src/cli/agon.mjs run --sim-config tests/fixtures/artifacts/sim-config-artifact-v1-unified-run.json --initial-state tests/fixtures/artifacts/initial-state-artifact-v1-unified-run.json --ticks 0 --affinity-presets tests/fixtures/artifacts/affinity-presets-artifact-v2-basic.json --affinity-loadouts tests/fixtures/artifacts/actor-loadouts-artifact-v1-basic.json --affinity-summary
node packages/adapters-cli/src/cli/agon.mjs replay --sim-config path/to/sim-config.json --initial-state path/to/initial-state.json --tick-frames path/to/tick-frames.json
node packages/adapters-cli/src/cli/agon.mjs inspect --tick-frames path/to/tick-frames.json --effects-log path/to/effects-log.json
node packages/adapters-cli/src/cli/agon.mjs ipfs --cid bafy... --json
node packages/adapters-cli/src/cli/agon.mjs ipfs-publish --artifact-map tests/fixtures/adapters/ipfs-artifacts-map.json --fixture-cid bafyfixture
node packages/adapters-cli/src/cli/agon.mjs ipfs-load --cid bafy... --out-dir artifacts/ipfs_load_demo
node packages/adapters-cli/src/cli/agon.mjs blockchain --rpc-url https://rpc.example --address 0xabc
node packages/adapters-cli/src/cli/agon.mjs blockchain-mint --rpc-url http://local --card tests/fixtures/adapters/card-config-delver.json --owner 0xabc --fixture-chain-id tests/fixtures/adapters/blockchain-chain-id.json --fixture-mint tests/fixtures/adapters/blockchain-mint.json
node packages/adapters-cli/src/cli/agon.mjs blockchain-load --rpc-url http://local --token-id token_fixture_1 --fixture-chain-id tests/fixtures/adapters/blockchain-chain-id.json --fixture-load tests/fixtures/adapters/blockchain-load.json
node packages/adapters-cli/src/cli/agon.mjs llm --model phi4 --prompt "Summarize plan"
node packages/adapters-cli/src/cli/agon.mjs solve --scenario "two actors conflict" --solver-fixture tests/fixtures/artifacts/solver-result-v1-basic.json
```

UI-to-CLI parity recipes (Room/Hazard/Resource/Delver/Warden, AD1):
```
# 1) Room parity recipe (RP1-RP4): author rooms, costs, then smoke-run with one actor override.
node packages/adapters-cli/src/cli/agon.mjs room-plan --room "size=small;count=2" --room "size=large;count=1" --budget tests/fixtures/artifacts/budget-artifact-v1-basic.json --price-list tests/fixtures/artifacts/price-list-artifact-v1-basic.json --run-id run_room_parity_recipe --created-at 2026-03-08T00:00:00Z --out-dir artifacts/parity-recipes/room
node packages/adapters-cli/src/cli/agon.mjs run --sim-config artifacts/parity-recipes/room/sim-config.json --initial-state artifacts/parity-recipes/room/initial-state.json --actor room_probe,1,1,delver --ticks 0 --run-id run_room_parity_recipe_playback --created-at 2026-03-08T00:00:00Z --out-dir artifacts/parity-recipes/room-run

# 2) Hazard parity recipe: direct hazard authoring + sidecar artifact.
node packages/adapters-cli/src/cli/agon.mjs hazard-plan --hazard "affinity=fire;expression=emit;proximityRadius=2;mana=regen:4:4:1" --budget-tokens 200 --run-id run_hazard_parity_recipe --created-at 2026-03-08T00:00:00Z --out-dir artifacts/parity-recipes/hazard

# 3) Resource parity recipe: direct resource authoring + sidecar artifact.
node packages/adapters-cli/src/cli/agon.mjs resource-plan --resource "permanenceMode=permanent;vital=mana;delta=6" --budget-tokens 200 --run-id run_resource_parity_recipe --created-at 2026-03-08T00:00:00Z --out-dir artifacts/parity-recipes/resource

# 4) Delver parity recipe (AP1/AP2): direct advanced delver authoring + playback.
node packages/adapters-cli/src/cli/agon.mjs delver-plan --delver "count=1;affinity=fire;motivation=attacking;setup-mode=user;affinities=fire:push:3,wind:emit:2;vitals=health:12:12:1,mana:7:7:2,stamina:6:6:1,durability:5:5:0" --budget tests/fixtures/artifacts/budget-artifact-v1-basic.json --price-list tests/fixtures/artifacts/price-list-artifact-v1-basic.json --run-id run_delver_parity_recipe --created-at 2026-03-08T00:00:00Z --out-dir artifacts/parity-recipes/delver
node packages/adapters-cli/src/cli/agon.mjs run --sim-config artifacts/parity-recipes/delver/sim-config.json --initial-state artifacts/parity-recipes/delver/initial-state.json --ticks 0 --run-id run_delver_parity_recipe_playback --created-at 2026-03-08T00:00:00Z --out-dir artifacts/parity-recipes/delver-run

# 5) Warden parity recipe (DP1/DP2): direct advanced warden authoring + playback.
node packages/adapters-cli/src/cli/agon.mjs warden-plan --warden "count=1;affinity=dark;motivation=defending;affinities=dark:emit:4,earth:pull:1;vitals=health:15:15:0,mana:3:3:1,stamina:4:4:1,durability:8:8:0" --budget tests/fixtures/artifacts/budget-artifact-v1-basic.json --price-list tests/fixtures/artifacts/price-list-artifact-v1-basic.json --run-id run_warden_parity_recipe --created-at 2026-03-08T00:00:00Z --out-dir artifacts/parity-recipes/warden
node packages/adapters-cli/src/cli/agon.mjs run --sim-config artifacts/parity-recipes/warden/sim-config.json --initial-state artifacts/parity-recipes/warden/initial-state.json --ticks 0 --run-id run_warden_parity_recipe_playback --created-at 2026-03-08T00:00:00Z --out-dir artifacts/parity-recipes/warden-run
```

Fixture-driven usage (no network):
```
node packages/adapters-cli/src/cli/agon.mjs ipfs --cid bafy... --json --fixture tests/fixtures/adapters/ipfs-price-list.json
node packages/adapters-cli/src/cli/agon.mjs ipfs-publish --artifact-map tests/fixtures/adapters/ipfs-artifacts-map.json --fixture-cid bafyfixture --out-dir artifacts/ipfs_publish_fixture
node packages/adapters-cli/src/cli/agon.mjs ipfs-load --cid bafyfixture --fixture-map tests/fixtures/adapters/ipfs-artifacts-map.json --out-dir artifacts/ipfs_load_fixture
node packages/adapters-cli/src/cli/agon.mjs blockchain --rpc-url http://local --address 0xabc --fixture-chain-id tests/fixtures/adapters/blockchain-chain-id.json --fixture-balance tests/fixtures/adapters/blockchain-balance.json
node packages/adapters-cli/src/cli/agon.mjs blockchain-mint --rpc-url http://local --card tests/fixtures/adapters/card-config-delver.json --owner 0xabc --fixture-chain-id tests/fixtures/adapters/blockchain-chain-id.json --fixture-mint tests/fixtures/adapters/blockchain-mint.json
node packages/adapters-cli/src/cli/agon.mjs blockchain-load --rpc-url http://local --token-id token_fixture_1 --fixture-chain-id tests/fixtures/adapters/blockchain-chain-id.json --fixture-load tests/fixtures/adapters/blockchain-load.json
node packages/adapters-cli/src/cli/agon.mjs llm --model fixture --prompt "hello" --fixture tests/fixtures/adapters/llm-generate.json
node packages/adapters-cli/src/cli/agon.mjs llm-plan --scenario tests/fixtures/e2e/e2e-scenario-v1-basic.json --model fixture --fixture tests/fixtures/adapters/llm-generate-summary.json --run-id run_llm_plan_fixture --created-at 2025-01-01T00:00:00Z
node packages/adapters-cli/src/cli/agon.mjs llm-plan --scenario tests/fixtures/e2e/e2e-scenario-v1-basic.json --model fixture --fixture tests/fixtures/adapters/llm-generate-summary-budget-loop.json --budget-loop --run-id run_llm_plan_loop --created-at 2025-01-01T00:00:00Z
node packages/adapters-cli/src/cli/agon.mjs llm-plan --text "a dungeon with two fire delvers" --catalog tests/fixtures/pool/catalog-basic.json --budget-tokens 800 --run-id run_llm_plan_text --created-at 2025-01-01T00:00:00Z
node packages/adapters-cli/src/cli/agon.mjs llm-plan --prompt "Plan a small fire dungeon." --catalog tests/fixtures/pool/catalog-basic.json --model fixture --goal "Prompt-only goal" --budget-tokens 800 --fixture tests/fixtures/adapters/llm-generate-summary.json --run-id run_llm_plan_prompt --created-at 2025-01-01T00:00:00Z
node packages/adapters-cli/src/cli/agon.mjs room-plan --room "size=small;count=1" --run-id run_room_plan_fixture --created-at 2025-01-01T00:00:00Z
node packages/adapters-cli/src/cli/agon.mjs hazard-plan --hazard "affinity=fire;expression=emit;proximityRadius=2" --run-id run_hazard_plan_fixture --created-at 2025-01-01T00:00:00Z
node packages/adapters-cli/src/cli/agon.mjs resource-plan --resource "permanenceMode=level;vital=health;delta=4" --run-id run_resource_plan_fixture --created-at 2025-01-01T00:00:00Z
node packages/adapters-cli/src/cli/agon.mjs delver-plan --delver "count=1;affinity=fire" --run-id run_delver_plan_fixture --created-at 2025-01-01T00:00:00Z
node packages/adapters-cli/src/cli/agon.mjs warden-plan --warden "count=1;affinity=dark" --run-id run_warden_plan_fixture --created-at 2025-01-01T00:00:00Z
node packages/adapters-cli/src/cli/agon.mjs solve --scenario "two actors conflict" --solver-fixture tests/fixtures/artifacts/solver-result-v1-basic.json
node packages/adapters-cli/src/cli/agon.mjs create --room "size=small;count=1" --delver "count=1;affinity=fire" --run-id run_level_fixture --created-at 2025-01-01T00:00:00Z --out-dir artifacts/level_fixture
node packages/adapters-cli/src/cli/agon.mjs run --sim-config artifacts/level_fixture/sim-config.json --initial-state artifacts/level_fixture/initial-state.json --ticks 0
```

`run` always writes the final `world-state.json`. Supplying
`--world-state-checkpoints` additionally writes the requested post-step states as
`agon/WorldStateArtifact` v2 files under
`<out-dir>/world-state-checkpoints/tick-NNNNNN.json`. Tick `0` is captured after runtime
initialization; every other requested tick is captured immediately after that tick's
`runtime.step()`. The list must be unique, strictly ascending, and within `--ticks`.
Ordinary runs do not create the checkpoint directory.

v2 adds `resources`: every resource still on the map, with its vital and affinity payloads.
Collection is destructive, so a resource present in one snapshot and gone from the next was taken in
between — which is what makes a checkpoint series, rather than a single end-of-run snapshot, the
evidence that a pickup happened and what it did.

## Agent workflow recipes

### 1) Freeform room request -> previewable bundle

Use this when an agent only needs to author or adjust room/layout intent and hand the result to the UI for inspection.

```
node packages/adapters-cli/src/cli/agon.mjs create \
  --text "Create a small fire room for preview." \
  --room "size=small;count=1" \
  --run-id run_room_preview \
  --created-at 2026-04-08T00:00:00Z \
  --out-dir artifacts/room_preview
```

What to do next:
- Load `artifacts/room_preview/bundle.json` and `artifacts/room_preview/manifest.json` into the UI `Diagnostics` surface.
- Load the bundle in `Preview`; the generated room image renders on the canvas when the layout is valid.
- `Run` is still blocked until the authored bundle includes at least 1 room, 1 delver, and 1 warden.

### 2) Mixed-object request -> playable bundle -> Preview/Run

Use this when an agent wants one additive command that emits a playable bundle without hand-editing JSON.

```
node packages/adapters-cli/src/cli/agon.mjs create \
  --text "Create a fire room with a hazard, one delver, and one warden." \
  --room "size=large;count=1" \
  --floor-tile "count=18" \
  --hazard "x=2;y=2;affinity=fire;expression=push;stacks=2" \
  --delver "count=1;affinity=fire;motivation=attacking;setup-mode=user" \
  --warden "count=1;affinity=fire;motivation=defending" \
  --run-id run_create_demo \
  --created-at 2026-04-08T00:00:00Z \
  --out-dir artifacts/create_demo
```

Expected handoff artifacts:
- `spec.authoring.request`: normalized `AgentCommandRequestArtifact`
- `spec.json`: compiled `BuildSpec`
- `sim-config.json` + `initial-state.json`: playable runtime inputs
- `bundle.json` + `manifest.json`: UI load target for `Diagnostics`, `Preview`, and `Run`

Expected outputs (defaults when `--out-dir` is set):
- ipfs: `ipfs.json`
- ipfs-publish: `ipfs-publish.json`
- ipfs-load: `ipfs-load.json` plus fetched artifact files (for example `bundle.json`, `manifest.json`, `sim-config.json`, `initial-state.json`)
- blockchain: `blockchain.json`
- blockchain-mint: `blockchain-mint.json`
- blockchain-load: `blockchain-load.json`
- llm: `llm.json`
- solve: `solver-request.json`, `solver-result.json`; with `--question`, `solve-answer.json` (and the solver pair only when the adapter was asked)
- run: `tick-frames.json`, `effects-log.json`, `runtime-decision-captures.json`, `run-summary.json`, `run-proof.json`, `action-log.json`, and `deferred-coordination.json` **only when the run deferred something** (P5.5)
- replay: `replay-summary.json`, `replay-tick-frames.json`, `run-proof.json`
- `tick-frames.json` and every `bundle.json` are written without indentation, because a long run's are large (#1016). To read one by eye: `node -p 'JSON.stringify(require("./tick-frames.json"), null, 2)'`.
- `run-proof.json` (`agon/RunProof`, #925) is what a third party needs to check a run: content ids of the level it played and of the actions and final state it reached, with the seed, engine version and outcome. `replay` proves the run again, and the two proofs are equal except for `meta` timestamps when it is given the run's own inputs: the same level files with their `budget-receipt.json` and `price-list.json` beside them (for a run with overrides, its `resolved-sim-config.json` and `resolved-initial-state.json`), the same ticks and the same `--execution-policy`. When `run-proof.json` lies beside `--tick-frames`, `replay` takes the seed from it unless `--seed` is given, and `replay-summary.json` reports `runProof: { match, differences }`: `match` says whether the replay did what the proof claims, and `differences` names every field that differs, inputs such as a missing receipt or policy included. Without a proof `runProof` is null. The seed is then 0 unless `--seed` is given; give the run's own, since any tie between actors draws on it (#1129).
- room-plan / hazard-plan / resource-plan / delver-plan / warden-plan: build handoff artifacts plus command-specific sidecars such as `hazard-<n>.json` and `resource-artifact-<n>.json`
- configurator: `sim-config.json`, `initial-state.json` (plus `budget-receipt.json` when `--budget` + `--price-list` are provided)

---

## Configuration

- IPFS: `--gateway` (default: `https://ipfs.io/ipfs`), `--cid`, optional `--path`.
- IPFS publish (`ipfs-publish`): `--artifact-map` (required JSON object mapping artifact filename -> JSON payload), optional `--path`, optional `--fixture-cid` for deterministic no-network publish summaries.
- IPFS reload (`ipfs-load`): `--cid` (required), optional `--path` (CID subpath root), optional repeatable `--file` filters, optional `--fixture-map` for deterministic fixture-backed loads.
- Blockchain: `--rpc-url` (required), `--address` (optional for balance).
- Blockchain mint (`blockchain-mint`): `--rpc-url` + `--card` required; optional `--owner`, `--contract`, `--token-id`, `--fixture-chain-id`, `--fixture-mint`.
- Blockchain load (`blockchain-load`): `--rpc-url` + `--token-id` required; optional `--owner`, `--contract`, `--fixture-chain-id`, `--fixture-load`.
- LLM (Ollama-style): `--base-url` (default: `http://localhost:11434`), `--model` (default: `phi4`), `--prompt`.
- LLM format hint: set `AGON_LLM_FORMAT=json` to request JSON-only output from Ollama-compatible endpoints.
- Fixture mode: `--fixture`, `--fixture-chain-id`, `--fixture-balance` (no network).
- Run action log: `--actions` path to an ActionSequence artifact, copied to `action-log.json`. The run does not play it.
- Configurator budget inputs: `--budget`, `--price-list`, optional `--receipt-out` to write the receipt elsewhere.
- Agent authoring contract discovery: run `schemas` and inspect the `agon/AgentCommandRequestArtifact` entry for the canonical taxonomy and field list.
- Room authoring (`room-plan`): repeat `--room` with `size=<small|medium|large>;count=<n>`.
  A room carries no affinity (`affinities=` is refused); place a hazard in it with `create --hazard`.
  Use `--budget` + `--price-list` together to emit `budget-receipt.json` from the same run.
- Hazard authoring (`hazard-plan`): repeat `--hazard` with `affinity=<kind>;expression=<push|pull|emit|draw>;proximityRadius=<n>[;mana=one-time:<amount>|regen:<current>:<max>:<regen>]`.
  Use `--budget-tokens` or `--budget` + `--price-list` to enforce a hazards-only allocation receipt.
- Resource authoring (`resource-plan`): repeat `--resource` with `permanenceMode=<consumable|level|permanent>;vital=<health|mana|stamina>;delta=<n>[;id=<id>]`.
  Use `--budget-tokens` or `--budget` + `--price-list` to enforce a resources-only allocation receipt.
- Delver authoring (`delver-plan`): repeat `--delver` with `count=<n>;affinity=<kind>;motivation=<kind>[+<kind>...][;id=<id>]`.
  If `affinity` is omitted, the command falls back to `--dungeon-affinity`; with neither, the actor has no affinity (#263).
  If `motivation` is omitted, default is `attacking`.
  Repeating `motivation` inside the same `--delver` spec is rejected.
  Optional advanced fields in `--delver`: `affinities=<kind>[:<expression>[:<stacks>]],...`,
  `vitals=<vital>:<max>:<regen>,...` or `<vital>:<current>:<max>:<regen>,...`,
  and `setup-mode=<auto|user|hybrid>`.
  Use `--budget` + `--price-list` together to emit `budget-receipt.json` from the same run.
- Warden authoring (`warden-plan`): repeat `--warden` with `count=<n>;affinity=<kind>;motivation=<kind>[+<kind>...][;id=<id>]`.
  If `affinity` is omitted, the command falls back to `--dungeon-affinity`; with neither, the actor has no affinity (#263).
  If `motivation` is omitted, default is `defending`.
  Repeating `motivation` inside the same `--warden` spec is rejected.
  Optional advanced fields in `--warden`: `affinities=<kind>[:<expression>[:<stacks>]],...`,
  `vitals=<vital>:<max>:<regen>,...` or `<vital>:<current>:<max>:<regen>,...`.
  Use `--budget` + `--price-list` together to emit `budget-receipt.json` from the same run.
- Actor overrides (run):
  - `--actor id,x,y,category` (category: delver/warden/hazard/resource/barrier): adds an actor, or moves the one with that id, which keeps the vitals it was built with. No other actor changes.
  - `--vital actorId,vital,current,max,regen`
  - `--vital-default vital,current,max,regen` (repeatable): sets that one vital on every actor that has it; the others, and actors without it, are left alone. `--vital` for one actor wins over it.
  - `--tile-wall x,y`, `--tile-floor x,y` (repeatable terrain cells)
  - `--tile-barrier x,y` (repeatable barrier actors)

When overrides are provided, `run` writes `resolved-sim-config.json` and
`resolved-initial-state.json` to the output directory for inspection. The Allocator
prices the overridden level again (#278), against the budget of the `budget-receipt.json`
`agon create` wrote beside `--sim-config` (the reference budget when there is none), and
writes the new `budget-receipt.json` and `price-list.json` with them; the resolved
SimConfig names that receipt. The furniture and cage walls the build put
in for free stay free, even when an override moves or strengthens one; a wall an override
adds is charged (#1078).
A level the overrides take over budget still runs: the output carries
`pricingReport: [{ code: "overrides_over_budget", message }]`.

## Configurator artifacts (affinities + hazards)

Configurator artifacts are affinity-only (no martial weapons). Affinity kinds:
fire, water, earth, wind, growth, decay, corrode, fortify, light, dark. Expressions: push, pull, emit.

Example `SimConfigArtifact.layout.data` snippet with hazards:
```json
{
  "layout": {
    "kind": "grid",
    "data": {
      "tiles": ["#####", "#.S.#", "#..E#", "#...#", "#####"],
      "kinds": [[1,1,1,1,1],[1,0,0,0,1],[1,0,2,0,1],[1,0,0,0,1],[1,1,1,1,1]],
      "hazards": [
        { "x": 2, "y": 2, "blocking": false, "affinity": { "kind": "fire", "expression": "push", "stacks": 2 } }
      ]
    }
  }
}
```

Example `InitialStateArtifact.actors[].traits` snippet:
```json
{
  "traits": {
    "affinities": { "fire:push": 2, "growth:pull": 1 }
  }
}
```

Defaults: manaCost=0, stacks=1, roomCount=4, roomMinSize=3, roomMaxSize=9, corridorWidth=1, edgeBias=false. Required:
preset id, kind, expression, actor id. Deterministic ordering is preserved in artifacts.

Affinity summary output (resolved from presets + loadouts):
- `--affinity-presets` path to `AffinityPresetArtifact` (schemaVersion 2: kind, expression, manaCost, vitalsModifiers, stack; a v1 catalog is still read and its attack/buff/area `effects`/`abilities` are ignored)
- `--affinity-loadouts` path to `ActorLoadoutArtifact`
- When both are supplied, `run` writes `affinity-summary.json` (`AffinitySummary` schemaVersion 2: resolved vitals, stacks, targets and effects per actor; no `abilities`) to `--out-dir` (default). Use `--affinity-summary` to override the output path.

Example:
```
node packages/adapters-cli/src/cli/agon.mjs run --sim-config tests/fixtures/artifacts/sim-config-artifact-v1-unified-run.json --initial-state tests/fixtures/artifacts/initial-state-artifact-v1-unified-run.json --ticks 0 --affinity-presets tests/fixtures/artifacts/affinity-presets-artifact-v2-basic.json --affinity-loadouts tests/fixtures/artifacts/actor-loadouts-artifact-v1-basic.json --affinity-summary
```
Expected outputs in `--out-dir`:
- `affinity-summary.json`
- `run-summary.json`
- `tick-frames.json`

Configurator command (artifact builder):
- `--level-gen` path to configurator level-gen input
- `--actors` path to an `{ actors: [...] }` payload
- Optional: `--plan`, `--budget-receipt`, `--affinity-presets`, `--affinity-loadouts`

Example:
```
node packages/adapters-cli/src/cli/agon.mjs configurator --level-gen tests/fixtures/configurator/level-gen-input-v1-hazard.json --actors tests/fixtures/configurator/actors-v1-affinity-base.json --affinity-presets tests/fixtures/artifacts/affinity-presets-artifact-v1-basic.json --affinity-loadouts tests/fixtures/artifacts/actor-loadouts-artifact-v1-basic.json --out-dir artifacts/configurator_demo
```

## Demo bundle script

Run all fixture-first demos and emit artifacts under `artifacts/demo-bundle` (override path with an argument):
```
pnpm run demo:cli
pnpm run demo:cli -- /tmp/agon-demo
```

## Effect logs and TickFrames

- `run` and `replay` emit TickFrames and effect logs containing effect ids, requestIds, adapter hints, and fulfillment status.
- `need_external_fact` effects with `sourceRef` are fulfilled deterministically; others are deferred for post-run handling.
- `solver_request` effects carry requestId + targetAdapter; fixture solver adapters respond deterministically when provided.
- `log`/`telemetry` effects include severity/tags/personaRef for UI/CLI inspection.

Inspect the emitted artifacts in your chosen `--out-dir` or `artifacts/demo-bundle` to see these shapes. Examples align with `tests/fixtures/adapters/effects-routing.json`.

## Sandbox sessions (`sandbox-create`)

`agon sandbox-create` and `agon_sandbox_create` run the same code. `--budget-receipt <file>` must be a
receipt the Allocator approves (a `partial` or `denied` receipt is refused with `budgetInsufficient`).
`--budget <file>` is spent by the Allocator on the room (`--width`/`--height`, default 10x10); the
issued `budget-receipt.json` and `price-list.json` are written to `--out-dir` and the session's
`budgetReceiptRef` names that receipt. `sandbox-place` names no `planRef`, since no Director plans a
sandbox.

## Architectural Intent

CLI tools are **adapters** in the Ports & Adapters model:

- They live outside `core-ts` and do not depend on browser APIs.
- They interact with runtime through ports and artifacts.
- They can use native Node capabilities (file system, process control) without changing
  determinism, because inputs/outputs are fully captured as artifacts.

This keeps the core small and deterministic, while providing powerful automation
for development and batch workflows.

---

## Relationship to Runtime and Core

```
cli -> adapters-cli -> runtime -> core-ts
```

The CLI layer is a **driver**, not a simulator. It delegates command policy to the
shared runtime command kernel and uses the synchronous TypeScript core through runtime
boundaries.
