import * as wf from "@temporalio/workflow";
import { PROGRAM_LIMITS } from "../../../src/execution/code-mode/limits.js";
import { driveProgram } from "../../../src/execution/dynamic-workflow/workflow.js";

export async function testCodeModeDriver(scenario: string) {
  let dispatched = 0;
  let reserved = 0;
  try {
    const output = await driveProgram({
      programId: scenario, step: 0,
      startedAtMs: Date.now() - (scenario === "elapsed" ? PROGRAM_LIMITS.elapsedMs - 2000 : 0),
      maxSubagents: 1,
      js: scenario === "source" ? "x".repeat(PROGRAM_LIMITS.source + 1) : "",
      agents: scenario === "input-envelope" ? { a: { description: "x".repeat(PROGRAM_LIMITS.envelope) } } : {},
    }, {
      progress() {},
      reserveHistory() {
        if (++reserved === 3 && scenario === "history") throw new Error("Insufficient test history space.");
      },
      async dispatch() {
        dispatched++;
        if (scenario === "elapsed") await wf.sleep("30 seconds");
        return scenario === "host-output" ? "x".repeat(PROGRAM_LIMITS.hostValue) : null;
      },
    });
    return { dispatched, output };
  } catch (error) {
    return { dispatched, error: error instanceof Error ? error.message : String(error) };
  }
}
