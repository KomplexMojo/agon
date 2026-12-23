/**
 * The command kernel's `replay`, moved verbatim from kernel.js's closure (#862).
 * `createCommandKernel` passes the host functions it resolved as `ctx`.
 */
import { RUN_PROOF_RESULT_FIELDS, runProofDifferences, validateRunProof } from "../../contracts/run-proof.js";
import { createRuntime } from "../../runner/runtime.js";
import { compareRunFrames, compareRuntimeDecisionCaptureSummaries, compareRuntimeDecisionSummaries, createDeterministicClock, resolveClockSeed } from "../run-helpers.js";
import { proveRun, readLevelPricing } from "./run-proof.js";
import { SCHEMAS, assertSchema, buildAffinityEffectsFromInitialState, createCommandRuntimeCore } from "./helpers.js";

export function createReplayCommands(ctx) {
  const { defaultRunCommandOutDir, dirname, exists, join, log, makeId, readJson, resolvePath, writeJson } = ctx;

  async function readExpectedProof(path) {
    if (!(await exists(path))) return null;
    const proof = await readJson(path);
    const { ok, errors } = validateRunProof(proof);
    if (!ok) throw new Error(`${path} is not a valid run proof: ${errors.join("; ")}.`);
    return proof;
  }

  async function replay(args) {
    const simConfigPath = resolvePath(args["sim-config"]);
    const initialStatePath = resolvePath(args["initial-state"]);
    const executionPolicyPath = resolvePath(args["execution-policy"]);
    const tickFramesPath = resolvePath(args["tick-frames"]);
    const runId = makeId("replay");
    const outDir = resolvePath(args["out-dir"]) || defaultRunCommandOutDir("replay", runId);

    if (!simConfigPath || !initialStatePath || !tickFramesPath) {
      throw new Error("replay requires --sim-config, --initial-state, and --tick-frames.");
    }
    // #925: the run's own proof, written beside its frames, says which seed it ran on; frames do not.
    const expectedProof = await readExpectedProof(join(dirname(tickFramesPath), "run-proof.json"));
    const seed = args.seed !== undefined ? Number(args.seed) : expectedProof?.seed ?? 0;
    if (!Number.isFinite(seed)) {
      throw new Error("replay requires a valid --seed value.");
    }
    const simConfig = await readJson(simConfigPath);
    assertSchema(simConfig, SCHEMAS.simConfig);
    const initialState = await readJson(initialStatePath);
    assertSchema(initialState, SCHEMAS.initialState);
    let executionPolicy = null;
    if (executionPolicyPath) {
      executionPolicy = await readJson(executionPolicyPath);
      assertSchema(executionPolicy, SCHEMAS.executionPolicy);
    }

    const expectedFrames = await readJson(tickFramesPath);
    const ticks = args.ticks !== undefined
      ? Number(args.ticks)
      : Math.max(0, ...expectedFrames.map((frame) => frame.tick));
    if (!Number.isFinite(ticks) || ticks < 0) {
      throw new Error("replay requires a valid --ticks value.");
    }

    const clock = createDeterministicClock(resolveClockSeed(simConfig, initialState));
    const core = createCommandRuntimeCore();
    const runtime = createRuntime({ core, adapters: {}, runId, clock });
    await runtime.init({ seed, simConfig, initialState, clock, affinityEffects: buildAffinityEffectsFromInitialState(initialState) });
    for (let i = 0; i < ticks; i += 1) {
      await runtime.step();
    }

    const actualFrames = runtime.getTickFrames();
    const frameComparison = compareRunFrames(expectedFrames, actualFrames);
    const runtimeDecisionComparison = compareRuntimeDecisionSummaries(expectedFrames, actualFrames);
    const runtimeDecisionCaptureComparison = compareRuntimeDecisionCaptureSummaries(expectedFrames, actualFrames);

    // #925: the proof is of the run being replayed, so it carries that run's id; `runProof` says
    // whether the replay reached what the run's own proof claims, and where it did not.
    const runProof = proveRun({
      runtime, simConfig, initialState, runId: expectedFrames[0]?.meta?.runId || runId, createdAt: clock(), executionPolicy,
      pricing: await readLevelPricing(ctx, { simConfig, simConfigPath }),
    });
    // A receipt or a policy that was not supplied is named, but does not make the run a different one.
    const differences = expectedProof ? runProofDifferences(expectedProof, runProof) : [];
    const sameResult = !differences.some((field) => RUN_PROOF_RESULT_FIELDS.includes(field));

    const summary = {
      match: frameComparison.match && runtimeDecisionComparison.match && runtimeDecisionCaptureComparison.match
        && sameResult,
      expectedFrames: frameComparison.expectedFrames,
      actualFrames: frameComparison.actualFrames,
      mismatches: frameComparison.mismatches,
      firstMismatch: frameComparison.firstMismatch,
      runtimeDecisions: runtimeDecisionComparison,
      runtimeDecisionCaptures: runtimeDecisionCaptureComparison,
      runProof: expectedProof && { match: sameResult, differences },
    };

    await writeJson(join(outDir, "replay-summary.json"), summary);
    await writeJson(join(outDir, "replay-tick-frames.json"), actualFrames);
    await writeJson(join(outDir, "run-proof.json"), runProof);

    log(`replay: wrote ${outDir}`);
    return { outDir };
  }

  return { replay };
}
