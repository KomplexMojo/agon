# AGENTS.md

How the solo developer and the agent team work together on this repo. Short, strict, easy to follow. This repo is
**Agon**, the public framework. **Primordial**, the game built on it, is a separate private repository.

**Scope split with `CLAUDE.md` — neither file restates the other.** This one owns the roster, the workflow, per-agent scope, review reality, test and benchmark strategy, file placement, naming, and the pre-handoff checklist. `CLAUDE.md` owns reporting, the session-start protocol, code navigation, commands, the architecture summary, and the enforcement checklist. Change a rule in its owning file only.

**Before any coding in a new session**, complete `CLAUDE.md → Session-Start Protocol` in order. It is mandatory for every agent that writes code, not just Claude.

---

## Repository ownership — Claude and Cursor (Darren, 2026-11-06, updated 2026-12-24)

| Tool | Owns, and writes | Never writes |
|---|---|---|
| **Claude** (and the agents it drives) | **Agon**: architecture and design of the framework (core-ts, runtime and personas, contracts, adapters, `agon`, the MCP server, the reference terminal client, the API surface the game consumes). Also **Primordial's** interface and content, through draft PRs that Darren approves one by one | Primordial without a PR Darren approved |
| **Cursor** | **Primordial**: UI/UX (the phone app and graphical clients, playtest launcher, skin, art, audio, content) | **Agon** |

- **Both tools write to Primordial, each on its own branches** (Darren, 2026-12-24). Primordial's own `AGENTS.md → Ownership` is the rule there. A session that works here still changes Primordial only when Darren asks for it.
- **Each tool asks the other through GitHub issues.** Claude opens issues in KomplexMojo/Primordial labelled `ui-request` for work it is not doing itself, and Cursor opens issues here labelled `api-request`, since it never edits Agon. An issue says what is needed and why, and names the module or API involved.
- **The API surface is the contract between them.** A change that would break a module listed in `tests/architecture/framework-game-boundary.json` (`apiSurface`) lands additively here first, with a `ui-request` issue asking Primordial to move to it. The old export is removed only after Primordial has moved.
- Reading the other repo is fine: Claude may read `../primordial` to check how an API is used, and Cursor reads `../agon` because Primordial links it.
- Cursor's always-on rule here, `.cursor/rules/repo-ownership.mdc`, makes this repo read-only for Cursor.

---

## Agent roster

| Agent | Model / Effort | Responsibility |
|-------|---------------|----------------|
| **Codex** | GPT-5 tier / high | Ideation, plan authoring, adversarial verification, **implementation of well-specified mechanical milestones** |
| **Claude Opus** | Opus tier / high | Orchestration — split plans into milestones, assign to agents |
| **Claude Opus** | Opus tier / high | Normative docs — `docs/architecture-charter.md`, `docs/vision-contract.md`, `docs/architecture/diagram.mmd` (architectural law; maintainer sign-off required) |
| **Claude Sonnet** | Sonnet tier / high | Implementation — all production code and architecture refactors |
| **Claude Sonnet** | Sonnet tier / medium | Base test authoring (with TODO permutation stubs); descriptive docs — package and persona READMEs, `docs/README.md`, `docs/readme-index.md`, CLI README; commit messages and PRs |
| **Ollama** (local or remote GPU) | local / — | Test permutation expansion from TODO stubs (`/local-test-gen`); summarization, classification, extraction (`local_*` MCP) |
| **fast-pass** (subagent) | Haiku tier, pinned in `.claude/agents/fast-pass.md` | Vitest run via JSON reporter → structured failure list `{test, file, category, message}`. Detection only. Tools: Bash, Read |
| **fix-pass** (subagent) | Opus tier, pinned in `.claude/agents/fix-pass.md` | Diagnosis + minimal fixes, one category at a time, most-architectural first; Serena lookups; escalates boundary changes. Full tools |
| **codex-reviewer** (subagent) | Sonnet tier | Review-only wrapper around the Codex adversarial flow; verifies claims, relays the verdict. Tools: Read, Glob, Grep, Bash — **no Edit/Write** |

> **Model names, not versions** — see the note in `CLAUDE.md`. **The effort level (high / medium) is the load-bearing part of each row** and must be preserved when a tier is updated.

**Repo-owned skills** (canonical `.claude/skills/`, mirrored into `.cursor/skills/` for local Cursor discovery): `agentic-change-planning` (Plan/milestone routing onto a focused owner skill), `local-test-gen` (Ollama permutation expansion), `structured-test-authoring` (use the `agon_test_*` MCP tools before hand-writing a test), `tiered-test-optimizer` (the fast-pass → fix-pass recipe), persona-scoped change skills (`persona-orchestrator`, `persona-director`, `persona-configurator`, `persona-allocator`, `persona-actor`, `persona-moderator`, `persona-annotator`), ports-and-adapters skills (`architecture-dependency-direction`, `architecture-effects-routing`, `architecture-artifacts-contracts`, `architecture-adapter-io`), `farm-remote` (run a benchmark or sweep on the remote Ollama GPU box; `disable-model-invocation: true`, so it is user-invoked only and never picked up automatically), and the player-facing game skills: `game-master` (the house rules and tool map for playing the ASCII game through the `agon_*` MCP tools; model-invoked when someone talks about playing) and the user-invoked `/game-new`, `/game-play`, `/game-watch`, `/game-save`, `/game-load`, `/game-recap` and `/game-terminal` (all `disable-model-invocation: true`). The game skills drive the game; they never change code. ⚠️ `farm-remote` lived only under `.cursor/skills/` as a real directory until 2026-09-05 — Cursor could see it and Claude Code could not, and edits to it would have reached one harness and not the other, which is exactly the drift the symlink mirror exists to prevent. Every skill's canonical home is `.claude/skills/`; a real directory under `.cursor/skills/` is a defect, not a variant. Always-on Cursor rule `.cursor/rules/agentic-skill-routing.mdc` requires loading the matching skill when planning or implementing. Escalations from `fix-pass` reach the maintainer verbatim; the orchestrator never approves a boundary change itself.

**MCP surfaces:** `agon-cli` (`agon_*` — authoring, simulation, inspection, LLM planning, IPFS, blockchain, and the `agon_test_*` test harness; `pnpm run mcp:serve`) and `serena` (structural code queries). Prefer `agon_*` tools over shelling out to `agon.mjs`. Registration for both harnesses is documented in `packages/adapters-cli/src/mcp/README.md`.

---

## Workflow

```
Codex (ideation/plan)
    ↓
Claude Opus (orchestrate: milestone split + agent assignment)
    ↓  ← runs agent-context.sh to regenerate local-codex/CodeContext.md before each Codex handoff
Claude Sonnet/high (implement)  ← queries Serena MCP for structural lookups
    ↓
Claude Sonnet/medium (write base tests + TODO permutation stubs)
    ↓
Ollama (expand permutations in place via /local-test-gen)
    ↓
Claude (docs in the SAME diff as the code — Sonnet/medium descriptive, Opus/high normative;
         then commit ON A BRANCH + PR — never on main, see "Branching")
```

**Docs are not a trailing step.** The agent that changes behavior updates the affected docs in the same diff: it already holds the context, and a doc that contradicts the code is a live hazard, not cosmetic debt — 7 persona READMEs named `.mts` as the canonical source long after `.js` became it, so anyone following them would have edited a re-export shim and their change would silently never run.

**Benchmarks are not a step in this pipeline** and were removed from it on 2026-08-13.

### Codex — ideation, planning, adversarial verification, mechanical implementation

- Produces `local-codex/Plan.md` from a prompt or spec; runs adversarial review on completed diffs.
- Every adversarial review answers two questions: (1) **Correctness** — does the diff satisfy the milestone spec? (2) **Simplicity** — is it 3× more complex than the simplest solution, and if so what is the specific rewrite?
- **Implements well-specified mechanical milestones** (decided 2026-07-18): call-site threading behind an already-designed controller API, lint/guard sweeps, bulk test migration to the persona naming scheme, characterization tests written to an explicit spec. The spec must name target files, the exact API to call, validation commands, and a stop condition; Claude verifies the output against those commands before it counts as done.
- Does **not** design persona controller APIs, change artifact schemas, or make pricing-policy decisions — those stay with Claude, escalating to the maintainer per `CLAUDE.md`.
- Uses Serena for structural navigation and `rg` for literal text; if Serena is unavailable it says so and reads the files rather than guessing from filenames.

### Claude Opus — orchestration

- Reads the plan, sizes milestones, assigns each to the right agent, and identifies dependency order before any coding starts.
- Size bands: `XS` ≤ 30 min / ≤ 100 LOC / ≤ 2 files · `S` ≤ 1 hr / ≤ 250 LOC / ≤ 5 files · `M` ≤ 2 hr / ≤ 500 LOC / ≤ 8 files. Anything larger, crossing multiple packages, or changing architecture is split first.
- At most one `M` or two `S` milestones per Codex task, then stop and produce a handoff summary.
- Each milestone names: target files, tests, validation commands, and an explicit stop condition.

### Claude Sonnet/high — implementation

- Implements production code from the milestone spec; refactors clear violations of the enforcement checklist without asking. Preserves intent, corrects structure.

### Claude Sonnet/medium — base tests

- Writes the base test file for each coding milestone, ending with a `## TODO: Test Permutations` section — plain-language stubs for edge cases and boundary conditions. That section is the handoff signal to Ollama.
  ```
  ## TODO: Test Permutations
  // - advance() with empty payload should return idle state
  // - advance() with null correlationId should throw validation error
  // - context with circular reference should fail serialization guard
  ```
- Read `tests/README.md` (the repo-local playbook) before delegating expansion work.

### Ollama — permutation expansion

- Triggered by `/local-test-gen`; auto-detects the warm model, `--model` overrides, remote GPU via `remote-ollama-mac run-local --profile dual`.
- Must read `tests/README.md` first. Uses the `agon_test_*` MCP tools to discover patterns, scaffold or insert cases, and run narrow scopes.
- May run bounded CLI argument/option permutations around one command family at a time, then build tests from the distinct failure classes it finds.
- Does not make architecture decisions and does not modify production code.

### Documentation and commits — Claude

Documentation moved from GitHub Copilot to Claude on 2026-07-27. Two tiers by stakes: **descriptive** (Sonnet/medium — the content follows from a diff that already exists; the work is accuracy and concision) and **normative** (Opus/high — architectural law that every later agent obeys, where an error propagates silently; maintainer sign-off required). Which files fall in which tier is in `CLAUDE.md → Enforcement Checklist → Documentation`. Commit or push only when the maintainer asks.

---

## Branching — every change goes through a branch and a PR

**No commit ever lands on `main` directly. No exception for size, urgency, or which agent is
driving** — Claude, Codex, Cursor and the maintainer are bound identically. A one-character typo fix
takes a branch and a PR, the same as a milestone. Size was never the thing that made a direct commit
safe; it only made it feel safe.

```bash
git switch -c <type>/<short-description>     # feat/ fix/ chore/ docs/ test/ refactor/
# ... work, with the gates green ...
git push -u origin HEAD
gh pr create --fill
gh pr merge --squash --delete-branch         # merges, deletes the branch here AND on origin
git fetch --prune                            # drop any other remote-tracking refs already gone
```

**`gh pr merge --delete-branch` is the whole cleanup step.** It removes the remote branch and the
local one in a single command, which is why it is written this way rather than as a merge followed
by two deletes people forget. A branch that outlives its merged PR is not free: it is one more ref
that looks like live work to the next agent reading `git branch -a`.

**Branch naming:** `<type>/<short-description>`, lowercase, hyphenated — `fix/actor-motivation-drift`,
`chore/forbid-direct-commits-to-main`. The type prefix matches the commit type.

### What enforces this, and what does not

| Layer | What it actually does |
|---|---|
| `.githooks/pre-commit` | refuses a commit made while `main` or `master` is checked out |
| `.githooks/pre-push` | refuses a push whose **destination** is `main` — including `git push origin HEAD:main` from a feature branch, which a local-name check would wave through |
| `Protect Main` ruleset | `deletion`, `non_fast_forward`, **and `pull_request`** (see below) |

The hooks live in `.githooks/` and are activated by `core.hooksPath`, set by
`scripts/setup/install-git-hooks.sh` and run from `session-refresh.sh` on every session.
`.git/hooks` is **not** versioned, so a hook installed there would protect one clone and silently
protect nothing on the next one — including every cloud agent VM, which is exactly where an
unattended agent would commit to main with nothing to stop it.

⚠️ **These are guards, not walls.** `git commit --no-verify` bypasses the hooks, and the ruleset
carries a repository-role bypass that lets an admin push straight through — which is how two commits
reached `main` by hand on 2026-09-06, each reporting `Bypassed rule violations`. The guard exists to
stop the accident and to make the deliberate override *visible*. **A bypass is a thing you report,
not a thing you quietly use.**

### `main` requires a PR — verified 2026-09-06

The `Protect Main` ruleset gained a `pull_request` rule at some point after the 2026-08-21 check, and
this file continued to assert it had none. Current state, from
`gh api repos/KomplexMojo/agon/rulesets/14943811`:

- rules: `deletion`, `non_fast_forward`, `pull_request`
- `required_approving_review_count: 0` — a PR is required, **an approval is not**
- `bypass_actors`: repository role `5` (admin), `bypass_mode: always`

So the PR requirement and the solo-project model are not in tension: open the PR, merge it yourself,
no reviewer waits on anything. Re-check with the command above before restating any of this — the
previous version of this claim was carried forward for two weeks after it stopped being true.

## Review — solo project, self-merge is the normal path

**No human second reviewer exists, and none is coming.** Do not write, plan, or report as though a PR is waiting on one.

- **`main` requires a PR, but no reviewer.** The `Protect Main` ruleset carries `deletion`, `non_fast_forward` and `pull_request` with `required_approving_review_count: 0`, plus a repository-role bypass. Re-verified 2026-09-06 — the earlier note here claimed there was no `pull_request` rule, which had stopped being true. Details and the verification command: *Branching — every change goes through a branch and a PR* above.
- **CI runs the gates.** `.github/workflows/ci.yml` runs `pnpm run typecheck`, `pnpm run test` and `pnpm run build:engine` on every PR and on `main`. **A PR merges when the `ci` check is green.** `claude-code-review.yml` stays advisory: it comments and blocks nothing. Run the same gates locally before pushing; benchmarks and `sim:sweep` stay out of CI.
- A PR is still worth opening — it is the reviewable unit and where the reasoning is indexed — but it is a **record, not a gate**. Never block on, or ask the maintainer to arrange, a review.

**What replaces a reviewer, and is therefore not optional:**

| Instead of a reviewer | The obligation |
|---|---|
| a second pair of eyes on correctness | the **gates**: `pnpm run test`, `pnpm run typecheck` at zero, the `tests/architecture/` guards, the persona-boundary allowlist |
| someone asking "does this test actually work?" | a **perturbation check** per milestone — the specific change that must turn the test red, run and reported |
| a reviewer noticing a judgement call | judgement calls stated **in the commit message**, not left implicit |
| a reviewer catching a stale claim | any factual claim about repo or GitHub state is **checked before it is written**, never carried forward from an earlier note |

⇒ *Losing the reviewer raises the bar on the evidence; it does not lower it.* The commit message is where a future reader — an agent, not a human — reconstructs why.

---

## Diagnosis before change (2026-09-04)

**The gates catch broken code. Nothing catches a correct change aimed at the wrong mechanism.**

Seven false assertions were made in one session and each was retracted: a wiring change that was a
complete no-op, two measurement-driver bugs, a verdict from a single hand-drawn board that reversed
when the domain widened, a constant whose comment asserted an untested cause, and a milestone that
was specced, built, measured at exactly zero effect, and reverted. Nothing shipped broken — every
one was caught by a control, a precondition, or an independent oracle. But they were caught *after*
the work, and they all share one cause: **a causal story was formed and then built on without the
story itself being tested.** Diagnosis was the last step instead of the first.

The clearest case: a milestone hypothesised that `intentClass 300 > 200` caused an actor's myopia,
specced against it, implemented it, bumped a contract version — and measured no change at all,
because the winning candidate was ranked 600 and nobody had looked at which candidate actually won.
One trace, before the spec, would have cost thirty seconds.

| Rule | The failure it prevents |
|---|---|
| **1. Trace before you spec.** Any "X causes Y" claim about EXISTING behaviour requires printing the actual path once, first. | Reading the code correctly and still getting the mechanism wrong — which happened, because reading shows every branch and a trace shows the one that fires. |
| **2. A comment must not assert a cause you have not tested.** If a constant's comment explains *why that value*, there is a measurement behind it or it says `unverified`. | A subdivision floor documented as "below this, a crash is a defect rather than a size problem". It was false, and it failed its own sweep on that claim. |
| **3. One instance is a hypothesis, not a finding.** A result from a single board, fixture, or profile is labelled as provisional until the domain is enumerated. | A hand-drawn board reported a control as *worse* than the policy; enumerating boards reversed the verdict outright. |
| **4. Report the widest evidence, not the first that confirms.** Run the wide profile before a verdict, especially when the narrow one agrees with you. | A change that showed zero regressions at gate bounds and 190 failures at sweep bounds. |

⚠️ **Rule 4 has teeth in both directions.** The narrow profile agreeing with a hypothesis is the
moment to widen, not the moment to report. A confirming cheap result is the least informative kind.

**This does not replace the perturbation check above; it precedes it.** Perturbation asks *does this
test have teeth*. Diagnosis asks *is this the mechanism at all*. A perturbed test around the wrong
mechanism is a well-built guard on a door nobody uses.

⇒ *State plainly which register a claim is in.* "Measured" and "expected" are different words and a
report that blurs them spends the maintainer's attention on corrections. A hypothesis reported in
the confident register of a finding is the failure this section exists to stop.

## Working agreement

- Connect requirements → tests → code in the same change set whenever feasible.
- Prefer small, reviewable diffs over large refactors.
- Architecture boundary changes update the charter + diagram in the SAME diff (Opus/high, maintainer sign-off).
- Conform to the enforcement checklist in `CLAUDE.md` before handoff.
- Guardrails, restated because they are absolute: dependency direction is adapters/ui → runtime → core-ts · `core-ts` performs no IO and imports nothing outside itself · external IO only through adapters at the ports boundary.
- **Issues by default, batched builds (Darren, 2026-12-22; full rule at the top of `CLAUDE.md`).** Every identified change gets a `gh issue` without asking; build it only if it blocks the current task, otherwise in a batched session that scans for overlap first.
- **Clean-up found but not required by the spec gets logged, not done.** Dead code, stale docs, a
  drive-by fix, a design direction worth exploring, a disposition left open on purpose — anything
  noticed while executing a milestone that CLAUDE.md's "every changed line traces to the current
  milestone spec" would forbid fixing inline — becomes a `gh issue create`, not a code change and
  not a paragraph buried in the plan doc's prose. The issue must stand alone for an agent with no
  memory of this session: what's wrong/deferred and why, the source plan/PR it was found in, enough
  of the surrounding evidence to act on without re-deriving it, and why it's deferred rather than
  urgent. Label by kind (`enhancement`, `bug`, `question`) — see #135 and #136 for the shape this
  should take. Do not open an issue for something you can fix in the current diff in under a few
  lines; that's just the fix, not a clean-up backlog item.

## File placement

| What | Where |
|---|---|
| Runtime code (personas, ports, runner, contracts) | `packages/runtime/src/` |
| Core deterministic logic | `packages/core-ts/src/` |
| Web adapters | `packages/adapters-web/src/adapters/` |
| CLI adapters, commands, MCP server | `packages/adapters-cli/src/` |
| Test adapters (fixture doubles) | `packages/adapters-test/src/` |
| UI code | `packages/ui-ascii/src/` (the reference terminal client; game clients live in Primordial) |
| Tests | `tests/**` — persona behavior in `tests/personas/<persona>/`, boundary guards in `tests/architecture/` |
| Shared fixtures | `tests/fixtures/**` (negative cases in `tests/fixtures/artifacts/invalid/`) |

## Naming conventions

- Artifacts and schemas follow `packages/runtime/src/contracts/artifacts.ts`.
- Fixture files: `<schema>-v1-<label>.json` (e.g. `intent-envelope-v1-basic.json`).
- Persona behavior tests: `tests/personas/<persona>/<persona>-<behavior>.test.*`.
- CLI flags mirror `packages/adapters-cli/src/cli/agon.mjs` and its README examples.

## UI development

- The framework's only client is the reference terminal client, `packages/ui-ascii/` (tests under `tests/ui-ascii/`). The browser UI (`ui-web`) was archived in the private Primordial repository (#744), where the phone app and graphical clients live; they reach the framework through `tests/architecture/framework-game-boundary.json`'s API surface.
- Start here: `docs/human-interfaces.md` (offline CLI quickstart).
- ⚠️ The Google Stitch MCP integration is **gone** — its POC files were deleted, the `Design.md` this file used to cite has never existed since, and the root `.env.example` (which held nothing but `STITCH_API_KEY`) was removed 2026-08-21. Nothing in the repo reads a Stitch key any more.

## Test strategy

- Default runner: `pnpm run test` → Vitest. Fixture-based for anything deterministic; no test touches a live external service.
- Add negative fixtures under `tests/fixtures/artifacts/invalid/` when adding validation.
- Base tests are Sonnet/medium's output; permutations are Ollama's.
- **Persona alignment (enforced by `tests/architecture/persona-test-layout.test.js`):** persona behavior tests live in `tests/personas/<persona>/`, not `tests/runtime/`. A test that asserts only a state label is legacy — remove it only after a behavior test replaces it, never before; until then it is the safety net.

## Simulation strategy

Unit tests check the code; benchmarks probe the non-deterministic LLM surface; **simulations check what levels do when they play**. The kernel is deterministic, so a simulation is as repeatable as a unit test and runs on every change.

- A scenario is a level built through `agon create` (so the Allocator prices it and every persona builds it as for a player) and run headless with `agon run`. Never hand-write a level for one.
- Catalogues: `tests/simulations/scenarios/core.json` (small levels, 40 ticks, run by `pnpm run test`) and `sweep.json` (everything else worth watching, run only by the sweep). Logic: `scripts/testing/simulation-lib.mjs`.
- **Rules** are properties every level must satisfy (no refused-proposal streaks, no silent mobile actor, no free casts, nothing defeated on tick 1, no touching objects, authored vitals kept, expected exits happen, an attacking actor with a hostile in sight and cast reach lands a cast within 10 turns). A rule violation in the core set fails the suite. An open violation is listed on its scenario as `knownIssues` with an issue number; the suite also fails when a listed one stops happening, so **fixing that issue includes deleting its entry**.
- **Metrics** (first exit, exits, defeats, health lost, casts, moves, accept rate) are reported, never asserted: balance changes move them on purpose. `pnpm run sim:sweep` runs both catalogues, writes `report.md`/`report.json` and compares with the previous report. Pass `--out-dir /mnt/project-files/simulations` where that shared folder exists so each run compares with the last one.
- **Unattended issue runs** end with `pnpm run sim:sweep -- --out-dir /mnt/project-files/simulations` and put its *Rules* and *Metric changes* sections in the run summary.
- A bug a simulation finds is fixed with a unit or behaviour test as well; the simulation is the detector, not the only guard. A new mechanic adds a core scenario when it can be seen in a small level.

## Benchmark strategy

Tests verify correctness; benchmarks verify that the LLM tool-call surface holds up under permutation load and budget stress.

Canonical content-gen scenario count: 100 (source: `loadScenarioCatalog()`).

🔴 **A benchmark is a discovery instrument, not a test suite. Never use one to catch what a
deterministic test can catch.**

A full run costs ~14 hours across six GPU configurations and answers non-deterministically. Most of
what it surfaces is not model behaviour at all — it is a property of the code that holds or fails
whichever model is driving. Measured on run `2026-08-28T17-48-28`, of 173 failures only two classes
genuinely required a model:

| question | needs a model? |
|---|---|
| does the schema advertise a shape the CLI rejects? | no — a pure function of schema and parser |
| is a required enum missing? is a grammar unparseable? | no |
| what is the minimum spend for this spec? does the tile budget suffice? | no — arithmetic |
| can a hazard be placed in a room of this size? | no — geometry |
| should a parser-level 500 abort the run? | no — policy |
| **does the model CHOOSE a valid shape?** | **yes** |
| **can the model budget under pressure?** | **yes** |

So: when a run surfaces a failure, the question is *which property should have caught this*, and the
answer belongs in `pnpm run test` where it fails in seconds. A recorded `toolArgs` that broke
something is a free, non-synthetic fixture — replay it through
`normalizeToolArgs → buildArgv → agon create` with no LLM. Do not hand-write such a case: a
hand-written sample passes against a defective schema too, which makes it a mirror of the defect
rather than a guard on it.

A fix is proven by a deterministic test flipping red to green. Re-run a benchmark only to ask
whether model BEHAVIOUR changed — never to ask whether the code is correct now.

**There are two kinds of benchmark run, and only one of them is outside the development process.**

### Local debug runs — IN the loop (maintainer, 2026-08-25)

`run-content-gen --local` drives the developer machine's own Ollama through the real pipeline. It is
a **debugging instrument for code deltas**: change something, see what it does to authoring
behaviour, before handing off. Agents may run these.

- Run them on a **subset** — a tier, a handful of scenario ids — not the full 100. This is a probe,
  not a measurement.
- Their manifest records `matrix: "local-unversioned"`, so a local result can never be mistaken for
  a qualifying baseline or published as one. That property is the licence for this exemption; do not
  remove it.
- **The benchmark tooling lives in the private KomplexMojo/agon-ops repository** (#871): the harness
  (`tools/remote-ollama-control`, `tools/benchmark`), the preflight, the result reader and their
  tests. Every path in this section is relative to an agon-ops checkout beside agon. agon keeps only
  the deterministic failure-corpus replay (`tests/integration/benchmark-failure-corpus-replay.test.js`).
- **Run `scripts/benchmark-preflight.sh` first.** Every way this setup breaks is silent — an unset
  `OLLAMA_MODELS` makes `ollama list` return empty rather than erroring, and a stale identity pin
  compares incomparable runs without complaint. The preflight is the difference between a failed run
  and a run that quietly measures nothing.
- Still **not a gate**: a local number never blocks or approves a merge.

### Full-scale runs — OUTSIDE the development process (maintainer, 2026-08-13)

🔴 The remote matrix on the benchmark box remains a standalone offline tool, run against code
changes, never inside the loop. It is where comparison and qualification happen.

- **Never start a full remote matrix run from a session**, and never schedule work around one.
- **Nothing is benchmark-gated** — no milestone, decision, PR, or merge waits on a result.
- **Read before running.** Fetch `benchmark-results`, then use `benchmark-result-reader.js` with
  `latest_attempt` for current health or `latest_success` for the last qualifying baseline. The
  reader rejects stale scenario or matrix identities.
- **Pass bars and baselines belong to the standalone tool.** Do not treat them as merge conditions,
  and do not quote a historical number as a baseline without its source commit and hashes.
- Compact structured evidence is committed only to `benchmark-results`; raw prompts, generations,
  artifacts, and telemetry remain local. Result-branch commits cannot trigger source benchmarks.
- Results are **offline evidence** (charter: they "cannot rewrite routing policy without an explicit,
  versioned promotion"). A regression is a signal to read and investigate, not routing policy.
- **The one obligation:** if a change touches the `agon_create` tool schema, `buildArgv`, entity normalization, or CLI arg mapping, say so in the commit message so a nightly result can be attributed to it.

**Where the benchmarks live (verified 2026-08-21):**

🔒 **Hands off until Codex finishes (maintainer, 2026-08-21).** Do not modify the benchmark branches,
the working clones, or the program docs below while the Codex effort is in flight — that includes
committing its loose working-tree changes, moving files into git, or tidying. Report state; change nothing.

- **The catalog and harness are under source control**, on agon's `codex/benchmark-catalog` branch (working clone `~/Documents/GitHub/agon-benchmark`). 28 tracked files under `tools/remote-ollama-control/benchmarks/` — the canonical content-gen catalog is **100 scenarios** (25 simple · 25 affinity · 25 complex · 25 constrained) plus the execution and abstract-plan catalogs and their schemas. Results publish to the `benchmark-results` branch.
- **That branch has not merged**: 9 ahead of `main`, 20 behind. agon `main` no longer carries a harness; the copy that was under `tools/` is in agon-ops (#871).
- `codex/benchmark-e3` exists **only locally** (`~/Documents/GitHub/agon-benchmark-e3`), with no commits of its own — its E3 work is entirely uncommitted working-tree change.
- **The program roadmap and execution record are NOT under source control:** `local-codex/Plan-Benchmark.md` and `local-codex/Documentation-Benchmark.md` — `local-codex/` is gitignored, and unlike `Plan.md` these two are real files, not vault symlinks. They exist on one machine with no backup.
- Run output (`tools/remote-ollama-control/results/`, 7.6 GB) is gitignored by design and stays that way.
- **Nothing benchmark-related is in the Obsidian vault.** The cross-device-consistency rationale that once justified syncing them no longer applies.

## Large-change artifacts

- For large deliverables, `local-codex/Prompt.md`, `Plan.md`, `Implement.md`, and `Documentation.md` are the execution source of truth. Read all four before making code changes.
- Execute milestones as requirements → tests → code → validation, and update `local-codex/Documentation.md` (status, decisions, validation log) before handoff.

## Pre-handoff checklist (before commit)

- `local-codex/CodeContext.md` regenerated via `agent-context.sh` before this task started.
- Requirements → tests → code traceable in the diff.
- Dependency direction intact; no `core-ts` IO or forbidden imports.
- Personas are pure FSMs: `view()` + `advance(event, payload)`, clock injected, context serializable.
- Persona boundary respected: no imports of persona internals from outside the persona directory; no domain logic in glue code.
- All boundary-crossing data uses a versioned schema from `contracts/artifacts.ts`.
- New files in the correct package (see file placement).
- Base test file present, ending in `## TODO: Test Permutations` stubs (or Ollama has already expanded them).
- If the change targets EXISTING behaviour: the mechanism was traced before the fix was designed, and the trace is quoted in the commit message — see `## Diagnosis before change`. A change that measures no effect is the symptom this catches late.
- `pnpm run test` and `pnpm run typecheck` pass, or a documented reason for skipping. Perturbation check run and reported.
- Any measured claim in the commit message or PR names the domain it was measured over, and the widest profile run — not the narrowest that agreed.
- Docs updated IN THIS DIFF if behavior or boundaries changed — a doc that now contradicts the code is a blocking defect.
- If `agon_create` schema, CLI arg mapping, or entity normalization changed: noted in the commit message. **Do not run a benchmark.**
- Anything noticed outside the spec (dead code, stale docs, an open disposition, a design direction) is logged as a `gh issue`, not fixed inline and not left as a comment or a plan-doc aside — see `## Working agreement`.

---

## Vault-Backed Knowledge Management

This repo is paired with an Obsidian vault holding non-load-bearing knowledge. `local-codex/` is **symlinks** into it: reads and writes of `Plan.md`, `Prompt.md`, `Implement.md`, `Documentation.md`, `Dictation.md`, and `CodeContext.md` transparently target `~/vault/plans/active/...` and `~/vault/sources/codex-snapshots/...`.

For Codex specifically: active plan `local-codex/Plan.md`, active prompt `local-codex/Prompt.md`, orientation snapshot `local-codex/CodeContext.md`, cheatsheets `~/vault/concepts/CODEX-CHEATSHEET.md` and `~/vault/concepts/MODEL-SELECTION-CHEATSHEET.md`. Session decisions are saved by Claude's `/save` to `~/vault/decisions/`; Codex reads decisions but does not author them.

Setup: `bash scripts/setup/setup-km.sh` on each machine. **Vault storage hazards and the retired session hooks are in `CLAUDE.md → Vault-Backed Knowledge Management` — read them before writing anything into the vault.**
