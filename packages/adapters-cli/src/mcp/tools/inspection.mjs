import {
  buildArgv,
  createTool,
  pathSchema,
  stringSchema,
  withCommonOutput,
} from "./shared.mjs";

export const inspectionTools = [
  createTool({
    name: "agon_schemas",
    description: "List the schema catalog used by the runtime.",
    command: "schemas",
    inputSchema: {
      properties: {
        outDir: pathSchema("Optional output directory for schemas.json."),
      },
    },
    buildArgs: (args) => buildArgv(args, [{ key: "outDir", flag: "out-dir" }]),
  }),
  createTool({
    name: "agon_inspect",
    description: "Summarise a finished run from its tick frames file, effects included. Reads files only: it runs nothing. For the list of a run's files use agon_show.",
    command: "inspect",
    inputSchema: {
      required: ["tickFrames"],
      properties: withCommonOutput({
        tickFrames: pathSchema("Tick frames path."),
        effectsLog: pathSchema("Effects log path."),
        buildDir: pathSchema("Build output directory; adds its solver decisions line."),
      }, []),
    },
    buildArgs: (args) => buildArgv(args, [
      { key: "tickFrames", flag: "tick-frames" },
      { key: "effectsLog", flag: "effects-log" },
      { key: "buildDir", flag: "build-dir" },
      { key: "outDir", flag: "out-dir" },
    ]),
  }),
  createTool({
    name: "agon_narrate",
    description: "Generate a narrative artifact from frames and initial state.",
    command: "narrate",
    inputSchema: {
      required: ["tickFrames", "initialState"],
      properties: withCommonOutput({
        tickFrames: pathSchema("Tick frames path."),
        initialState: pathSchema("Initial state path."),
      }, []),
    },
    buildArgs: (args) => buildArgv(args, [
      { key: "tickFrames", flag: "tick-frames" },
      { key: "initialState", flag: "initial-state" },
      { key: "outDir", flag: "out-dir" },
    ]),
  }),
  createTool({
    name: "agon_show",
    description: "Show the indexed artifacts for an existing run. Get run ids from agon_runs_list. To summarise what happened tick by tick use agon_inspect.",
    command: "show",
    inputSchema: {
      required: ["runId"],
      properties: {
        runId: stringSchema("Run id."),
      },
    },
    buildArgs: (args) => buildArgv(args, [{ key: "runId", flag: "run-id" }]),
  }),
  createTool({
    name: "agon_content_id",
    description: "Print the content id of one artifact file.",
    command: "content-id",
    inputSchema: {
      required: ["file"],
      properties: {
        file: pathSchema("Artifact JSON path."),
      },
    },
    buildArgs: (args) => buildArgv(args, [{ key: "file", flag: "file" }]),
  }),
  createTool({
    name: "agon_diff",
    description: "Diff two existing runs.",
    command: "diff",
    inputSchema: {
      required: ["runA", "runB"],
      properties: {
        runA: stringSchema("First run id."),
        runB: stringSchema("Second run id."),
      },
    },
    buildArgs: (args) => buildArgv(args, [
      { key: "runA", flag: "run-a" },
      { key: "runB", flag: "run-b" },
    ]),
  }),
  createTool({
    name: "agon_runs_list",
    description: "List indexed runs from the artifacts directory.",
    command: "runs",
    inputSchema: {
      properties: {},
    },
    buildArgs: () => ["list"],
  }),
];
