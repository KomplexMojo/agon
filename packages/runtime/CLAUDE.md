# runtime

Package-specific rules. Root `CLAUDE.md` has the rules that apply everywhere; this is what only
matters while you're inside `runtime` (persona FSMs, tick orchestration, artifact contracts,
effect routing).

## Persona state machines

Each persona is a deterministic state machine. Clock injected (never read directly). Context
serializable (no class instances, no functions). Effects returned as data and routed via
`ports/effects.js`, never executed inline.

```typescript
// controller.js
constructor(adapters, config)
advance(event, payload): { nextState, effects }
// state-machine.js
view(): PersonaState
advance(event, payload): { state, context, effects }
```

| Persona | Tick Phases | Responsibility |
|---|---|---|
| Orchestrator | observe, decide, emit | External interaction and workflow coordination |
| Director | decide | Intent translation: BuildSpec → PlanArtifact → SimConfig |
| Configurator | init, observe | Configuration assembly, validation, locking |
| Actor | observe, decide | Action proposal generation |
| Allocator | observe, decide | Budget and resource allocation policy |
| Annotator | emit, summarize | Telemetry capture and normalization |
| Moderator | all | Tick control, ordering strategy, effect fulfillment |

New personas require `controller.js`, `state-machine.js`, `persona.js`, a `README.md`, and at
least one state handler.

## Artifacts

All boundary-crossing data uses a versioned schema from `src/contracts/artifacts.ts`:
`{ schema: "agon/ArtifactName", schemaVersion: 1, meta: ArtifactMeta }`. Evolve `schemaVersion` on
breaking changes; never remove or rename fields in place.

## Enforcement

Pure FSM (`view()` + `advance`) · clock injected · context serializable · effects returned as data
· new persona folders complete (see above) · no imports of persona internals from outside the
persona directory (controllers only) · no domain logic in glue (kernel, card-authoring,
orchestrate-build, adapters) · persona states must gate real behavior — label-only states are
defects · all pricing goes through the Allocator (base costs in `base-costs.json`, formulas in
Allocator code, no silent fallbacks) · **no parallel paths**: every flow goes through every
persona its charter step names; a missing input selects that persona's default, never skips the
persona (charter → "No parallel paths"; `tests/architecture/persona-bypass.test.js`, #275) · each
persona stamps `meta.producedBy` on what it emits, never glue (`contracts/persona-stamps.js`,
`tests/architecture/persona-stamps.test.mjs`).

See root `CLAUDE.md` → Delegating work for the `/persona-*` skill routing table — load the owning
skill before editing persona domain logic here, don't default to a full-package sweep.
