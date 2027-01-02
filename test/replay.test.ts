import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { DefaultLogger, Runtime, Worker } from "@temporalio/worker";
import { beforeAll, expect, test } from "vitest";
import { workflowBundlerOptions } from "../src/model-activity.js";

beforeAll(() => {
  Runtime.install({ logger: new DefaultLogger("ERROR") });
});

// Keep the original histories to exercise command ordering across worker upgrades.
// The tool-heartbeat baseline is e8a05a9, dynamic definitions d11438e, pre-client-tool approvals 9dfbb8b,
// T5 continuations and legacy T8 media/auth c6c8c64, T6 task settlement f5d6783, and the T8 review
// baseline 3a31ebd.
test.each([
  ["deferred-repair.json.gz", "teve:waiter:direct-confirm"],
  ["compaction-fidelity.json.gz", "teve:compactor:fitting"],
  ["token-estimates.json.gz", "teve:compactor:dense-usage"],
  ["background-steer.json.gz", "teve:standalone:steer-report"],
  ["overflow-recovery.json.gz", "teve:compactor:overflow-tools"],
  ["before-length-continuation.json.gz", "teve:weather:length-limit"],
  ["structured-overflow-recovery.json.gz", "teve:compactor:structured-overflow"],
  ["structured-recovery.json.gz", "teve:recovery:corrected"],
  ["review-before-approval-fixes.json.gz", "teve:waiter:t4-before-client-tools"],
  ["session-with-approvals.json.gz", "teve:waiter:parallel-approval"],
  ["session-before-approvals-pending.json.gz", "teve:waiter:before-approvals"],
  ["session-before-approvals.json.gz", "teve:waiter:before-approvals"],
  ["text-only-with-tools.json.gz", "teve:hooks:text-only"],
  ["session-with-dynamic-steps-1.json.gz", "teve:continued:dynamic-replay"],
  ["session-with-dynamic-steps-2.json.gz", "teve:continued:dynamic-replay"],
  ["session-before-dynamic-steps.json.gz", "teve:tenant:before-dynamic-steps"],
  ["claude-session-before-dynamic-steps.json.gz", "teve:coder:before-dynamic-steps"],
  ["deferred-approval-workflow.json.gz", "teve:waiter:deferred-confirm"],
  ["malformed-deferred-call.json.gz", "teve:waiter:invalid-wrapper"],
  ["mcp-operation-approval.json.gz", "teve:linker:protected-create"],
  ["session-with-tool-projection-1.json.gz", "teve:weather:ws4"],
  ["session-with-tool-projection-2.json.gz", "teve:weather:ws4"],
  ["weather-before-provider-search.json.gz", "teve:weather:ws4"],
  ["coder-before-provider-search.json.gz", "teve:coder:ws4"],
  ["claude-before-provider-search.json.gz", "teve:claude:ws4"],
  ["weather-before-tool-projection.json.gz", "teve:weather:ws4"],
  ["coder-before-tool-projection.json.gz", "teve:coder:ws4"],
  ["claude-before-tool-projection.json.gz", "teve:claude:ws4"],
  ["weather-before-tool-heartbeats.json.gz", "teve:weather:ws4"],
  ["coder-before-tool-heartbeats.json.gz", "teve:coder:ws4"],
  ["claude-before-tool-heartbeats.json.gz", "teve:claude:ws4"],
  ["session-before-reply-to.json.gz", "teve:waiter:before-reply-to"],
  ["session-with-keep-warm-1.json.gz", "teve:patient:with-keep-warm"],
  ["session-with-keep-warm-2.json.gz", "teve:patient:with-keep-warm"],
  ["session-with-keep-warm-3.json.gz", "teve:patient:with-keep-warm"],
  ["session-with-keep-warm-4.json.gz", "teve:patient:with-keep-warm"],
  ["session-with-keep-warm-5.json.gz", "teve:patient:with-keep-warm"],
  ["session-with-keep-warm-6.json.gz", "teve:patient:with-keep-warm"],
  ["session-before-keep-warm-1.json.gz", "teve:claude:before-keep-warm"],
  ["session-before-keep-warm-2.json.gz", "teve:claude:before-keep-warm"],
  ["session-before-keep-warm-3.json.gz", "teve:claude:before-keep-warm"],
  ["session-with-provider-structured-output.json.gz", "teve:native:with-provider-answer"],
  ["session-before-provider-structured-output.json.gz", "teve:weather:before-structured-output"],
  ["session-before-clear.json.gz", "teve:waiter:before-clear"],
  ["claude-session-before-steer.json.gz", "teve:coder:before-steer"],
  ["claude-session-over-steer.json.gz", "teve:coder:before-steer"],
  ["claude-session-with-images.json.gz", "teve:coder:images"],
  ["claude-session-images-cleared-by-old-worker.json.gz", "teve:coder:images-mixed"],
  ["claude-session-before-token-limit-1.json.gz", "teve:coder:before-token-limit"],
  ["claude-session-before-token-limit-2.json.gz", "teve:coder:before-token-limit"],
  ["claude-session-before-token-limit-3.json.gz", "teve:coder:before-token-limit"],
  ["claude-session-before-token-limit-4.json.gz", "teve:coder:before-token-limit"],
  ["session-before-memory.json.gz", "teve:compactor:before-memory"],
  ["channel-session-before-schedules.json.gz", "teve:waiter:chat:test:replay"],
  ["session-before-harness.json.gz", "teve:weather:before-harness"],
  ["continued-session-before-harness.json.gz", "teve:weather:before-harness"],
  ["waiter-session-before-harness.json.gz", "teve:waiter:before-harness"],
  ["session-before-session-context.json.gz", "teve:weather:before-session-context"],
  ["continued-session-before-session-context.json.gz", "teve:weather:before-session-context"],
  ["session-before-compaction.json.gz", "teve:weather:before-compaction"],
  ["session-0.1.0.json.gz", "teve:weather:replay"],
  ["sandbox-session-0.1.0.json.gz", "teve:coder:replay"],
  ["idle-stop-session-0.1.0.json.gz", "teve:idler:replay"],
  ["channel-session-0.1.0.json.gz", "teve:waiter:chat:test:replay"],
  ["channel-question-session-0.1.0.json.gz", "teve:waiter:chat:test:replay"],
  ["connection-session-0.1.0.json.gz", "teve:linker:replay"],
  ["t4-before-client-tools.json.gz", "teve:waiter:t4-before-client-tools"],
  ["t5-before-tasks-1.json.gz", "teve:main:t5-predecessor"],
  ["t5-before-tasks-2.json.gz", "teve:main:t5-predecessor"],
  ["t5-with-tasks-1.json.gz", "teve:main:parallel"],
  ["t5-with-tasks-2.json.gz", "teve:main:parallel"],
  ["t5-child-continued.json.gz", "teve:task:01a22a53-cde8-7845-9e0b-fda32a5c4a92:b583b915-9e59-4f29-8792-5ac830fc27e5"],
  ["t6-settled-predecessor.json.gz", "teve:main:t6-settled"],
  ["t6-task-wait-cancel.json.gz", "teve:main:t6-predecessor"],
  ["t6-program-paused.json.gz", "teve:main:restart"],
  ["t8-before-media-1.json.gz", "teve:coder:t8-baseline"],
  ["t8-before-media-2.json.gz", "teve:coder:t8-baseline"],
  ["t8-before-media-keep-warm.json.gz", "teve:warm:replay"],
  ["t8-before-auth-sign-in.json.gz", "teve:linker:sign-in"],
  ["t8-before-auth-withdrawn.json.gz", "teve:linker:withdrawn"],
  ["t8-with-media-1.json.gz", "teve:coder:t8-media-replay"],
  ["t8-with-media-2.json.gz", "teve:coder:t8-media-replay"],
  ["t8-media-before-auth-sign-in.json.gz", "teve:linker:sign-in"],
  ["t8-media-before-auth-withdrawn.json.gz", "teve:linker:withdrawn"],
  ["t8-with-auth.json.gz", "teve:linker:authorized"],
  ["t8-before-review-auth.json.gz", "teve:linker:authorized"],
  ["t8-before-review-media-1.json.gz", "teve:coder:t8-media-replay"],
  ["t8-before-review-media-2.json.gz", "teve:coder:t8-media-replay"],
  // The d7fd8d6 baseline parent admits two parallel children and holds for their replies.
  ["t5-before-fixes.json.gz", "teve:main:parallel"],
  // The 6f04cd0 baseline program has settled its child call and awaits its timer.
  ["t6-before-fixes.json.gz", "teve:main:restart"],
  // At b8a01b6 the child refuses each interaction before opening a prompt.
  ["t7-before-question-parent.json.gz", "teve:main:question"],
  ["t7-before-sign-in-parent.json.gz", "teve:main:sign-in"],
  ["t7-before-inline-sign-in-parent.json.gz", "teve:main:inline-sign-in"],
  // At b8a01b6 the foreground program suspends for a question, then resumes.
  ["t7-before-program.json.gz", "teve:main:ask"],
  // b2e7a2a returns an envelope from the unsandboxed inline sign-in probe, start and resume.
  ["default-path-before-fixes.json.gz", "teve:linker:authorized"],
  // At d27ca4a a static offering handles approvals, a typed answer, and a plain turn.
  ["review-d27ca4a-approvals.json.gz", "teve:waiter:t4-before-client-tools"],
  // At d27ca4a the parent starts two children, enters a held segment, and reads their results.
  ["review-d27ca4a-tasks.json.gz", "teve:main:parallel"],
  // At 54184aa a program calls an approved tool and a parent cancels a relayed question.
  ["t7-review-54184aa-program.json.gz", "teve:main:program-approve"],
  ["t7-review-54184aa-parent.json.gz", "teve:main:forward-cancel"],
  // At ef27264 the parent acknowledges a forwarded answer before the child settles it.
  ["t7-before-response-settlement-order.json.gz", "teve:main:eve-8853cf1c-8969-447c-9e94-79f7d6e72bcc"],
  // At cad618b a clear stops a program, interrupts two interactions, and rolls over after a queued turn.
  ["managed-before-clear-stream-retention.json.gz", "teve:managed:managed-clear"],
  ["session-before-steer-requeue.json.gz", "teve:waiter:before-steer-requeue"],
  ["hooks-0.4.4-tool-turn.json.gz", "teve:observer:hook-persist-1"],
  ["hooks-0.4.4-cancelled-turn.json.gz", "teve:observer:hook-cancel-1"],
  ["hooks-0.4.4-opening-cancel.json.gz", "teve:redirector:hook-redirect-1"],
  ["hooks-0.4.4-opening-error.json.gz", "teve:boom:hook-boom-1"],
  ["hooks-0.4.4-opening-emit.json.gz", "teve:emitter:hook-emit-1"],
  ["session-before-cancelled-turn-note.json.gz", "teve:waiter:before-cancelled-turn-note"],
  ["session-with-background-compaction.json.gz", "teve:background:wait"],
  ["length-limited-reply.json.gz", "teve:weather:length-limit"],
  ["deliver-before-continue-as-new.json.gz", "teve:waiter:gated:thread"],
  ["media-token-estimates.json.gz", "teve:compactor:tools"],
  ["delegated-model-lock.json.gz", "teve:open:open-binding"],
  ["approval-kept-on-steer.json.gz", "teve:main:steer-inner-approval-cancel"],
  ["deferred-schedule-repair.json.gz", "teve:planner:chat:plan:repair-forced"],
  ["tool-labels.json.gz", "teve:fetcher:labels"],
  ["retain-turn-caller.json.gz", "teve:main:retain"],
  ["retain-past-own-question.json.gz", "teve:main:retain-question"],
  ["credentialed-model-sign-in.json.gz", "teve:echo:credential-interactive"],
  ["remote-agent-task.json.gz", "teve:parent:eve-8c298f2c-731d-433e-9124-688181265e8e"],
])("the session in %s replays on this version's workflow", async (file, workflowId) => {
  const bytes = readFileSync(new URL(`./fixtures/histories/${file}`, import.meta.url));
  const history: unknown = JSON.parse((file.endsWith(".gz") ? gunzipSync(bytes) : bytes).toString("utf8"));

  await expect(
    Worker.runReplayHistory(
      {
        workflowsPath: fileURLToPath(new URL("../src/workflow.ts", import.meta.url)),
        bundlerOptions: workflowBundlerOptions,
      },
      history,
      workflowId
    )
  ).resolves.toBeUndefined();
});
