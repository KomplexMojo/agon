# Agon

**A deterministic framework for building games where players and AI agents contest under one set of rules.**

Agon is the engine. A game is built on top of it: the game brings its look, sound, levels and story, and Agon brings
the rules, the economy and the simulation. The first game built on Agon is **Primordial**, a dark dungeon game about
wizards and the affinities they command.

<p align="center">
  <img src="docs/brand/affinities/icon-affinity-fire.png" alt="" height="40">
  &nbsp;
  <img src="docs/brand/affinities/icon-affinity-water.png" alt="" height="40">
  &nbsp;
  <img src="docs/brand/affinities/icon-affinity-earth.png" alt="" height="40">
  &nbsp;
  <img src="docs/brand/affinities/icon-affinity-wind.png" alt="" height="40">
  &nbsp;
  <img src="docs/brand/affinities/icon-affinity-growth.png" alt="" height="40">
  &nbsp;
  <img src="docs/brand/affinities/icon-affinity-decay.png" alt="" height="40">
  &nbsp;
  <img src="docs/brand/affinities/icon-affinity-corrode.png" alt="" height="40">
  &nbsp;
  <img src="docs/brand/affinities/icon-affinity-fortify.png" alt="" height="40">
  &nbsp;
  <img src="docs/brand/affinities/icon-affinity-light.png" alt="" height="40">
  &nbsp;
  <img src="docs/brand/affinities/icon-affinity-dark.png" alt="" height="40">
</p>

<p align="center">
  <a href="#where-the-name-comes-from"><b>The name</b></a>
  &nbsp;·&nbsp;
  <a href="#what-agon-gives-a-game">What Agon gives a game</a>
  &nbsp;·&nbsp;
  <a href="#agon-and-a-game-primordial">Agon and a game</a>
  &nbsp;·&nbsp;
  <a href="#building-a-game-on-agon">Build a game</a>
  &nbsp;·&nbsp;
  <a href="#design-constraints">Design constraints</a>
  &nbsp;·&nbsp;
  <a href="#status">Status</a>
</p>

> **Status.** Agon is under active development. The simulation core, the CLI, the MCP tools and the reference terminal
> client are in use today, and the engine is on npm as [`@agon-engine/engine`](https://www.npmjs.com/package/@agon-engine/engine).
> The public API is documented in [`docs/engine-api.md`](docs/engine-api.md) and is on 0.x,
> so minor versions may carry breaking changes.

## Where the name comes from

*Agon* (Greek ἀγών, "agōn") means a **contest**: the struggle, and the gathering where it is held. It is the root of
*agony*, and of *protagonist* and *antagonist*: the first contestant and the one against. That is what the engine is
for. A player, an AI-driven opponent and the environment all act in the same arena under the same published rules,
and the outcome is whatever those rules produce. Nothing is decided off the board.

## What Agon gives a game

- **A deterministic simulation.** The same inputs produce the same outcome, so a run can be replayed and checked.
  That is the basis for provable fairness, and for treating a character or an item as something that can be verified
  rather than trusted.
- **One rule set for everyone.** Humans, scripted agents, LLM-driven agents and solvers all act through the same
  actions. There is no separate "AI cheats" path.
- **Computer-controlled characters that play.** Fourteen motivations cover how a character moves, fights, thinks and is
  controlled, and they combine. Characters fight, retreat when nearly beaten, heal allies, take loot on their way,
  open cages, go round dangerous ground, work through a level's objectives and leave. They know only what they can see.
  A party can be given standing orders, and minions guard their leader and still take orders.
- **Fair turns.** Actors that do the same kind of thing in one turn go in a published order: an unseen caster first,
  then whoever has more stamina, then a coin from the run's seed.
- **An enforced economy.** Every actor, ability and room has a token price. The Allocator is the only owner of
  pricing, and a level that cannot clear a budget receipt is flagged. A client can show what each element cost.
- **Levels from intent.** Describe a dungeon in plain terms (budget, affinities, motivations, objectives), and Agon
  authors, prices and validates it. Named tactics such as ambushes, minefields, mazes and boss rooms place it, and
  `--check-winnable` proves whether a level with no opponents can be won. The `agon` CLI and the MCP tools do the same for AI harnesses.
- **A harness for agents.** An agent on a model of your choice, local or hosted, designs a level, or changes a live
  one, through four steps: observe, propose, validate, commit. The engine checks and prices every change.
- **Runs that can be checked.** Every run writes a proof with content ids of the level, the actions and the final
  state. `agon replay` says whether a run reproduces, and a saved game resumes exactly.
- **A rendering seam.** Agon decides *what* is on the board and hands a client a draw model, an HUD model and a
  ResourceBundle. It never draws. A terminal, a phone app or a graphical client can all sit on the same data.
- **Words as data.** Everything the engine tells a player is a message id with its values, so a game can use its own
  words or another language. The default English is one catalogue.
- **Distributed by design.** Artifacts are versioned and content-addressable, ready for IPFS and chain adapters, so
  characters and loot can be recorded as verifiable assets. The core itself never touches a network or a clock.

## Agon and a game: Primordial

Primordial is built *on* Agon and keeps to its own side of a hard line.

| | Agon (the engine) | Primordial (the game) |
|---|---|---|
| **Rules** | Affinities, vitals, motivations, combat, fog of war, turn order | None. It plays by Agon's |
| **Economy** | Token pricing, budgets, receipts (the Allocator) | None. Content is priced by Agon |
| **Levels** | Generates and validates them (`agon create`) | Chooses which to ship, and its own scenarios and story |
| **Opponents** | Actor decisions, motivations, tactics, standing orders | Decides how opponents are presented |
| **Look and sound** | Draw model, HUD model, ResourceBundle (data only) | Palette, glyphs, sprites, animation, audio |
| **Clients** | A reference terminal client (`agon play`) | The phone app and graphical client |
| **Lore** | None | The Primordial Dungeon and its mythology |

In practice: when Primordial shows a fire wizard casting at a warden, Agon decided that the cast was legal, what it
cost, what it did and who was in sight. Primordial decided what it looks and sounds like. If the game needs a new
behaviour from the engine, it files an `api-request`. The engine never reaches into the game.

The boundary is enforced by tests (`tests/architecture/framework-game-boundary.test.js`): a game may import only the
modules listed in the public API, and never the simulation core directly.

## Building a game on Agon

Install the published bundle (plain JavaScript with TypeScript declarations, Node 22 or newer):

```bash
npm install @agon-engine/engine
```

Import the named entries: `/client` (play and draw), `/authoring` (build levels and characters), `/harness` (an agent
that designs), `/skin` (palette and sprites), `/vocabulary` and `/terminal`. The full list, and the rules for how it
may change, are in [`docs/engine-api.md`](docs/engine-api.md); every release is in [`CHANGELOG.md`](CHANGELOG.md).
The package also installs the `agon` command: `npx agon create ...` builds a level and `npx agon play --dir <level>`
plays it in the terminal. A typical game:

1. Generates levels with `agon create` (or the `agon_create` MCP tool), choosing budgets and affinities.
2. Plays them through a session and renders each turn from the draw model.
3. Dresses the result with its own ResourceBundle: sprites, colours, sounds.
4. Sends the player's choices back to the session as commands.

Everything gameplay-shaped stays in Agon, and everything expressive stays in the game. The full walkthrough is [`docs/building-a-game.md`](docs/building-a-game.md).

<p align="center">
  <img src="docs/brand/gameplay-shot.png" alt="A board from a water-delver and fire-warden run, rendered by the reference client" width="520">
  <br>
  <sub>A board from a run: water delvers, fire wardens and hazards, mid-tick.</sub>
</p>

### Authoring through an AI harness

With `pnpm run mcp:serve` connected to a harness (Cursor, Claude Code, Codex, and similar), level authoring is plain
language. The harness calls tools such as `agon_create`, `agon_run` and `agon_inspect`, plays turn by turn with
`agon_play_start` and `agon_play_act`, or works through the design session (`agon_harness_*`). The Allocator still
enforces the token budget.

> Create a new large dungeon using a 50K token budget. Delver affinities should focus on water. Warden and trap affinities should focus on fire.

> Build a small three-room dungeon under 5,000 tokens. One water delver with an attacking motivation, one fire warden defending the exit, and a single fire hazard in the middle room.

> Take the last created run, raise the total budget to 20,000 tokens, add a second water delver, and reconfigure without changing the room layout.

Spend that cannot clear a receipt is flagged; the engine does not soft-override the budget.

## Design constraints

- **Decentralized / distributed.** State and artifacts are designed to move through adapters (IPFS, chain) rather than a privileged server owning the truth.
- **Provably fair.** Deterministic rules, replayable ticks, versioned artifacts. Fairness is a property of the engine, not a claim about a hosted service.
- **Enforced token economics.** Pricing has one owner. Spend that cannot clear a receipt does not proceed.
- **Players against AI agents.** Opponents are real participants under the same rules, so play is less predictable while the rules stay deterministic.
- **Local LLMs for construction and benchmarks.** Scenario construction and benchmarking use local models (Ollama and similar), not a hosted model API.
- **Z3 instead of rule cages.** Constraint and decision work goes through Z3 solvers rather than sprawling hand-written rule cages.

## Status

Early relative to the full scope. Working today: the engine on npm, offline level authoring, computer-controlled
characters under the player's rules, the design harness, saves, replays and run proofs, and Primordial played on it.
Next: characters and loot recorded on IPFS and chain. Content ids and the adapters exist; nothing is minted yet.

## Licence

The source code, engine and game alike, is published under the [PolyForm Strict License 1.0.0](LICENSE.md): you may
read and run it for noncommercial use, but not modify or redistribute it. It is source-available, not open source.
The game's terms of use are in [TERMS.md](TERMS.md). The Agon and Primordial names and artwork are not licensed for
reuse. Third-party components keep their own licences ([NOTICE.md](NOTICE.md)).

<br>

<details>
<summary><b>For engine developers</b></summary>

### Quick start

```bash
pnpm install
pnpm run test
pnpm run play:ascii
pnpm run mcp:serve
```

`play:ascii` is the reference terminal client. The game's own clients (phone app, graphical UI) live in
the private Primordial repository.

```bash
node packages/adapters-cli/src/cli/agon.mjs create \
  --room "size=small;count=1" \
  --delver "count=1;affinity=fire;motivation=attacking" \
  --warden "count=1;affinity=dark;motivation=defending"
```

Artifacts default to `artifacts/runs/<runId>/<command>/`.

### Architecture

Ports & Adapters. Dependency direction is fixed:

```text
adapters-* / ui-ascii  →  runtime (personas)  →  core-ts
```

| Package | Role |
|---|---|
| `packages/core-ts` | Deterministic simulation. No IO, no clock, no imports outside itself. |
| `packages/runtime` | Persona FSMs, tick orchestration, artifact contracts, effect routing. |
| `packages/adapters-cli`, `adapters-web`, `adapters-test` | CLI and MCP server, browser, fixture doubles: all external IO. |
| `packages/ui-ascii` | Reference terminal client (`agon play`, run viewer). |
| `packages/engine` | The published bundle's entries. It only re-exports. |

`tests/architecture/` enforces this on every change; `package-layering.test.js` states which package may import which.

Boundary data uses versioned schemas in `packages/runtime/src/contracts/artifacts.ts`.

### Persona model

Domain logic lives in seven personas. If a behaviour has no clear owner, it is in the wrong place.

| Persona | Owns |
|---|---|
| **Orchestrator** | External interaction: LLM sessions, budget loops, workflow coordination |
| **Director** | Intent → PlanArtifact → BuildSpec |
| **Configurator** | SimConfig assembly, validation, locking |
| **Allocator** | All pricing, base costs, spend validation, receipts |
| **Actor** | Action proposals from observation and motivation |
| **Moderator** | Tick ordering, affinity resolution, effect fulfillment, pause gating |
| **Annotator** | Telemetry records and end-of-run summaries |

Effects leave personas as data and execute only through adapter ports.

### Commands

```bash
pnpm run test
pnpm run typecheck
pnpm run test:coverage:core-ts
pnpm run mcp:serve
pnpm run demo:cli
pnpm run sim:sweep     # play every scenario headless: rules and balance report
pnpm run build:engine  # the npm bundle, into packages/engine/dist
```

### Documentation map

| Doc | What it is |
|---|---|
| [`docs/README.md`](docs/README.md) | Project map and reading order |
| [`docs/building-a-game.md`](docs/building-a-game.md) | Building a game, step by step |
| [`docs/engine-api.md`](docs/engine-api.md) | The public API and its stability rules |
| [`docs/vision-contract.md`](docs/vision-contract.md) | Non-negotiable constraints |
| [`docs/architecture-charter.md`](docs/architecture-charter.md) | Ports & Adapters law |
| [`docs/architecture/diagram.mmd`](docs/architecture/diagram.mmd) | Dependency and persona diagrams |
| [`packages/adapters-cli/README.md`](packages/adapters-cli/README.md) | CLI workflows |
| [`packages/adapters-cli/src/mcp/README.md`](packages/adapters-cli/src/mcp/README.md) | MCP tools |
| [`AGENTS.md`](AGENTS.md) | Agent roster, branching, gates |

</details>
