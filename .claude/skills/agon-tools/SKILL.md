---
name: agon-tools
description: Use when authoring, simulating, inspecting, planning, or testing with the agon-cli MCP server or the `agon` CLI for anything other than playing the game (for that, use game-master). Routes to the right tool group and flags the known gotchas in agon_* tools and CLI commands. Do not use for persona domain logic (persona-*) or architecture changes (architecture-*) — this skill is about which tool to call, not what the code should do.
---

# Using agon's MCP server and CLI

`agon-cli` (`pnpm run mcp:serve`) exposes 62 `agon_*` MCP tools, one per CLI command
(`packages/adapters-cli/src/cli/agon.mjs`). Prefer the MCP tools over the CLI when the server is
connected — structured JSON in and out, no shell-escaping. Fall back to the CLI for ad hoc
debugging, scripting, or reading raw stdout/stderr.

The full tool reference — every tool, its group, description, and input parameters — lives in
`packages/adapters-cli/src/mcp/README.md`. This skill does not duplicate it; it routes into it.

## Which group, for what

| You're trying to... | Group | 
|---|---|
| Build a level/config from structured specs, or a room/delver/warden/hazard/resource-only plan, or look up a named recipe | **Authoring** |
| Run a simulation, replay recorded ticks, compute a budget receipt, or chain llm-plan → run → inspect | **Simulation** |
| Look at an existing run's artifacts, diff two runs, list runs, or check the schema catalog | **Inspection** |
| Generate artifacts from a scenario or freeform text via a model | **LLM Planning** |
| Touch IPFS or the blockchain adapter | **External Adapters** |
| Run a turn-by-turn live game, a Phaser sandbox, or step the interactive tick cursor | **Sandbox / Interactive** (gameplay-flavored, but through code/tooling rather than `game-master`'s player-facing session) |
| Run the design-time harness agent loop (propose/validate/commit a level change) | **Harness** |
| Scaffold, run, or triage tests via MCP instead of hand-writing them | **Test Authoring** (or `/structured-test-authoring`) |

Each group's full tool list, with parameters, is a heading of that name in the README's Tool
Index and Tool Groups sections — open the one your task matches rather than reading the whole
1900+ lines.

## Gotchas

- **`ak_*` is dead; the live prefix is `agon_*`.** The repo was `agent-kernel` before the
  agon/primordial split, and the MCP tool allowlist in `.claude/settings.json` once had to be
  fixed for exactly this (#801). If a doc, a memory, or your own assumption says `ak_create` or
  similar, it's stale — there is no `ak_*` tool.
- **`text` alone authors nothing** in `agon_create` / `agon_configure`. They take structured specs
  (`room[]`, `delver[]`, etc.); freeform natural language goes through `agon_llm_plan` or
  `agon_scenario` instead.
- **Live model calls need `AGON_LLM_LIVE=1`** (or a fixture: `fixture`, `actorFixture`,
  `tacticFixture` depending on the tool). Without either, LLM-backed tools error rather than
  silently falling back to a model call you didn't expect.
- **IPFS gateway has no env override at the MCP layer** — pass `gateway` on each call, every time.
- **Blockchain tools have no repo-wide RPC default** — `rpcUrl` is required. `agon_blockchain_mint`
  and `agon_blockchain_load` are fixture-only today (#836); the live chain path doesn't exist yet,
  so don't imply otherwise to the user.

## Staying current

This skill routes by **tool group**, not by individual tool name — that's deliberate, so most new
tools need zero edits here. When agon gains functionality:

- **A new tool in an existing group** (e.g. another Authoring tool): only the README's Tool Index
  needs a row. `tests/architecture/mcp-tool-docs.test.js` fails the suite if a registered tool is
  missing from the Tool Index or from the Overview's stated tool count — so this can't go unnoticed
  silently. No edit to this skill is needed.
- **A new tool *group*** (a kind of work the table above doesn't cover): add one row to the table
  above and, if it's a genuine new footgun, a line under Gotchas. That's the only case this file
  itself needs to change.
