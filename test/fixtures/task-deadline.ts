import * as wf from "@temporalio/workflow";
import { TaskRuntime } from "../../src/execution/tasks/runtime.js";
import type { TaskEvent } from "../../src/execution/tasks/types.js";

const timerRequests: number[] = [];

export const interceptors: wf.WorkflowInterceptorsFactory = () => ({
  outbound: [{
    startTimer(input, next) {
      timerRequests.push(input.durationMs);
      return next({ ...input, durationMs: 1_000 });
    },
  }],
});

export async function delegatedCallWithoutReply() {
  const events: TaskEvent[] = [];
  const runtime = new TaskRuntime(undefined, wf.workflowInfo(), (event) => events.push(event));
  runtime.beginTurn();
  await runtime.admit(
    { name: "reviewer", agent: "main/subagents/reviewer", description: "Review work.", exposed: true },
    "unanswered",
    { message: "Do the review." },
    { current: null, initiator: null },
    { agent: "main", tool: "reviewer", input: null, callId: "unanswered" },
  );
  await wf.condition(runtime.ready);
  await runtime.finish();
  return { timerRequests, events, results: runtime.takeResults(), working: runtime.working() };
}
