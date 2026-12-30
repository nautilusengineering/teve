import { TURN_STATE_QUERY, TurnParticipants } from "./active-turn.js";
import { STATE_COMMIT_UPDATE, STATE_MAX_ACTIVE_OPERATIONS, STATE_TOOL_FAILURE, SessionState, stateReadResult, } from "./session-state.js";
import { addTokenUsage, DEFAULT_SESSION_USAGE_LIMIT, SESSION_USAGE_LIMIT_REACHED, usageSince, ZERO_USAGE, } from "./session-budget.js";
import { approvalMemoryKey } from "./approval/evaluation.js";
import { assertWorkflowToolBudget, workflowToolJournalBytes } from "./workflow-tool.js";
import { FINAL_REPLY_TASK_SYSTEM_BLOCK, renderModelOutput, renderTaskWaitResult, TASK_APPROVAL_GUIDANCE, TASK_SYSTEM_BLOCK } from "./execution/tasks/render.js";
import { callableInProgram } from "./execution/code-mode/catalog.js";
import { executeProgramTool } from "./execution/dynamic-workflow/execute.js";
import { TaskRuntime, reportChildOutcome } from "./execution/tasks/runtime.js";
import { agentModelValidationSchema } from "./execution/tasks/schema.js";
import { sameChild, sameTaskAuthScope, taskOwner } from "./execution/tasks/table.js";
import { approvalExempt, isManagedTaskTool, taskTools } from "./execution/tasks/tools.js";
import { validChildBinding } from "./execution/tasks/path.js";
import { CHILD_ADMIT, CHILD_BINDING_QUERY, CHILD_CLOSE, CHILD_EXPIRED, CHILD_INTERACTION, CHILD_INTERACTION_CLOSE, CHILD_PARENT_STEERING_QUERY, CHILD_RESPONSE, CHILD_SETTLE, TASK_BINDING_QUERY, TASK_IDLE_MS, } from "./execution/tasks/types.js";
import { INLINE_SIGN_IN_CALLBACK_NAME_REQUIRED, INLINE_SIGN_IN_NONCE_PREFIX, INLINE_SIGN_IN_REQUIRED, SIGN_IN_CALLBACK_BYTES, } from "./tool-auth-ref.js";
import { artifactLabel, claudeImageHandles, retainToolMedia, toolMediaHandles } from "./tool-media-ref.js";
import { defineSearchAttributeKey, HandlerUnfinishedPolicy } from "@temporalio/common";
import { msToNumber } from "@temporalio/common/lib/time.js";
import * as wf from "@temporalio/workflow";
import { decodePayloadWire, encodePayloadWire, WorkflowStream, } from "@temporalio/workflow-streams/workflow";
import { experimental_createSteering, generateText, jsonSchema, NoSuchToolError, Output, stepCountIs, streamText, tool, } from "ai";
import { afterCompaction, CHECKPOINT_MARKER, CompactionOverLimitError, compactionLimits, carriedCompaction, compactMessages, conversationTokens, DEFAULT_COMPACTION_THRESHOLD, estimateTokens, HANDOFF_REQUEST, inputTokenCount, overflowLimits, shouldCompact, startsWithMessages, withMeasurement, } from "./compaction.js";
import { EPHEMERAL_CONTEXT_MAX_BYTES, EPHEMERAL_CONTEXT_MAX_ITEMS, rootMessage, utf8Length, validateEphemeralContext, } from "./shared.js";
import { clientToolDeclarations, clientToolValue } from "./client-tool-schema.js";
import { withClientTools } from "./client-tool-turn.js";
import { activityModels } from "./workflow-model.js";
import { MAX_MODEL_STREAM_ATTEMPTS, MODEL_RECOVERY_STATE, readRetryDetails } from "./model-retry.js";
import { hasClearHooks, hasOpeningHooks, hasSessionEndHooks, HOOK_ACTION_SIGNAL, } from "./hooks/types.js";
import { isObject } from "./vendor/eve/shared/guards.js";
import { applyStepDelta, carriedDynamicMemos, dynamicPage, DYNAMIC_CARRY_BYTES, DYNAMIC_FRAME_BYTES, DYNAMIC_RUN_BYTES, DYNAMIC_SNAPSHOT_LIMIT, DYNAMIC_SNAPSHOT_PAGED, DYNAMIC_TURN_BYTES, } from "./dynamic-state.js";
import { APPROVAL_ID_PREFIX, APPROVAL_OPTIONS, APPROVAL_TIMEOUT_MS, RELAY_ID_PREFIX, identified, Interactions, isBudgetInteraction, samePrincipal, CLIENT_TOOL_TIMEOUT_MS, } from "./interactions.js";
import { KEEP_WARM_MAX_OUTPUT_TOKENS, keepWarmOptions, withoutLastAnswer } from "./keep-warm.js";
import { cacheAwareWaitHint, canRunNativeCompaction, compactionHeadLength, hasNativeCompactionRecord, hasNativeCompactionTrigger, nativeCompactionProfileOf, nativeCompactionRecordIndex, prepareModelCompactionRequest, PROMPT_CACHE_ANNOUNCEMENT_KEY, promptCaching, } from "./prompt-cache.js";
import { invalidInput, schemaProblem } from "./json-schema.js";
import { ANSWER_UPDATE, CACHE_TOPIC, CANCEL_UPDATE, CLEAR_UPDATE, EMIT_DATA_UPDATE, COMPACT_UPDATE, CLAIM_TOOL_UPDATE, SUBMIT_TOOL_RESULT_UPDATE, WITHDRAW_UPDATE, CLAUDE_CALL_QUERY, CLAUDE_SESSION_QUERY, CLAUDE_TOOL_UPDATE, CLAUDE_TRANSCRIPT_LIMIT_BYTES, CLAUDE_TRANSCRIPT_SIGNAL, DYNAMIC_FRAME_QUERY, EVENTS_QUERY, EVENTS_TOPIC, MAX_TOOL_RESULT_CHARS, MESSAGE_SIGNAL, MESSAGE_UPDATE, MESSAGES_QUERY, PENDING_INTERACTIONS_QUERY, RESPOND_UPDATE, OPEN_QUESTION_QUERY, MODEL_TOPIC, READ_FROM_QUERY, REPLY_TEXT_PLACEHOLDER, REPLY_UPDATE, replyMessageId, SANDBOX_STATE_QUERY, SIGN_IN_UPDATE, STREAM_ITEMS_QUERY, turnIdOf, workflowIdOfSession, } from "./types.js";
import { catalogCallName, CALL_TOOL_NAME, SEARCH_TOOL_NAME } from "./connections/catalog-tools.js";
import { WEB_SEARCH_TOOL_ID } from "./tools/provider-tool-id.js";
import { defaultToolModelOutput } from "./vendor/eve/tools/model-output.js";
import { isToolResultViews, toolResultBudget } from "./tools/result.js";
import { ASK_QUESTION_INPUT_SCHEMA } from "./vendor/eve/tools/provided/ask-question.js";
import { answerFromText } from "./vendor/eve/shared/resolve-text.js";
import { REPLY_TOOL_NAME } from "./vendor/eve/protocol/reply-tool.js";
import { askQuestionBody } from "./vendor/eve/tools/provided/ask-question-body.js";
import { toInterruptibleModelOutput } from "./vendor/eve/tools/provided/interrupted.js";
import { frameUntrustedSubscriptionMessage } from "./subscriptions/events.js";
import { sessionData } from "./session-data.js";
import { sameSubscriptionCaller } from "./subscriptions/identity.js";
import { createSubscriptionRouteWorkflow } from "./subscriptions/route-workflow.js";
import { DEFAULT_DELIVERY_DEADLINE_MS, DELIVER_EVENT_UPDATE, SESSION_QUEUE_MAX_BYTES, SESSION_QUEUE_MAX_COUNT, SESSION_MAX_ACTIVE_SUBSCRIPTIONS, SESSION_MAX_ACTIVE_SUBSCRIPTION_BYTES, SESSION_RECEIPT_MAX_COUNT, SESSION_RECEIPT_MIN_TTL_MS, SUBSCRIPTION_LINEAGE_MISMATCH_ERROR, STOP_SUBSCRIPTION_TOOL_NAME, SUBSCRIPTION_CAPACITY_ERROR, SUBSCRIPTION_QUEUE_FULL_ERROR, SUBSCRIPTION_REGISTRATION_REJECTED, SUBSCRIPTION_REVOKED_ERROR, } from "./subscriptions/types.js";
const { deliverSubscriptionEvent, retireSessionSubscriptions, prepareSubscription, stopSubscription } = wf.proxyActivities({
    startToCloseTimeout: "45 seconds",
    retry: { maximumAttempts: 1 },
});
const { commitSubscription } = wf.proxyActivities({
    startToCloseTimeout: "25 seconds",
    scheduleToCloseTimeout: "90 seconds",
    retry: { maximumAttempts: 3 },
});
export const subscriptionRoute = createSubscriptionRouteWorkflow(deliverSubscriptionEvent);
const { archiveToolResult, leaseToolArtifacts, releaseConversationMedia } = wf.proxyActivities({
    startToCloseTimeout: "15 seconds",
    retry: { maximumAttempts: 3 },
});
const { closeDelegatedArtifactLease } = wf.proxyActivities({
    startToCloseTimeout: "4 seconds",
    scheduleToCloseTimeout: "15 seconds",
    retry: { maximumAttempts: 3 },
});
const { loadAgent, evaluateSessionUsage } = wf.proxyActivities({
    startToCloseTimeout: "30 seconds",
    retry: { maximumAttempts: 3 },
});
const { resolveModelStep, stopModelStep } = wf.proxyActivities({
    startToCloseTimeout: "30 seconds",
    scheduleToCloseTimeout: "1 minute",
    heartbeatTimeout: "15 seconds",
    retry: { maximumAttempts: 2 },
});
const { evaluateToolApproval } = wf.proxyActivities({
    startToCloseTimeout: "40 seconds",
    scheduleToCloseTimeout: "45 seconds",
    heartbeatTimeout: "15 seconds",
    retry: { maximumAttempts: 1 },
});
const { resolveToolStartLabel: resolveToolStartLabelLocally } = wf.proxyLocalActivities({
    scheduleToCloseTimeout: "1 second",
    retry: { maximumAttempts: 1 },
});
const { resolveToolStartLabel } = wf.proxyActivities({
    startToCloseTimeout: "5 seconds",
    scheduleToCloseTimeout: "10 seconds",
    retry: { maximumAttempts: 1 },
});
const { readParentSteering } = wf.proxyActivities({
    startToCloseTimeout: "5 seconds",
    scheduleToCloseTimeout: "15 seconds",
    retry: { maximumAttempts: 3 },
});
const { authorizeToolApproval } = wf.proxyActivities({
    startToCloseTimeout: "10 seconds",
    scheduleToCloseTimeout: "12 seconds",
    retry: { maximumAttempts: 1 },
});
const { endSandbox } = wf.proxyActivities({
    startToCloseTimeout: "2 minutes",
    retry: { maximumAttempts: 3 },
});
const { stopIdleSandbox } = wf.proxyActivities({
    startToCloseTimeout: "3 minutes",
    retry: { maximumAttempts: 1 },
});
const { receiveFromChannel } = wf.proxyActivities({
    startToCloseTimeout: "1 minute",
    retry: { maximumAttempts: 3 },
});
const { deliverToChannel } = wf.proxyActivities({
    startToCloseTimeout: "1 day",
    heartbeatTimeout: "30 seconds",
    retry: { maximumAttempts: 5 },
});
const hookLineOptions = {
    startToCloseTimeout: "5 minutes",
    heartbeatTimeout: "30 seconds",
    retry: { maximumAttempts: 1 },
};
const { runHookLines } = wf.proxyActivities(hookLineOptions);
const { runHookLines: runSandboxOpening } = wf.proxyActivities({
    ...hookLineOptions,
    cancellationType: wf.ActivityCancellationType.WAIT_CANCELLATION_COMPLETED,
});
const { runTurnHooks } = wf.proxyActivities({
    startToCloseTimeout: "1 day",
    heartbeatTimeout: "30 seconds",
    retry: { maximumAttempts: 5 },
});
// One attempt. A second one would ask the provider for a second challenge.
const { startSignIn } = wf.proxyActivities({
    startToCloseTimeout: "1 minute",
    retry: { maximumAttempts: 1 },
});
const { dispatchScheduleOccurrence } = wf.proxyActivities({
    startToCloseTimeout: "10 minutes",
    retry: { maximumAttempts: 10 },
});
const { failScheduleOccurrence } = wf.proxyActivities({
    startToCloseTimeout: "1 minute",
    retry: { maximumAttempts: 3 },
});
// A memory provider's handlers get an operation ID that stays the same on a retry, so they can run again.
const { recallMemory, captureMemory } = wf.proxyActivities({
    startToCloseTimeout: "2 minutes",
    retry: { maximumAttempts: 3 },
});
// One attempt, as in eve. A handler can send a message that is not safe to send twice.
const { runFixedSchedule } = wf.proxyActivities({
    startToCloseTimeout: "10 minutes",
    retry: { maximumAttempts: 1 },
});
const { sendToSession } = wf.proxyActivities({
    startToCloseTimeout: "1 minute",
    scheduleToCloseTimeout: "10 minutes",
});
const SCHEDULED_START = defineSearchAttributeKey("TemporalScheduledStartTime", "DATETIME");
// Wait for Claude Code cancellation to finish so a stopped turn cannot publish later output.
const { runClaudeCodeTurn } = wf.proxyActivities({
    startToCloseTimeout: "1 day",
    heartbeatTimeout: "30 seconds",
    retry: { maximumAttempts: 8 },
    cancellationType: wf.ActivityCancellationType.WAIT_CANCELLATION_COMPLETED,
});
const CLAUDE_PAGE_BYTES = 1024 * 1024;
const SIGN_IN_TIMEOUT_MS = 10 * 60_000;
const SIGN_IN_DECLINED = "access_denied";
function userContent(texts, files = []) {
    if (files.length === 0 && texts.length === 1)
        return texts[0];
    return [
        ...texts.map((text) => ({ type: "text", text })),
        ...files.map((file) => ({
            type: "file",
            data: new URL(file.url),
            mediaType: file.mediaType,
            ...(file.filename !== undefined && { filename: file.filename }),
        })),
    ];
}
const SETTLED_KEPT = 32;
const WITHDRAWAL_TTL_MS = 24 * 60 * 60 * 1_000;
const MAX_WITHDRAWALS = 256;
const MAX_WITHDRAWAL_BYTES = 64 * 1024;
const EVENTS_PAGE_BYTES = 256 * 1024;
function applySandboxPatch(record, patch) {
    if (!patch)
        return;
    if (patch.session !== undefined)
        record.session = patch.session;
    Object.assign(record.readFiles, patch.readFiles);
    if (patch.running === null)
        delete record.running;
    else if (patch.running !== undefined)
        record.running = patch.running;
}
const MODEL_ATTEMPTS = 3;
const credentialedActivityOptions = {
    startToCloseTimeout: "10 minutes",
    heartbeatTimeout: "30 seconds",
    cancellationType: wf.ActivityCancellationType.WAIT_CANCELLATION_COMPLETED,
};
const modelOptions = {
    startToCloseTimeout: "10 minutes",
    cancellationType: wf.ActivityCancellationType.WAIT_CANCELLATION_COMPLETED,
};
/**
 * Keep retained event offsets stable across Continue-As-New and bound the carry to the Temporal payload
 * limit.
 */
function carryStream(state, turnEnds, history, maxBytes, keepPreviousTurn = false, keepClearedTaskTurn = false) {
    const dropBefore = (offset) => Math.min(state.log.length, Math.max(0, offset - state.base_offset));
    const lastTurn = dropBefore(turnEnds.at(-2) ?? 0);
    const previousTurn = dropBefore(turnEnds.at(-3) ?? 0);
    const boundary = keepClearedTaskTurn && previousTurn < lastTurn ? state.log[lastTurn] : undefined;
    const change = boundary?.topic === EVENTS_TOPIC
        ? wf.defaultPayloadConverter.fromPayload(decodePayloadWire(boundary.data))
        : undefined;
    const followsClear = change?.type === "context.started" && change.kind === "clear";
    // A queued message can finish before a reader sees the prior turn's response
    // or the task and interaction settlements emitted before clearConversation.
    const drop = previousTurn < lastTurn && (keepPreviousTurn || followsClear) &&
        utf8Length(JSON.stringify(state.log.slice(previousTurn, lastTurn))) <= 128 * 1024 &&
        (keepPreviousTurn || wf.patched("keep-cleared-task-turn-in-stream")) ? previousTurn : lastTurn;
    const stream = { ...state, log: state.log.slice(drop), base_offset: state.base_offset + drop };
    if (maxBytes <= 0)
        return { stream };
    const kept = [...history];
    state.log.slice(0, drop).forEach((item, index) => {
        if (item.topic !== EVENTS_TOPIC)
            return;
        const event = wf.defaultPayloadConverter.fromPayload(decodePayloadWire(item.data));
        kept.push([state.base_offset + index, event]);
    });
    let bytes = 0;
    let first = kept.length;
    while (first > 0) {
        bytes += JSON.stringify(kept[first - 1]?.[1]).length;
        if (bytes > maxBytes)
            break;
        first -= 1;
    }
    return { stream, history: kept.slice(first) };
}
/**
 * Cancellation text is adapted from harness/session-machine/transitions.ts in vercel/eve@08034cde67d2.
 * Copyright 2026 Vercel, Inc., Apache-2.0; see src/vendor/eve/LICENSE.
 */
const CANCELLED_CALL_RESULT = "The turn was cancelled before this call finished.";
const CANCELLED_TURN_NOTE = "[The turn was cancelled before it finished.]";
function isInlineToolResult(result, expectsLegacyEnvelope) {
    if (typeof result !== "object" || result === null || Array.isArray(result))
        return false;
    if (!expectsLegacyEnvelope && (!("inlineAuthResult" in result) || result.inlineAuthResult !== "v2"))
        return false;
    if ("error" in result && typeof result.error !== "string")
        return false;
    if ("views" in result && !isToolResultViews(result.views))
        return false;
    if ("inlineAuth" in result && (typeof result.inlineAuth !== "object" || result.inlineAuth === null))
        return false;
    return "output" in result || "views" in result || "error" in result || "inlineAuth" in result;
}
const APPROVAL_DENIED = "TOOL_EXECUTION_DENIED";
const APPROVAL_UNAVAILABLE = "APPROVAL_UNAVAILABLE";
const approvalError = (message, code = APPROVAL_DENIED) => wf.ApplicationFailure.nonRetryable(message, code);
const approvalEnabled = (agent) => agent.approval || agent.tools.some((tool) => tool.approval || tool.clientOutputSchema !== undefined);
function settleApprovalFailure(events, callId, error, cancelled) {
    const message = rootMessage(error);
    const failure = error instanceof wf.ApplicationFailure ? error :
        error instanceof Error && error.cause instanceof wf.ApplicationFailure ? error.cause : undefined;
    const rejected = failure?.type === APPROVAL_DENIED || failure?.type === APPROVAL_UNAVAILABLE ||
        failure?.type === "ToolOfferingChanged" || failure?.type === "ApprovalPolicyError" ||
        failure?.type === "ApprovalUnavailable";
    events.publish(cancelled || wf.isCancellation(error)
        ? { type: "call.settled", callId, outcome: "interrupted", reason: "turn-cancelled" }
        : {
            type: "call.settled", callId, outcome: rejected ? "rejected" : "failed",
            ...(rejected && { cause: { policy: "approval" } }),
            error: { message, code: failure?.type === "CLIENT_TOOL_UNAVAILABLE" ? failure.type : rejected ? ((failure?.type === APPROVAL_UNAVAILABLE || failure?.type === "ApprovalUnavailable") ? APPROVAL_UNAVAILABLE : APPROVAL_DENIED) : "TOOL_EXECUTION_FAILED" },
        });
}
/**
 * Sleep is adapted from tools/provided/sleep-workflow.ts in vercel/eve@08034cde67d2.
 * Copyright 2026 Vercel, Inc., Apache-2.0; see src/vendor/eve/LICENSE.
 */
async function runWorkflowTool(manifest, input, callId, session, request, startTask, programTools, program, offeredTasks) {
    const schema = manifest.workflow === "agent" && (offeredTasks?.dynamicModels ||
        (manifest.name === "agent" && "model" in (manifest.inputSchema.properties ?? {}) &&
            wf.patched("validate-delegated-model-at-admission")))
        ? agentModelValidationSchema(manifest.inputSchema) : manifest.inputSchema;
    const problem = schemaProblem(schema, input, "input");
    if (problem !== undefined)
        throw invalidInput(problem);
    switch (manifest.workflow) {
        case "sleep": {
            const { seconds } = input;
            const interrupted = session.hasMessage() || (await wf.condition(session.hasMessage, Math.ceil(seconds * 1_000)));
            return interrupted ? { interrupted: true } : { waitedSeconds: seconds };
        }
        case "agent":
        case "program":
        case "task-wait":
        case "task-cancel":
            if (session.runTaskTool !== undefined)
                return await session.runTaskTool(manifest, request, startTask, programTools, offeredTasks);
            throw new Error("Managed tasks are unavailable in this turn.");
        case "no_reply":
            if (session.workingTasks?.())
                throw new Error("Wait for working tasks before ending the turn.");
            return "No reply was sent.";
        case "ask_question": {
            const question = input;
            const broken = ASK_QUESTION_INPUT_SCHEMA.check?.(question);
            if (broken !== undefined)
                throw invalidInput(broken);
            return await askQuestionBody(question, {
                ask: (asked) => session.ask({ callId, tool: manifest.name, ...(program && { program }) }, asked),
            });
        }
        default:
            throw new Error(`This version of teve does not run the tool "${manifest.name}" in the workflow.`);
    }
}
/**
 * The reply description is adapted from harness/final-output.ts in vercel/eve@08034cde67d2.
 * Copyright 2026 Vercel, Inc., Apache-2.0; see src/vendor/eve/LICENSE.
 */
const replyTool = (schema, workingTasks) => tool({
    description: "Reply with your final answer in the required structure by calling this tool. Call it when you are done, as your final step; do not answer in prose.",
    inputSchema: jsonSchema(schema),
    execute: async (input) => {
        if (workingTasks?.())
            throw new Error("Wait for working tasks before giving the final reply.");
        const problem = schemaProblem(schema, input, "input");
        if (problem !== undefined)
            throw invalidInput(problem);
        return "Your answer was delivered.";
    },
});
const endsWithReply = ({ steps }) => steps.at(-1)?.toolResults.some((result) => result.toolName === REPLY_TOOL_NAME) ?? false;
const OUTPUT_SCHEMA_NOT_FULFILLED = {
    code: "OUTPUT_SCHEMA_NOT_FULFILLED",
    message: "The agent could not produce a result matching the requested schema.",
};
class MissingStructuredReplyError extends Error {
    constructor() {
        super(OUTPUT_SCHEMA_NOT_FULFILLED.message);
    }
}
const MAX_REPLY_RETRIES = 2;
const MISSING_REPLY_NOTICE = `Your reply wasn't delivered because text doesn't reach the caller on this turn. Call ${REPLY_TOOL_NAME} with your final answer in the required structure. Do not repeat completed work and do not mention this notice.`;
function providerAnswer(schema, text) {
    let input;
    try {
        input = JSON.parse(text ?? "");
    }
    catch {
        return undefined;
    }
    return schemaProblem(schema, input, "input") === undefined ? { input } : undefined;
}
const endsWithoutReply = (agent, endingCalls) => ({ steps }) => {
    return steps.at(-1)?.toolResults.some((result) => {
        const tool = agent.tools.find(({ name }) => name === result.toolName);
        if (tool === undefined)
            return false;
        const mode = tool.endsTurn ?? deferredTarget(tool, result.input)?.endsTurn;
        return tool.workflow === "no_reply" || mode === true || (mode === "conditional" && endingCalls.has(result.toolCallId));
    }) ?? false;
};
function completedStep(step) {
    const usage = step.usage;
    return {
        stepNumber: step.stepNumber,
        text: step.text,
        finishReason: step.finishReason,
        usage: {
            inputTokens: usage.inputTokens ?? null,
            outputTokens: usage.outputTokens ?? null,
            totalTokens: usage.totalTokens ?? null,
        },
        toolCalls: step.toolCalls.map(({ toolName, toolCallId }) => ({ name: toolName, id: toolCallId })),
        toolResults: step.toolResults.map(({ toolName, toolCallId, output }) => {
            const serialized = JSON.stringify(output) ?? "null";
            return {
                name: toolName,
                id: toolCallId,
                output: utf8Length(serialized) <= 16 * 1024 ? JSON.parse(serialized) : { unavailable: "result exceeds 16 KiB" },
            };
        }),
    };
}
const deferredTarget = (manifest, input) => manifest.deferredTargets?.find((target) => target.name === catalogCallName(input));
function deferredRoute(agent, choice) {
    if (choice === "none" || (typeof choice === "object" && choice.toolName !== CALL_TOOL_NAME))
        return;
    return agent.tools.find((tool) => tool.name === CALL_TOOL_NAME);
}
function repairDeferredToolCall(route, authored, schedules) {
    return async ({ toolCall, tools, error }) => {
        const { toolName: name, providerExecuted } = toolCall;
        const catalog = route();
        if (!catalog || !NoSuchToolError.isInstance(error) || providerExecuted || Object.hasOwn(tools, name) ||
            !Object.hasOwn(tools, catalog.name))
            return null;
        const target = authored ? deferredTarget(catalog, { name }) : undefined;
        const schedule = schedules ? catalog.deferredScheduleTargets?.find((entry) => entry.name === name) : undefined;
        if (schedule?.ambiguous || (schedule && target)) {
            throw new Error(`"${name}" matches more than one catalog entry. Find an unambiguous name with ${SEARCH_TOOL_NAME}.`);
        }
        if (!target && !schedule)
            return null;
        let input;
        try {
            input = toolCall.input.trim() === "" ? {} : JSON.parse(toolCall.input);
        }
        catch {
            return null;
        }
        if (!isObject(input))
            return null;
        return { ...toolCall, toolName: catalog.name, input: JSON.stringify({ name, input }) };
    };
}
function toolRuns(agent, events, sandbox, session, turn) {
    const budget = toolResultBudget();
    const clientView = (raw, views, fullResult = raw.fullResult) => {
        if (!raw.attachments?.length && !fullResult)
            return views.clientOutput;
        session.retainToolArtifacts();
        return {
            type: "tool-artifact-result",
            result: views.clientOutput,
            ...(raw.attachments?.length && { attachments: raw.attachments }),
            ...(fullResult && { fullResult }),
        };
    };
    const hasToolProgram = agent.tools.some(({ program }) => program?.tools === true);
    const catalog = hasToolProgram ? agent.tools.filter(callableInProgram) : [];
    const programCatalog = catalog.map(({ name, description, inputSchema }) => ({ name, description, inputSchema }));
    const callable = new Map(catalog.map((tool) => [tool.name, tool]));
    const runs = new Map();
    const createRun = (manifest, resolution) => {
        const { deferredSource, connectionName } = resolution ?? {};
        const options = {
            startToCloseTimeout: manifest.timeout,
            retry: { maximumAttempts: manifest.retries + 1 },
        };
        const { runTool } = wf.proxyActivities(options);
        const unsandboxed = {
            ...options,
            heartbeatTimeout: "60 seconds",
            cancellationType: wf.ActivityCancellationType.TRY_CANCEL,
        };
        const { runTool: runHeartbeatingTool } = wf.proxyActivities(unsandboxed);
        const { runTool: runOnceWithoutSandbox } = wf.proxyActivities({
            ...unsandboxed, retry: { maximumAttempts: 1 },
        });
        // Wait for sandbox work to stop before ending the turn or deleting the sandbox.
        const sandboxed = {
            ...options,
            heartbeatTimeout: "15 seconds",
            cancellationType: wf.ActivityCancellationType.WAIT_CANCELLATION_COMPLETED,
        };
        const { runSandboxTool } = wf.proxyActivities(sandboxed);
        const { runTool: runToolOnce, runSandboxTool: runSandboxToolOnce } = wf.proxyActivities({
            ...sandboxed, retry: { maximumAttempts: 1 },
        });
        const { runConnectionTool } = wf.proxyActivities({ ...options, heartbeatTimeout: "15 seconds" });
        const recordState = async (args, run) => {
            const running = agent.sessionStateProtocol !== "update-v1" ? run(args) :
                session.runStateActivity((stateOperation) => run({
                    ...args, stateOperation, stateReadRunId: wf.workflowInfo().originalExecutionRunId,
                }));
            const result = await running.catch((error) => {
                const failure = error instanceof wf.ActivityFailure ? error.cause : undefined;
                if (failure instanceof wf.ApplicationFailure && failure.type === STATE_TOOL_FAILURE &&
                    !wf.CancellationScope.current().consideredCancelled) {
                    session.commitState(failure.details?.[0]);
                }
                throw error;
            });
            if (!wf.CancellationScope.current().consideredCancelled)
                session.commitState(result.stateChange);
            return result;
        };
        const invokeInSandbox = async (call) => {
            const invoke = call.inlineAuthPhase === undefined ? runSandboxTool : runSandboxToolOnce;
            const result = await invoke({ ...call, sandbox: sandbox.record, sandboxSession: sandbox.session });
            applySandboxPatch(sandbox.record, result.sandbox);
            return result;
        };
        const runInSandbox = (call) => {
            if (!hasToolProgram && !session.serializeSandbox?.())
                return invokeInSandbox(call);
            const scope = wf.CancellationScope.current();
            const pending = (sandbox.toolQueue ?? Promise.resolve()).then(() => {
                if (scope.consideredCancelled)
                    throw new wf.CancelledFailure("Sandbox tool cancelled before dispatch.");
                return invokeInSandbox(call);
            });
            sandbox.toolQueue = pending.then(() => undefined, () => undefined);
            return pending;
        };
        const runAuthoredWorkflowTool = async (request, call, detached) => {
            const entries = [];
            let askIndex = 0;
            let cumulativeBytes = 0;
            const caller = session.toolSession();
            const sessionState = agent.sessionStateProtocol ? session.stateSnapshot() : undefined;
            const invoke = !agent.sandbox && wf.patched("ws4-tool-heartbeats") ? runHeartbeatingTool : runTool;
            while (true) {
                cumulativeBytes += workflowToolJournalBytes(entries);
                assertWorkflowToolBudget(entries, cumulativeBytes);
                const workflowTool = { entries: entries.slice() };
                const result = await session.runInlineStep(call, caller, async (phase) => {
                    const args = {
                        ...request,
                        session: caller,
                        workflowTool,
                        ...(sessionState !== undefined && { sessionState }),
                        ...(phase !== undefined && { inlineAuthPhase: phase }),
                    };
                    const activity = phase === undefined ? invoke : runOnceWithoutSandbox;
                    return await recordState(args, async (input) => agent.sandbox ? await runInSandbox(input) : await activity(input));
                });
                if (result.workflowSuspend === undefined)
                    return result;
                const { suspend, entries: added } = result.workflowSuspend;
                entries.push(...added);
                assertWorkflowToolBudget(entries, cumulativeBytes);
                if (suspend.kind === "ask") {
                    const interactionId = `${call.callId}:ask:${askIndex++}`;
                    const answer = await session.ask({ ...call, interactionId }, suspend.question);
                    entries.push({ kind: "ask", answer });
                }
                else {
                    const interrupt = () => !detached() && session.hasMessage();
                    const interrupted = interrupt() || (await wf.condition(interrupt, suspend.ms));
                    entries.push({
                        kind: "sleep",
                        result: interrupted ? { interrupted: true } : { waitedSeconds: suspend.ms / 1_000 },
                    });
                }
                assertWorkflowToolBudget(entries, cumulativeBytes);
            }
        };
        const readToolResult = (result, args) => {
            if (args.stateOperation !== undefined) {
                const { originalExecutionRunId, runId } = wf.workflowInfo();
                if (stateReadResult(result, originalExecutionRunId, args.stateOperation) ||
                    stateReadResult(result, runId, args.stateOperation)) {
                    return { output: result.output, stateChange: result.stateChange };
                }
            }
            if (args.conditionalEndsTurn)
                return result;
            if ((args.inlineAuthPhase !== undefined || args.inlineAuthMode !== undefined) &&
                isInlineToolResult(result, args.inlineAuthMode !== "v2"))
                return result;
            return { output: result };
        };
        const runAuthoredTool = async (request, call) => {
            const caller = session.toolSession();
            const invoke = !agent.sandbox && wf.patched("ws4-tool-heartbeats") ? runHeartbeatingTool : runTool;
            const rawResults = wf.patched("raw-inline-tool-results");
            if (!rawResults && !agent.inlineToolAuth && !request.conditionalEndsTurn) {
                const args = { ...request, session: caller, ...(agent.sessionStateProtocol && { sessionState: session.stateSnapshot() }) };
                if (!agent.sandbox && args.sessionState === undefined)
                    return { output: await invoke(args) };
                const result = await recordState(args, async (input) => agent.sandbox ? await runInSandbox(input) : readToolResult(await invoke(input), input));
                if (result.error !== undefined)
                    throw new Error(result.error);
                return result;
            }
            // Already dispatched calls from the earlier protocol can still return their recorded envelopes.
            const legacyMode = rawResults ? undefined : agent.inlineToolAuth === "v2" ? "v2" : "v1";
            return await session.runInlineStep(call, caller, async (phase) => {
                const envelope = manifest.activityLabel === "dynamic" && phase === undefined && !agent.sandbox ? "v2" : legacyMode;
                const args = {
                    ...request, session: caller,
                    ...(agent.sessionStateProtocol && { sessionState: session.stateSnapshot() }),
                    ...(envelope !== undefined && { inlineAuthMode: envelope }),
                    ...(phase !== undefined && { inlineAuthPhase: phase }),
                };
                if (agent.sandbox)
                    return await recordState(args, runInSandbox);
                try {
                    const activity = phase === undefined ? invoke : legacyMode === undefined ? runOnceWithoutSandbox : runToolOnce;
                    if (args.sessionState !== undefined)
                        return await recordState(args, async (input) => readToolResult(await activity(input), input));
                    return readToolResult(await activity(args), args);
                }
                catch (error) {
                    const failure = error instanceof wf.ActivityFailure ? error.cause : undefined;
                    if (failure instanceof wf.ApplicationFailure && failure.type === INLINE_SIGN_IN_REQUIRED) {
                        const request = failure.details?.[0];
                        if (typeof request?.name === "string" && typeof request.revision === "string" && typeof request.binding === "string") {
                            return { inlineAuth: { request: { name: request.name, revision: request.revision, binding: request.binding } } };
                        }
                    }
                    throw error;
                }
            });
        };
        const run = async (input, callId, programOwner, stepSnapshotId, programTaskId) => {
            const target = deferredTarget(manifest, input);
            const name = catalogCallName(input);
            const connection = target ? undefined : manifest.protectedConnections?.find((prefix) => name?.startsWith(`${prefix}__`));
            if (target || connection) {
                const problem = schemaProblem(manifest.inputSchema, input, "input");
                const error = problem !== undefined ? invalidInput(problem) :
                    programOwner !== undefined && target?.endsTurn ? new Error("Tools that end the turn cannot run inside a program.") :
                        programOwner !== undefined && target?.authoredWorkflow ? new Error("Workflow tools cannot run inside a program.") : undefined;
                if (error && !wf.patched("report-invalid-catalog-calls"))
                    throw error;
                const resolved = createRun({
                    ...(target ?? { name: name, connection: true, timeout: manifest.timeout, retries: 0 }),
                    description: "", inputSchema: {}, offering: manifest.offering,
                }, { deferredSource: target?.source, connectionName: connection, error });
                return resolved(input.input ?? {}, callId, programOwner, stepSnapshotId, programTaskId);
            }
            const clientSchema = manifest.clientOutputSchema;
            const gated = connectionName !== undefined || (!approvalExempt(manifest) && (agent.approval || (manifest.approval && !manifest.connection)) &&
                (!manifest.connection || (manifest.name === CALL_TOOL_NAME &&
                    !agent.approvalExemptSignIns?.includes(name ?? ""))));
            const interactive = gated || clientSchema !== undefined || programOwner !== undefined;
            const call = { callId, tool: manifest.name };
            const visibility = manifest.activityLabel === "hidden" ? { hidden: true } : {};
            const projectStartLabel = manifest.activityLabel === "dynamic" && wf.patched("tool-label-on-call-requested");
            let announced = false;
            let taskStarted = false;
            let startLabel;
            const requested = (value, label) => {
                if (announced)
                    return;
                if (clientSchema !== undefined && value !== undefined)
                    session.reserveClientTool(value, clientSchema);
                announced = true;
                startLabel = label;
                events.publish({
                    type: "call.requested", callId, owner: programOwner === undefined ? { turnId: session.protocolTurnId() } : { callId: programOwner },
                    capability: {
                        ...visibility,
                        ...(label !== undefined && { label }),
                        kind: manifest.workflow === "agent" ? "agent" : manifest.name === "load_skill" ? "skill" : "tool",
                        name: manifest.name === "load_skill" ? catalogCallName(value) ?? manifest.name : manifest.name,
                    },
                    ...(value !== undefined && { input: value }),
                });
            };
            const completed = (output, label) => {
                const presentation = label === undefined ? {} : { label };
                if (interactive && !taskStarted)
                    events.publish({
                        type: "call.settled", callId, outcome: "completed", output: output, ...presentation,
                    });
                if (gated || !interactive || taskStarted || programOwner !== undefined) {
                    events.publish({ type: "tool.result", ...call, output, ...presentation }, interactive || taskStarted ? true : undefined);
                }
            };
            const delegated = manifest.workflow === "agent" || manifest.program?.mode === "task";
            const explicitRequest = projectStartLabel && !interactive && !resolution?.error;
            if (gated || !interactive || programOwner !== undefined) {
                events.publish({ type: "tool.call", ...call, ...visibility, input, ...(delegated && { delegated: true }) }, interactive || explicitRequest ? true : undefined);
            }
            try {
                if (resolution?.error)
                    throw resolution.error;
                const request = {
                    agent: agent.name,
                    tool: manifest.name,
                    input,
                    ...(agent.tasks?.targets.some((target) => target.models) &&
                        (manifest.workflow === "agent" || manifest.workflow === "program") && { delegatingModel: agent.model }),
                    callId: call.callId,
                    turn,
                    ...(manifest.outputMode && { outputMode: manifest.outputMode }),
                    ...(manifest.endsTurn === "conditional" && { conditionalEndsTurn: true }),
                    ...(manifest.offering && { offering: manifest.offering }),
                    ...(deferredSource && { deferredSource }),
                    ...(programOwner !== undefined && { programTool: true }),
                    ...(stepSnapshotId !== undefined && { stepSnapshotId }),
                };
                if (projectStartLabel && !gated) {
                    const readsWorkflow = request.offering !== undefined || agent.dynamicDefinitions !== undefined || turn.parent !== undefined;
                    const resolveLabel = readsWorkflow && wf.patched("resolve-dynamic-tool-label-in-activity")
                        ? resolveToolStartLabel : resolveToolStartLabelLocally;
                    startLabel = await resolveLabel({ ...request, sessionState: session.stateSnapshot() }).catch((error) => {
                        if (wf.isCancellation(error))
                            throw error;
                        return undefined;
                    });
                }
                if (clientSchema !== undefined) {
                    session.requireClientToolRequester();
                    let clearance;
                    if (manifest.clientToolFromMessage && !agent.approval) {
                        const { value } = clientToolValue(manifest.inputSchema, input, "Client tool input");
                        requested(value);
                        clearance = { input: value };
                    }
                    else {
                        const approved = await session.approve({
                            ...request, clientTool: true, session: session.toolSession(),
                            ...(manifest.clientToolFromMessage && { clientDeclaration: {
                                    inputSchema: manifest.inputSchema, policyRevision: agent.clientToolCatalog?.policyRevision ?? "",
                                } }),
                        }, requested);
                        clearance = { input: approved.input, clearedBy: approved.clearedBy };
                    }
                    if (session.cancelled())
                        throw new Error(CANCELLED_CALL_RESULT);
                    const result = await session.clientResult(call, clearance.input, clientSchema, () => {
                        events.publish({ type: "call.started", callId, ...(clearance.clearedBy && { clearedBy: clearance.clearedBy }) });
                    });
                    const views = budget({ clientOutput: result, modelOutput: defaultToolModelOutput(result) });
                    completed(views.clientOutput);
                    return views;
                }
                let startTask;
                if (gated) {
                    if (connectionName !== undefined) {
                        requested(input);
                        request.connectionName = connectionName;
                        request.session = session.toolSession();
                        const inspection = await session.callConnection(call, (extra) => runConnectionTool({ ...request, ...extra, inspect: true }), { turn: request.turn, offering: request.offering });
                        request.connectionOperation = inspection;
                        if (!request.connectionOperation?.version)
                            throw new Error("Missing connection tool metadata.");
                    }
                    const clearance = await session.approve({
                        ...request, session: session.toolSession(), ...(projectStartLabel && { projectStartLabel: true, sessionState: session.stateSnapshot() }),
                    }, requested, programTaskId);
                    if (session.cancelled())
                        throw new Error(CANCELLED_CALL_RESULT);
                    request.approval = clearance.approval;
                    const started = { type: "call.started", callId, ...(clearance.clearedBy && { clearedBy: clearance.clearedBy }) };
                    if (delegated) {
                        startTask = (taskId) => {
                            taskStarted = true;
                            events.publish({ ...started, taskId });
                        };
                    }
                    else
                        events.publish(started);
                }
                else if (programOwner !== undefined || explicitRequest) {
                    requested(input, startLabel);
                    if (!delegated)
                        events.publish({ type: "call.started", callId });
                }
                if (startLabel !== undefined)
                    request.startLabel = startLabel;
                const channel = session.toolChannel();
                const step = channel === undefined ? request : { ...request, channel };
                const foreground = programOwner === undefined && !manifest.endsTurn &&
                    (manifest.program?.mode === "execute" || manifest.authoredWorkflow || manifest.builtinBash)
                    ? session.foregroundTasks?.() : undefined;
                if (foreground !== undefined)
                    startTask = () => { taskStarted = true; };
                const programTools = manifest.program?.tools === true ? {
                    catalog: programCatalog,
                    async call(target, value, nestedId, taskId) {
                        const offered = callable.get(target);
                        const run = runs.get(target);
                        if (offered === undefined || run === undefined)
                            throw new Error("That tool is not in the program catalog.");
                        const problem = schemaProblem(offered.inputSchema, value, "input");
                        if (problem !== undefined)
                            throw invalidInput(problem);
                        return (await run(value, nestedId, callId, stepSnapshotId, taskId) ?? null);
                    },
                } : undefined;
                // Opted-in turns read their frozen requester even if another person submitted a message or response.
                const promptCall = programOwner !== undefined && wf.patched("clean-up-program-prompts")
                    ? { ...call, program: true } : call;
                if (manifest.endsTurn && session.workingTasks?.())
                    throw new Error("Wait for working tasks before ending the turn.");
                const authored = () => manifest.authoredWorkflow
                    ? runAuthoredWorkflowTool(step, promptCall, () => taskStarted)
                    : runAuthoredTool(step, promptCall);
                const runForeground = async (work) => {
                    work.runtime.checkProgramCapacity();
                    const release = session.pinToolWork?.(step);
                    return await work.runtime.programs.run(manifest.name, callId, work.identity, { mode: "tool", label: startLabel }, () => authored().finally(() => release?.()), startTask, ({ views: raw, output, label }) => {
                        if (manifest.outputMode !== "views-v1" || raw === undefined)
                            return { client: raw ?? output, model: raw ?? output, label };
                        const views = budget(raw);
                        return { client: clientView(raw, views), model: renderModelOutput(views.modelOutput), label };
                    });
                };
                let output;
                let label;
                if (manifest.subscription)
                    output = await session.runSubscriptionTool(request);
                else if (manifest.workflow) {
                    output = await runWorkflowTool(manifest, input, call.callId, session, request, startTask, programTools, promptCall.program, agent.tasks?.dynamicModels ? agent.tasks : undefined);
                }
                else if (manifest.connection) {
                    output = await session.callConnection(promptCall, (extra) => runConnectionTool({
                        ...(manifest.name === CALL_TOOL_NAME ? step : request), ...extra,
                        ...(manifest.deferredScheduleTargets?.some((entry) => entry.name === name && !entry.ambiguous)
                            && { deferredSchedule: true }),
                    }), { turn: request.turn, offering: request.offering });
                }
                else {
                    const result = foreground === undefined ? await authored() : await runForeground(foreground);
                    if (typeof result === "object" && result !== null) {
                        output = result.views ?? result.output;
                        label = result.label;
                    }
                    else
                        output = result;
                }
                if (manifest.outputMode === "views-v1" && isToolResultViews(output)) {
                    const raw = output;
                    const views = budget(raw, !wf.patched("tool-result-budget-v2"));
                    let fullResult = raw.fullResult;
                    if (raw.artifactStorage && fullResult === undefined && views.clientOutput !== raw.clientOutput) {
                        fullResult = await archiveToolResult(raw.clientOutput, msToNumber(agent.sessionTimeout)).catch((error) => {
                            if (wf.isCancellation(error))
                                throw error;
                            return undefined;
                        });
                    }
                    completed(clientView(raw, views, fullResult), label);
                    return programOwner === undefined ? views : raw.clientOutput;
                }
                completed(output, label);
                return output;
            }
            catch (error) {
                const cancelled = session.cancelled() || wf.isCancellation(error);
                const message = rootMessage(error);
                if (interactive && !taskStarted) {
                    requested();
                    settleApprovalFailure(events, callId, error, cancelled);
                }
                if (session.cancelled())
                    throw new Error(CANCELLED_CALL_RESULT);
                if (wf.isCancellation(error))
                    throw error;
                if (gated || !interactive || programOwner !== undefined) {
                    events.publish({ type: "tool.error", ...call, message }, interactive ? true : undefined);
                }
                throw new Error(message);
            }
        };
        return run;
    };
    for (const manifest of agent.tools) {
        if (manifest.providerTool === undefined)
            runs.set(manifest.name, createRun(manifest));
    }
    return runs;
}
function buildTools(agent, events, sandbox, session, turn, textOnly) {
    const runs = toolRuns(agent, events, sandbox, session, turn);
    return Object.fromEntries(agent.tools.map((manifest) => [
        manifest.name,
        manifest.providerTool !== undefined
            ? tool({
                type: "provider",
                id: WEB_SEARCH_TOOL_ID,
                args: { ...manifest.providerTool },
                isProviderExecuted: true,
                inputSchema: jsonSchema(manifest.inputSchema),
            })
            : tool({
                description: manifest.description,
                inputSchema: jsonSchema(manifest.inputSchema),
                execute: async (input, options) => {
                    if (textOnly)
                        throw new Error("A text-only step cannot run tools.");
                    const snapshot = session.retainToolStep(options.messages);
                    try {
                        const output = await runs.get(manifest.name)(input, options.toolCallId, undefined, snapshot.id);
                        if ((deferredTarget(manifest, input) ?? manifest).outputMode !== "views-v1")
                            return output;
                        return isToolResultViews(output) ? output.modelOutput : defaultToolModelOutput(output);
                    }
                    finally {
                        snapshot.release();
                    }
                },
                ...(manifest.outputMode === "views-v1" && {
                    toModelOutput: ({ output }) => output,
                }),
                ...(manifest.deferredTargets?.some((entry) => entry.outputMode === "views-v1") && {
                    toModelOutput: ({ input, output }) => (deferredTarget(manifest, input)?.outputMode === "views-v1" ? output : defaultToolModelOutput(output)),
                }),
                ...((manifest.workflow === "sleep" || manifest.workflow === "ask_question") && {
                    toModelOutput: ({ output }) => {
                        const shown = toInterruptibleModelOutput(output);
                        return shown.type === "text"
                            ? { type: "text", value: shown.value }
                            : { type: "json", value: output };
                    },
                }),
            }),
    ]));
}
function claudeMessageOf(line) {
    if (line.type === "user")
        return line.uuid;
    if (line.type !== "attachment")
        return undefined;
    const attachment = line.attachment;
    return attachment?.type === "queued_command" && typeof attachment.source_uuid === "string" ? attachment.source_uuid : undefined;
}
function claudeParts(message, text) {
    return [
        ...(message.context ?? []).map((content) => ({ type: "text", text: content })),
        { type: "text", text },
        ...(message.files ?? []).map((file) => ({
            type: "file",
            url: file.url,
            mediaType: file.mediaType,
            ...(file.filename !== undefined && { filename: file.filename }),
        })),
    ];
}
function claudeToolText(manifest, output) {
    const waited = manifest?.workflow === "sleep" || manifest?.workflow === "ask_question";
    const shown = waited ? toInterruptibleModelOutput(output) : undefined;
    const text = shown?.type === "text" ? shown.value : typeof output === "string" ? output : (JSON.stringify(output) ?? String(output));
    if (text.length <= MAX_TOOL_RESULT_CHARS)
        return text;
    const head = Math.floor(MAX_TOOL_RESULT_CHARS * 0.45);
    const tail = MAX_TOOL_RESULT_CHARS - head;
    const omitted = text.length - MAX_TOOL_RESULT_CHARS;
    return `${text.slice(0, head)}\n[teve cut ${omitted} characters from the middle of this result.]\n${text.slice(-tail)}`;
}
export async function agentSession(input) {
    const logWarnings = (logged) => wf.log.warn("AI SDK warning", { ...logged });
    Object.assign(globalThis, { AI_SDK_LOG_WARNINGS: logWarnings });
    // A session that started on a version without compaction replays as it ran. It compacts once it continues as a new run.
    const compacts = wf.patched("compaction");
    let usage = input.carried?.budget?.total ?? ZERO_USAGE;
    let approvedAt = input.carried?.budget?.approvedAt;
    let windowIndex = input.carried?.budget?.windowIndex ?? 0;
    let reportedChildUsage = input.carried?.budget?.reportedChildUsage ?? ZERO_USAGE;
    const recordUsage = (reading) => {
        if (reading !== undefined &&
            (reading.costUsd !== undefined || reading.marketCostUsd !== undefined || Object.values(reading).some((value) => value !== 0))) {
            usage = addTokenUsage(usage, reading);
        }
    };
    let compaction = input.carried?.compaction ?? {};
    let background;
    const stream = new WorkflowStream(input.carried?.stream);
    const topic = stream.topic(EVENTS_TOPIC);
    const events = {
        publish: (event, channelProjected) => topic.publish({ ...event, at: Date.now(), ...(channelProjected && { channelProjected }) }),
    };
    const streamEnd = () => stream["baseOffset"] + stream["log"].length;
    const turnEnds = input.carried?.turnEnds ?? [];
    const history = input.carried?.history ?? [];
    const messages = input.carried?.messages ?? [];
    if (input.carried?.preparedCompaction !== undefined) {
        const { covers, profile, ...outcome } = input.carried.preparedCompaction;
        background = { prefix: messages.slice(0, covers), profile, outcome };
    }
    const inbox = (input.carried?.inbox ?? []).map((text) => ({ text }));
    // The messages with the `idle` policy. Each waits here until no turn runs and `inbox` is empty, and
    // then has a turn of its own. It ends no `sleep`, and it is no answer to a question that waits.
    const deferred = [];
    const activeSubscriptions = new Map(input.carried?.subscriptions?.active.map((watch) => [watch.id, watch]));
    const pendingSubscriptions = new Map(input.carried?.subscriptions?.pending?.map((watch) => [watch.id, watch]));
    const subscriptionQueue = [...(input.carried?.subscriptions?.queue ?? [])];
    const subscriptionDeliveryBytes = (delivery) => utf8Length(JSON.stringify(delivery));
    let subscriptionQueueBytes = subscriptionQueue.reduce((total, delivery) => total + subscriptionDeliveryBytes(delivery), 0);
    const subscriptionReceipts = new Map(input.carried?.subscriptions?.receipts);
    const pruneSubscriptionReceipts = (now) => {
        for (const [id, expiresAt] of subscriptionReceipts)
            if (expiresAt <= now)
                subscriptionReceipts.delete(id);
    };
    const liveSubscriptions = (now) => {
        for (const [id, { expiresAt }] of activeSubscriptions)
            if (expiresAt <= now)
                activeSubscriptions.delete(id);
        return [...activeSubscriptions.values()];
    };
    const livePendingSubscriptions = (now) => {
        // A route that received a delayed commit starts the TTL when the update executes.
        for (const [id, { expiresAt, previousExpiresAt }] of pendingSubscriptions) {
            if (Math.max(expiresAt + DEFAULT_DELIVERY_DEADLINE_MS, previousExpiresAt ?? 0) <= now)
                pendingSubscriptions.delete(id);
        }
        return [...pendingSubscriptions.values()];
    };
    const carrySubscriptions = () => {
        if (activeSubscriptions.size === 0 && pendingSubscriptions.size === 0 &&
            subscriptionQueue.length === 0 && subscriptionReceipts.size === 0)
            return {};
        const now = Date.now();
        pruneSubscriptionReceipts(now);
        const active = liveSubscriptions(now);
        const pending = livePendingSubscriptions(now);
        if (active.length === 0 && pending.length === 0 && subscriptionQueue.length === 0 && subscriptionReceipts.size === 0)
            return {};
        return { subscriptions: { active, pending, queue: subscriptionQueue.slice(), receipts: [...subscriptionReceipts] } };
    };
    let warm = input.carried?.keepWarm;
    const announcedInstructions = new Map(Object.entries(input.carried?.announcedInstructions ?? {}));
    const carryAnnouncements = () => {
        if (announcedInstructions.size === 0)
            return {};
        const entries = [...announcedInstructions];
        while (entries.length > 0 && utf8Length(JSON.stringify(entries)) > 64 * 1024)
            entries.shift();
        return entries.length === 0 ? {} : { announcedInstructions: Object.fromEntries(entries) };
    };
    const userMessageTexts = (list) => new Set(list.flatMap((message) => (message.role === "user" && typeof message.content === "string" ? [message.content] : [])));
    const turnInstructions = (agent) => {
        const own = agent.userInstructions ?? [];
        const key = PROMPT_CACHE_ANNOUNCEMENT_KEY;
        const content = cacheAwareWaitHint(agent, announcedInstructions.get(key));
        return content === undefined ? own : [...own, { key, content }];
    };
    const pendingUserInstructions = (list, existing) => (list ?? [])
        .filter(({ key, content }) => existing !== undefined ? !existing.has(content) : announcedInstructions.get(key) !== content)
        .map(({ key, content }) => ({ key, content, message: { role: "user", content } }));
    const commitUserInstructions = (entries) => {
        for (const { key, content } of entries)
            announcedInstructions.set(key, content);
    };
    const pruneAnnouncementsAfterCompaction = (base) => {
        if (announcedInstructions.size === 0)
            return;
        const kept = userMessageTexts(base);
        for (const [key, content] of announcedInstructions) {
            if (!kept.has(content))
                announcedInstructions.delete(key);
        }
    };
    const waitWithExpiry = async (predicate, configuredTimeout, expiresAt, boundChild) => {
        if (expiresAt === undefined) {
            await wf.condition(predicate);
            return true;
        }
        const limit = boundChild ? Math.max(1, expiresAt - Date.now()) : (configuredTimeout ?? APPROVAL_TIMEOUT_MS);
        return await wf.condition(predicate, limit);
    };
    const appendEphemeralContext = (target, entries) => {
        if (target === undefined || entries === undefined || entries.length === 0)
            return;
        const list = (target.ephemeralContext ??= []);
        for (const content of entries)
            list.push({ role: "user", content });
        let bytes = list.reduce((total, message) => total + (typeof message.content === "string" ? utf8Length(message.content) : 0), 0);
        while (list.length > EPHEMERAL_CONTEXT_MAX_ITEMS || (list.length > 1 && bytes > EPHEMERAL_CONTEXT_MAX_BYTES)) {
            const removed = list.shift();
            if (removed && typeof removed.content === "string")
                bytes -= utf8Length(removed.content);
        }
    };
    const cache = stream.topic(CACHE_TOPIC);
    let hasToolArtifacts = input.carried?.hasToolArtifacts === true;
    let releasingMedia;
    const tracksMediaReferences = () => hasToolArtifacts && wf.patched("release-unreferenced-tool-media");
    const releaseMedia = (handles) => {
        if (handles.length === 0)
            return;
        const previous = releasingMedia;
        const releasing = wf.CancellationScope.nonCancellable(async () => {
            if (previous !== undefined)
                await previous;
            await releaseConversationMedia(handles).catch((error) => {
                wf.log.warn("teve could not release media dropped from the conversation", { error: rootMessage(error) });
            });
        });
        releasingMedia = releasing;
        void releasing.then(() => { if (releasingMedia === releasing)
            releasingMedia = undefined; });
    };
    let sessionTimeout = input.child ? TASK_IDLE_MS : (warm?.agent.sessionTimeout ?? "30 days");
    let eventHistoryBytes = warm?.agent.eventHistoryBytes ?? 0;
    // The first run's ID names the sandbox, so every run of one conversation
    // reaches the same sandbox and a new conversation gets a new one.
    const info = wf.workflowInfo();
    const child = input.child;
    if (child !== undefined && !validChildBinding(child, info.workflowId))
        throw new Error("Invalid delegated session binding.");
    const publishTask = (event) => {
        if (event.type === "task.ended")
            interactions.closeRelays(event.taskId);
        events.publish(event);
    };
    let tasks = input.carried?.tasks === undefined ? undefined : new TaskRuntime(input.carried.tasks, info, publishTask, recordUsage);
    let taskIdentity;
    let beginForeground;
    let taskCatalog;
    let taskSchedule;
    let taskTransport;
    let activeChild;
    const childSteers = new Map();
    const consumedCorrections = [];
    let strictBatching = input.carried?.tasks !== undefined;
    let childSequence = input.carried?.childSequence ?? 0;
    let childClosedByParent = false;
    let childOrphaned = false;
    const relaySettlements = new Set();
    const childInbox = [];
    const heldSteers = [];
    let awaitingTasks = false;
    let segmentStepBase = 0;
    let childInteractionError;
    const sandbox = {
        record: input.carried?.sandbox ?? { session: null, readFiles: {} },
        session: `${info.workflowId}:${info.firstExecutionRunId}`,
    };
    let hasSandbox = input.carried?.sandbox !== undefined;
    let ending = "failed";
    let continuing = false;
    let acceptingEvents = true;
    let emittedData = input.carried?.emittedData;
    // The harness of the session's first turn runs all its turns, because one loop cannot read the conversation
    // of the other. Null is teve's own loop. A run that an earlier version continued carried none.
    let harness = input.carried === undefined ? undefined : (input.carried.harness ?? null);
    let claudeRepliesFrom = input.carried?.claudeRepliesFrom;
    let measuresClaude = false;
    const knowsClaude = () => {
        measuresClaude = wf.patched("claude-transcript-limit");
    };
    if (harness === "claude-code")
        knowsClaude();
    let claudeLimitBytes = CLAUDE_TRANSCRIPT_LIMIT_BYTES;
    const claudeKept = (id, batches = [], summary, contextTokens) => ({
        id,
        batches,
        bytes: batches.reduce((sum, batch) => sum + batch.bytes, 0),
        seen: new Set(batches.flatMap((batch) => batch.lines.flatMap((line) => line.uuid ?? []))),
        ...(summary !== undefined && { summary }),
        ...(contextTokens !== undefined && { contextTokens }),
    });
    let claude = input.carried?.claude === undefined
        ? undefined
        : claudeKept(input.carried.claude.id, input.carried.claude.batches, input.carried.claude.summary, measuresClaude ? input.carried.claude.contextTokens : undefined);
    const releaseClaudeImages = (kept) => {
        const handles = claudeImageHandles(kept?.batches);
        if (handles.length > 0 && hasToolArtifacts && wf.patched("release-claude-code-images"))
            releaseMedia(handles);
    };
    let claudeTurn;
    const sessionScope = wf.CancellationScope.current();
    const recordSteering = (held, auth, message) => {
        if (held === undefined || samePrincipal(auth, held.identity.current))
            return;
        held.generation += 1;
        if (message !== undefined)
            held.unreadSteering?.add(message);
        const delegated = held.delegatedSteering;
        if (delegated !== undefined) {
            const existing = identified(auth) ? delegated.senders.find((entry) => samePrincipal(entry.auth, auth)) : undefined;
            if (existing !== undefined)
                existing.generation = held.generation;
            else if (identified(auth) && delegated.senders.length < 16)
                delegated.senders.push({ auth, generation: held.generation });
            else
                delegated.unidentified = held.generation;
        }
        if (!identified(auth))
            held.steeredByUnidentified = true;
        else if (held.steeredBy.length < 16 && !held.steeredBy.some((prior) => samePrincipal(prior, auth)))
            held.steeredBy.push(auth);
    };
    let running;
    const joinHeldTurn = (message) => {
        const joined = { step: -1, message };
        running?.joined.push(joined);
        heldSteers.push(joined);
    };
    const pinnedIdentity = () => running?.approval?.identity ?? taskIdentity ??
        (running?.subscriptionEvent === undefined ? undefined : turnIdentity(running.subscriptionEvent.auth));
    const childTurnAuth = () => {
        const held = running?.approval ?? running?.prospectiveApproval;
        if (held?.delegatedSteering === undefined)
            return undefined;
        return {
            initiator: held.identity.initiator, requester: held.identity.current, generation: held.generation,
            steeredBy: held.steeredBy.slice(),
            ...(held.steeredByUnidentified && { steeredByUnidentified: true }),
        };
    };
    wf.setHandler(wf.defineQuery(CHILD_PARENT_STEERING_QUERY), (call, after) => {
        const held = running?.approval ?? running?.prospectiveApproval;
        const delegated = held?.delegatedSteering;
        if (held === undefined || delegated === undefined || running?.cancelledBy !== undefined ||
            !tasks?.hasLiveCall(call))
            return undefined;
        return {
            generation: held.generation,
            steeredBy: delegated.senders.filter(({ generation }) => generation > after).map(({ auth }) => auth),
            ...(delegated.unidentified > after && { steeredByUnidentified: true }),
        };
    });
    const relayDeadlines = new Map();
    const interactions = new Interactions((event) => {
        if (event.type === "interaction.settled") {
            const deadline = relayDeadlines.get(event.interactionId);
            if (deadline !== undefined) {
                relayDeadlines.delete(event.interactionId);
                deadline.scope?.cancel();
                tasks?.resumeDeadline(deadline.admission, event.interactionId);
            }
        }
        events.publish(event);
    }, input.carried?.interactions);
    wf.setHandler(wf.defineQuery(PENDING_INTERACTIONS_QUERY), (auth) => interactions.pending(auth));
    const waiting = [];
    const outcomes = new Map();
    // Temporal can deliver an update again to the run after a continue-as-new.
    // The session then returns the outcome it already gave, and runs no second turn.
    const settled = new Map(input.carried?.settled ?? []);
    const withdrawals = new Map(input.carried?.withdrawals);
    const pruneWithdrawals = () => {
        const now = Date.now();
        for (const [id, receipt] of withdrawals)
            if (receipt.expiresAt <= now)
                withdrawals.delete(id);
    };
    const settle = (outcome) => {
        for (const id of waiting.splice(0)) {
            outcomes.set(id, outcome);
            settled.set(id, outcome);
        }
        for (const id of [...settled.keys()].slice(0, -SETTLED_KEPT))
            settled.delete(id);
    };
    const outcomeOf = async (id) => {
        await wf.condition(() => outcomes.has(id));
        const outcome = outcomes.get(id);
        outcomes.delete(id);
        return outcome;
    };
    let steering;
    let steered = 0;
    const hasUserQueued = () => inbox.length > 0 || deferred.length > 0 || childInbox.length > 0 || subscriptionQueue.length > 0;
    let pendingCompact;
    const hasQueued = () => pendingCompact !== undefined || hasUserQueued() || hookContinuation !== undefined || hookEndSession !== undefined;
    const messageCaller = (message) => message.channel === undefined ? message.auth ?? null : message.channel.auth ?? null;
    const matchesTaskCaller = (message) => taskIdentity === undefined || taskOwner(messageCaller(message)) === taskOwner(taskIdentity.current);
    const hasMessage = () => {
        const steers = claudeTurn?.steers;
        if (steered > 0 || inbox.some((entry) => !entry.reply && matchesTaskCaller(entry)))
            return true;
        if (taskIdentity !== undefined)
            return heldSteers.length > 0;
        return steers !== undefined && steers.waiting.length + steers.handed.size > 0;
    };
    wf.setHandler(wf.defineSignal(MESSAGE_SIGNAL), (text) => {
        if (child !== undefined)
            return;
        if (running?.subscriptionEvent !== undefined && !sameSubscriptionCaller(null, running.subscriptionEvent.auth)) {
            deferred.push({ text, deferredBySubscription: true });
        }
        else
            inbox.push({ text });
    });
    wf.setHandler(wf.defineSignal(CHILD_SETTLE), (settlement) => recordUsage(tasks?.settle(settlement)));
    wf.setHandler(wf.defineSignal(CHILD_EXPIRED), (binding) => tasks?.expired(binding));
    wf.setHandler(wf.defineQuery(TASK_BINDING_QUERY), (request) => tasks?.binding(request));
    if (child !== undefined) {
        wf.setHandler(wf.defineQuery(CHILD_BINDING_QUERY), () => child);
        wf.setHandler(wf.defineSignal(CHILD_ADMIT), (admission) => {
            if (!sameChild(child, admission?.binding) || admission.sequence !== childSequence + 1 || typeof admission.message !== "string")
                return;
            childSequence = admission.sequence;
            if (admission.live && activeChild?.live && !activeChild.oneShot && !admission.outputSchema &&
                running?.budgetRequester === undefined && samePrincipal(admission.auth, activeChild.auth) && taskOwner(admission.auth) === taskOwner(activeChild.auth) &&
                steering !== undefined && running?.cancelledBy === undefined && childInbox.length === childSteers.size) {
                const message = { role: "user", content: userContent([admission.message], admission.files) };
                if (activeChild.live.interactions && wf.patched("withdraw-approval-on-child-steer")) {
                    const held = running?.approval;
                    if (held !== undefined)
                        held.messageEpoch++;
                    interactions.withdrawApprovals();
                }
                if (beginForeground !== undefined)
                    steerWork();
                childSteers.set(message, admission);
                steered++;
                void steering.steer(message, { id: admission.callId }).finally(() => { steered--; });
            }
            childInbox.push(admission);
        });
        wf.setHandler(wf.defineSignal(CHILD_CLOSE), (binding) => {
            if (!sameChild(child, binding))
                return;
            childClosedByParent = true;
            sessionScope.cancel();
        });
    }
    wf.setHandler(wf.defineQuery(MESSAGES_QUERY), () => messages);
    wf.setHandler(wf.defineQuery(SANDBOX_STATE_QUERY), () => {
        const { session, running } = sandbox.record;
        return session === null ? null : { ...session, sessionId: sandbox.session, ...(running !== undefined && { running }) };
    });
    wf.setHandler(wf.defineQuery(READ_FROM_QUERY), (from) => {
        const turns = turnEnds.findLastIndex((end) => end <= from) + 1;
        return { start: turnEnds[turns - 1] ?? 0, turns, end: streamEnd() };
    });
    // Use a Query for event pages so readers do not consume the session's limited Workflow Updates.
    wf.setHandler(wf.defineQuery(EVENTS_QUERY), (from, before) => {
        const base = stream["baseOffset"];
        const log = stream["log"];
        const end = base + log.length;
        const page = [];
        let bytes = 0;
        const eventAt = (offset) => {
            const entry = log[offset - base];
            if (entry === undefined || entry.topic !== EVENTS_TOPIC)
                return undefined;
            return wf.defaultPayloadConverter.fromPayload(entry.payload);
        };
        const add = (offset, event) => {
            page.push([offset, event]);
            bytes += JSON.stringify(event).length;
        };
        if (before !== undefined) {
            let older = false;
            const full = () => {
                if (bytes >= EVENTS_PAGE_BYTES)
                    older = true;
                return older;
            };
            for (let offset = Math.min(before, end) - 1; offset >= Math.max(from, base) && !older; offset -= 1) {
                const event = eventAt(offset);
                if (event !== undefined && !full())
                    add(offset, event);
            }
            for (let index = history.length - 1; index >= 0 && !older; index -= 1) {
                const [offset, event] = history[index];
                if (offset >= before)
                    continue;
                if (offset < from)
                    break;
                if (!full())
                    add(offset, event);
            }
            page.reverse();
            return { events: page, next: older ? (page[0]?.[0] ?? from) : from, end };
        }
        let next = from;
        for (const [offset, event] of history) {
            if (offset < from)
                continue;
            if (bytes >= EVENTS_PAGE_BYTES)
                return { events: page, next: offset, end };
            add(offset, event);
            next = offset + 1;
        }
        next = Math.max(next, base);
        for (; next < end && bytes < EVENTS_PAGE_BYTES; next += 1) {
            const event = eventAt(next);
            if (event !== undefined)
                add(next, event);
        }
        return { events: page, next, end };
    });
    // Readers poll this Query instead of the stream's poll Update, since each Update counts toward the run's limit.
    wf.setHandler(wf.defineQuery(STREAM_ITEMS_QUERY), ({ topics, from_offset: from }) => {
        const base = stream["baseOffset"];
        const log = stream["log"];
        const start = Math.max(from, base);
        const wanted = new Set(topics);
        const items = [];
        let bytes = 0;
        for (const [index, { topic, payload }] of log.slice(start - base).entries()) {
            if (wanted.size > 0 && !wanted.has(topic))
                continue;
            const data = encodePayloadWire(payload);
            bytes += data.length + topic.length;
            if (bytes > EVENTS_PAGE_BYTES && items.length > 0)
                return { items, next_offset: start + index, more_ready: true };
            items.push({ topic, data, offset: start + index });
        }
        return { items, next_offset: Math.max(from, base + log.length), more_ready: false };
    });
    /**
     * A replacement Claude Code attempt needs outstanding steering messages that the failed process had not
     * consumed.
     */
    const heardFrom = (turn, attempt) => {
        if (attempt <= turn.attempt)
            return;
        turn.attempt = attempt;
        const steers = turn.steers;
        if (steers === undefined || steers.handed.size === 0)
            return;
        steers.waiting.unshift(...steers.handed.values());
        steers.handed.clear();
    };
    const readSteer = (turn, steer) => {
        const steers = turn.steers;
        steers.handed.delete(steer.uuid);
        const { message, text } = steer;
        const said = { role: "user", content: userContent([...(message.context ?? []), text], message.files) };
        messages.push(said);
        steers.read.push(said);
        running?.participants.join(messageCaller(message));
        events.publish({ type: "message.user", text: message.text, id: message.id });
        waiting.push(message.id);
        if (delivering === undefined)
            startDelivery([message.id]);
    };
    wf.setHandler(wf.defineSignal(CLAUDE_TRANSCRIPT_SIGNAL), ({ turn, attempt, lines, bytes }) => {
        const kept = claude;
        if (kept === undefined || claudeTurn?.id !== turn || attempt < claudeTurn.attempt)
            return;
        heardFrom(claudeTurn, attempt);
        const fresh = lines.filter((line) => line.uuid === undefined || !kept.seen.has(line.uuid));
        if (fresh.length === 0)
            return;
        for (const line of fresh)
            if (line.uuid !== undefined)
                kept.seen.add(line.uuid);
        for (const line of fresh) {
            const uuid = claudeMessageOf(line);
            const steers = claudeTurn.steers;
            if (uuid === undefined || steers === undefined || !steers.handed.has(uuid))
                continue;
            const taken = line.type === "user" ? [...steers.handed.values()] : [steers.handed.get(uuid)];
            for (const steer of taken.slice(0, taken.findIndex((candidate) => candidate.uuid === uuid) + 1)) {
                readSteer(claudeTurn, steer);
            }
        }
        const size = !measuresClaude || fresh.length === lines.length
            ? bytes
            : fresh.reduce((sum, line) => sum + utf8Length(JSON.stringify(line)), 0);
        kept.batches.push({ lines: fresh, bytes: size });
        kept.bytes += size;
    });
    wf.setHandler(wf.defineQuery(CLAUDE_SESSION_QUERY), (from) => {
        const all = claude?.batches ?? [];
        const batches = [];
        let next = Math.max(0, from);
        for (let bytes = 0; next < all.length; next += 1) {
            const batch = all[next];
            if (batches.length > 0 && bytes + batch.bytes > CLAUDE_PAGE_BYTES)
                break;
            batches.push(batch);
            bytes += batch.bytes;
        }
        return { batches, next, end: all.length };
    });
    wf.setHandler(wf.defineQuery(CLAUDE_CALL_QUERY), (callId) => {
        const call = claudeTurn?.calls.get(callId);
        if (call === undefined)
            return { known: false };
        return { known: true, ...(call.outcome !== undefined && { outcome: call.outcome }) };
    });
    let asked;
    wf.setHandler(wf.defineQuery(OPEN_QUESTION_QUERY), () => asked !== undefined && asked.answer === undefined ? (asked.interactionId ?? asked.callId) : null);
    const signIns = new Map();
    let signingIn = false;
    const promptFree = () => asked === undefined && !signingIn;
    const serializePromptClaims = () => wf.patched("serialize-prompt-slot-claims");
    const refused = new Map();
    const acceptedInline = new Set();
    const refusal = (name, key = name) => {
        const { ending, reason } = refused.get(key) ?? { ending: "withdrawn" };
        return new Error(ending === "failed"
            ? `Authorization for "${name}" already failed in this turn and can't be retried${reason === undefined ? "." : `: ${reason}`}`
            : `Sign-in to "${name}" ended without being completed in this turn, so it won't be asked for again. Tell the user this action needs ${name} access, and that they can ask for it again to sign in.`);
    };
    let channel = input.carried?.channel;
    let sender = null;
    let schedule;
    let initiator = input.carried === undefined ? undefined : (input.carried.initiator ?? null);
    let dynamicMemos = input.carried?.dynamicMemos;
    let dynamicCompactionProfile = input.carried?.dynamicCompactionProfile;
    let continueForDynamicBudget = false;
    let usesDynamicCarry = dynamicMemos !== undefined;
    // Older dynamic runs could stop before scheduling a command or defer continue-as-new at these limits.
    const pagedDynamicBudgets = () => wf.patched("dynamic-paged-budgets");
    let stepIdentity;
    const steeringIdentities = new Map();
    const dynamicFrames = new Map();
    const currentTurnAuth = () => {
        if (running?.subscriptionEvent !== undefined)
            return running.subscriptionEvent.auth;
        if (running?.deferredCaller !== undefined)
            return running.deferredCaller.auth;
        return channel?.auth ?? sender;
    };
    const turnIdentity = (current = currentTurnAuth()) => ({
        initiator: initiator ?? null,
        current,
        ...(channel !== undefined && { channel: { name: channel.name, state: channel.state } }),
    });
    wf.setHandler(wf.defineQuery(DYNAMIC_FRAME_QUERY), (id, part, cursor) => {
        const entry = dynamicFrames.get(id);
        if (entry === undefined)
            throw new Error("The dynamic step snapshot is no longer available.");
        if (part === "steps")
            return dynamicPage(entry.steps ?? [], cursor);
        if (part === "messages")
            return dynamicPage(entry.toolMessages ?? entry.frame?.messages ?? [], cursor);
        let value = entry[part];
        if (part === "frame" && entry.frame !== undefined) {
            const { messages: _messages, ...header } = entry.frame;
            value = header;
        }
        if (cursor !== undefined && part !== "memos")
            return dynamicPage([value ?? null], cursor);
        if (utf8Length(JSON.stringify(value) ?? "") > DYNAMIC_FRAME_BYTES) {
            return part === "memos" ? DYNAMIC_SNAPSHOT_LIMIT : DYNAMIC_SNAPSHOT_PAGED;
        }
        return value ?? null;
    });
    let turnId = "";
    let delivering;
    let changed = {};
    let hookCursor = input.carried?.hooks;
    let runningHooks;
    let hookEndSession;
    let hookContinuation;
    let sessionEndError;
    const sessionState = new SessionState(input.carried?.sessionState);
    const countedRecovery = wf.patched("count-model-failure-recovery");
    const modelAdjustments = () => (sessionState.get(MODEL_RECOVERY_STATE) ?? []);
    const recovery = countedRecovery ? {
        get(modelId) {
            return modelAdjustments().find(([id]) => id === modelId)?.[1];
        },
        set(modelId, adjustment) {
            if (modelId.length > 256)
                return;
            const entries = modelAdjustments();
            const previous = entries.find(([id]) => id === modelId)?.[1];
            const cap = Math.min(previous?.maxOutputTokens ?? Infinity, adjustment.maxOutputTokens ?? Infinity);
            const updated = {
                ...((previous?.disabledSearch || adjustment.disabledSearch) && { disabledSearch: true }),
                ...(Number.isFinite(cap) && { maxOutputTokens: cap }),
            };
            if (previous?.disabledSearch === updated.disabledSearch && previous?.maxOutputTokens === updated.maxOutputTokens)
                return;
            try {
                sessionState.set(MODEL_RECOVERY_STATE, [[modelId, updated], ...entries.filter(([id]) => id !== modelId)].slice(0, 8));
            }
            catch (error) {
                wf.log.warn("The session state budget is full; the model adjustment could not be saved.", { error: rootMessage(error) });
            }
        },
    } : undefined;
    const provider = activityModels({
        ...modelOptions, recovery, retry: { maximumAttempts: countedRecovery ? MAX_MODEL_STREAM_ATTEMPTS : 3 },
    }, recordUsage);
    const turnProvider = activityModels({
        ...modelOptions,
        streamingTopic: MODEL_TOPIC,
        allowEmptyStop: child === undefined,
        recovery,
        retry: { maximumAttempts: MAX_MODEL_STREAM_ATTEMPTS, maximumInterval: "30 seconds" },
    }, recordUsage);
    const snapshotState = () => sessionState.snapshot();
    const commitState = (change) => sessionState.commitAuthored(change);
    let stateOperationSequence = 0;
    const stateOperations = new Map();
    const runStateActivity = async (run) => {
        if (stateOperations.size >= STATE_MAX_ACTIVE_OPERATIONS)
            throw new Error("Too many active session state operations.");
        const id = ++stateOperationSequence;
        stateOperations.set(id, { scope: wf.CancellationScope.current(), through: -1 });
        try {
            return await run(id);
        }
        finally {
            stateOperations.delete(id);
        }
    };
    wf.setHandler(wf.defineUpdate(STATE_COMMIT_UPDATE), (request) => {
        const operation = stateOperations.get(request.operation);
        if (operation === undefined || operation.scope.consideredCancelled)
            return { status: "closed" };
        const { part, change } = request;
        if (!Number.isSafeInteger(part) || part < 0 || change.initialize === true) {
            return { status: "rejected", message: "Invalid session state commit." };
        }
        const checkpoint = part > 0 && part < Number.MAX_SAFE_INTEGER;
        if (part <= operation.through) {
            return { status: "committed", slots: checkpoint ? snapshotState() : sessionState.select(Object.keys(change.write)) };
        }
        try {
            const result = sessionState.tryCommit(change);
            if (result.status === "committed") {
                operation.through = part;
                if (checkpoint)
                    return { status: "committed", slots: snapshotState() };
            }
            return result;
        }
        catch (error) {
            return { status: "rejected", message: rootMessage(error) };
        }
    });
    const hookContext = (cursor) => ({
        agent: input.agent,
        sessionState: snapshotState(),
        cursor,
        auth: { current: currentTurnAuth(), initiator: initiator ?? null },
        ...(channel !== undefined && { channel: { name: channel.name, state: channel.state } }),
        ...(schedule !== undefined && { scheduled: true }),
        ...(child !== undefined && { parent: child.parent }),
    });
    const publishData = (items) => {
        if (items === undefined || items.length === 0)
            return;
        for (const item of items) {
            events.publish({
                type: "data.emitted",
                kind: item.kind,
                value: item.value,
                ...(item.id !== undefined && { id: item.id }),
                ...(item.scope !== undefined && { scope: item.scope }),
            });
        }
    };
    const runClearHooks = async (ids) => {
        if (ids.length === 0 || hookCursor === undefined || !hasClearHooks(hookCursor.events))
            return;
        for (const changeId of ids) {
            const currentCursor = hookCursor;
            if (currentCursor === undefined)
                break;
            const result = await runStateActivity((stateOperation) => runHookLines({
                ...hookContext(currentCursor),
                stateOperation,
                kind: "clear",
                changeId,
                now: Date.now(),
                afterOffset: streamEnd(),
            })).then((result) => {
                commitState(result.stateChange);
                return result;
            }).catch((error) => {
                if (wf.isCancellation(error))
                    throw error;
                wf.log.warn("teve could not run hooks for a session clear", { error: rootMessage(error) });
                return undefined;
            });
            if (result !== undefined) {
                hookCursor = result.cursor;
                publishData(result.emittedData);
                if (result.end !== undefined)
                    hookEndSession ??= result.end;
            }
        }
    };
    const finishHooks = async () => {
        const active = runningHooks;
        runningHooks = undefined;
        if (active === undefined)
            return undefined;
        try {
            const result = await active;
            hookCursor = result.cursor;
            publishData(result.emittedData);
            commitState(result.stateChange);
            return result;
        }
        catch (error) {
            if (wf.isCancellation(error))
                throw error;
            wf.log.warn("teve could not finish a turn's hooks", { error: rootMessage(error) });
            return undefined;
        }
    };
    wf.setHandler(wf.defineSignal(HOOK_ACTION_SIGNAL), (action) => {
        if (action.type === "end") {
            hookEndSession ??= { hook: action.hook, ...(action.reason !== undefined && { reason: action.reason }) };
            hookContinuation = undefined;
        }
        const turn = running;
        if (turn === undefined || (action.turnId !== undefined && action.turnId !== turn.id))
            return;
        if (action.type === "fail") {
            if (turn.hookFailure === undefined && turn.cancelledBy === undefined) {
                turn.hookFailure = action.message;
                interactions.closeAll("interrupted");
                tasks?.stopWorking("parent turn failed");
                turn.scope.cancel();
            }
            return;
        }
        if (turn.cancelledBy === undefined) {
            turn.cancelledBy = `hook:${action.hook}`;
            interactions.closeAll("interrupted");
            tasks?.stopWorking("parent turn cancelled");
            turn.scope.cancel();
        }
    });
    const accept = async (message) => {
        if (!message.received)
            schedule = message.schedule;
        if (message.channel === undefined) {
            if (!message.received && !(message.hookContinuation && message.auth === undefined)) {
                sender = message.auth ?? null;
            }
            return message.text;
        }
        if (message.received)
            return message.text;
        return (await receive(message.channel, { message: message.text })) ?? message.text;
    };
    const receive = async (from, delivery) => {
        channel ??= { name: from.name, offset: 0 };
        // A session belongs to the channel that started it.
        if (channel.name !== from.name)
            return undefined;
        channel.auth = from.auth ?? null;
        try {
            const before = channel.state;
            const received = await runStateActivity((stateOperation) => receiveFromChannel({
                agent: input.agent,
                stateOperation,
                sessionId: info.workflowId,
                turnId,
                channel: channel,
                delivery: { ...delivery, state: from.state },
                auth: from.auth ?? null,
                sessionState: snapshotState(),
            }));
            commitState(received.stateChange);
            channel.state = received.state;
            channel.requestInput = received.requestInput;
            // The activity that delivers the turn has a copy of the state from before this delivery.
            // Keep what the delivery changed, to put it back when that activity returns its copy.
            if (delivering !== undefined) {
                const after = received.state;
                for (const [key, value] of Object.entries(after)) {
                    if (JSON.stringify(value) !== JSON.stringify(before?.[key]))
                        changed[key] = value;
                }
            }
            return received.message;
        }
        catch (error) {
            if (wf.isCancellation(error))
                throw error;
            wf.log.warn("teve could not pass a delivery to its channel", { error: rootMessage(error) });
            return undefined;
        }
    };
    const startDelivery = (begins, replyInitiator) => {
        if (channel === undefined)
            return;
        const stretch = {
            agent: input.agent, sessionId: info.workflowId, turnId,
            sessionState: snapshotState(),
            channel: running?.subscriptionEvent !== undefined || running?.deferredCaller !== undefined
                ? { ...channel, auth: currentTurnAuth() }
                : channel,
            ...(begins !== undefined && { begins }),
            ...(replyInitiator !== undefined && { reply: { initiator: replyInitiator } }),
        };
        // A delivery tells the channel how its turn ended, also when a cancel ended it. So it runs in
        // the session's scope, where a cancel of the turn does not reach it.
        delivering = new wf.CancellationScope({ cancellable: true, parent: sessionScope }).run(() => runStateActivity((stateOperation) => deliverToChannel({ ...stretch, stateOperation })));
        delivering.catch(() => undefined);
    };
    const finishDelivery = async () => {
        const running = delivering;
        delivering = undefined;
        if (running === undefined || channel === undefined)
            return;
        try {
            const reached = await running;
            channel.state = { ...reached.state, ...changed };
            channel.tables = reached.tables;
            channel.offset = reached.offset;
            changed = {};
            commitState(reached.stateChange);
        }
        catch (error) {
            if (wf.isCancellation(error))
                throw error;
            wf.log.warn("teve could not finish channel delivery", { error: rootMessage(error) });
        }
    };
    const sendAnswer = async (asker, outcome) => {
        const { id, replyTo } = asker;
        if (id === undefined || replyTo === undefined)
            return;
        const said = outcome.type === "reply" ? outcome.text : outcome.message;
        if (outcome.type === "reply" && said === "")
            return;
        const template = outcome.type === "reply"
            ? (replyTo.text?.reply ?? REPLY_TEXT_PLACEHOLDER)
            : (replyTo.text?.error ?? `The turn failed: ${REPLY_TEXT_PLACEHOLDER}`);
        const message = {
            id: replyMessageId(id),
            // A function, so that a `$` in the answer stays as it is.
            text: template.replace(REPLY_TEXT_PLACEHOLDER, () => said),
            turnPolicy: "idle",
            ...(replyTo.context !== undefined && { context: replyTo.context }),
            ...(replyTo.auth != null && { auth: replyTo.auth }),
            ...(replyTo.schedule !== undefined && { schedule: replyTo.schedule }),
        };
        try {
            await sendToSession({
                agent: replyTo.agent,
                workflowId: workflowIdOfSession(replyTo.agent, replyTo.session),
                message,
            });
        }
        catch (error) {
            if (wf.isCancellation(error))
                throw error;
            wf.log.warn("teve could not send a turn's answer to its `replyTo` session", { error: rootMessage(error) });
        }
    };
    const endSignIn = (open, ending, reason) => {
        open.ending = ending;
        const key = open.inlineKey ?? open.name;
        signIns.delete(key);
        if (ending === "accepted") {
            if (open.inlineKey !== undefined)
                acceptedInline.add(key);
        }
        else if (open.program === undefined || ending !== "withdrawn") {
            refused.set(key, { ending, ...(reason !== undefined && { reason }) });
        }
        if (open.callbackUrl === undefined)
            return;
        if (open.relayed)
            closeChildInteraction(open.attemptId, ending, open.decline);
        events.publish({
            type: "signin.settled",
            attemptId: open.attemptId,
            name: open.name,
            outcome: ending,
            ...(reason !== undefined && { reason }),
        });
    };
    /** Exchange the callback token in the Activity. Credentials must stay out of workflow history. */
    const signIn = async (call, name, caller, inline, signInContext) => {
        const attemptId = wf.uuid4();
        const nonce = wf.uuid4();
        const { program, ...toolCall } = call;
        const open = {
            name, attemptId, program,
            nonce: inline !== undefined && wf.patched("mark-inline-sign-in-nonce") ? INLINE_SIGN_IN_NONCE_PREFIX + nonce : nonce,
            ...(inline && { inlineKey: inline.key }),
        };
        const key = inline?.key ?? name;
        const label = inline === undefined ? name : call.tool;
        signIns.set(key, open);
        let claimed = false;
        try {
            if (program) {
                const until = Date.now() + SIGN_IN_TIMEOUT_MS;
                while (!promptFree() && !hasMessage()) {
                    if (!(await wf.condition(() => promptFree() || hasMessage(), Math.max(1, until - Date.now())))) {
                        endSignIn(open, "expired");
                        throw refusal(label, key);
                    }
                }
            }
            else if (serializePromptClaims()) {
                // Several callers can wake on the same slot. Recheck before claiming it.
                while (!promptFree() && !hasMessage())
                    await wf.condition(() => promptFree() || hasMessage());
            }
            else {
                await wf.condition(() => promptFree() || hasMessage());
            }
            if (hasMessage()) {
                endSignIn(open, "withdrawn", "superseded-by-message");
                throw refusal(label, key);
            }
            signingIn = claimed = true;
            const started = await (inline === undefined ? startSignIn({
                agent: input.agent,
                connection: name,
                turnId: caller.turnId,
                ...(signInContext?.turn !== undefined && { turn: signInContext.turn }),
                ...(signInContext?.offering !== undefined && { offering: signInContext.offering }),
                auth: caller.auth,
                attemptId: open.attemptId,
                nonce: open.nonce,
            }) : inline.start(open)).catch((error) => {
                if (!wf.isCancellation(error))
                    endSignIn(open, "failed", rootMessage(error));
                throw error;
            });
            if (inline !== undefined && hasMessage()) {
                endSignIn(open, "withdrawn", "superseded-by-message");
                throw refusal(label, key);
            }
            const { challenge, principal } = started;
            const sign = {
                ...toolCall,
                attemptId: open.attemptId,
                name,
                callbackUrl: started.callbackUrl,
                ...(challenge.displayName !== undefined ? { displayName: challenge.displayName } : inline && { displayName: call.tool }),
                ...(challenge.url !== undefined && { url: challenge.url }),
                ...(challenge.userCode !== undefined && { userCode: challenge.userCode }),
                ...(challenge.expiresAt !== undefined && { expiresAt: challenge.expiresAt }),
                ...(challenge.instructions !== undefined && { instructions: challenge.instructions }),
                ...(started.grant !== undefined && { grant: started.grant }),
                principal: principal.type === "app"
                    ? { type: "app" }
                    : { type: "user", id: principal.id, ...(principal.issuer !== undefined && { issuer: principal.issuer }) },
                ...(started.principalId !== undefined && { principalId: started.principalId }),
            };
            Object.assign(open, sign);
            if (inline !== undefined) {
                const expires = Date.parse(challenge.expiresAt ?? "");
                open.deadline = Math.min(Date.now() + SIGN_IN_TIMEOUT_MS, Number.isNaN(expires) ? Infinity : expires);
            }
            if (child !== undefined && activeChild?.live?.interactions) {
                const expires = Date.parse(challenge.expiresAt ?? "");
                open.relayed = true;
                open.deadline ??= Math.min(Date.now() + SIGN_IN_TIMEOUT_MS, Number.isNaN(expires) ? Infinity : expires);
                const { callId: _call, tool: _tool, attemptId: _attempt, principalId: _principal, callbackUrl: _callback, ...publicChallenge } = sign;
                await openChildInteraction({
                    interactionId: sign.attemptId, subject: call.turnId === undefined ? { callId: call.callId } : { turnId: call.turnId }, input: null,
                    toolName: call.tool, turnId: running.id, expiresAt: open.deadline,
                    request: {
                        kind: "sign-in", prompt: sign.instructions ?? `Authorization required for ${name}`,
                        signIn: publicChallenge, ...(sign.url && { link: { url: sign.url } }),
                        options: [{ id: "decline", label: "Decline" }],
                    },
                });
            }
            events.publish({ type: "signin.asked", ...sign });
            if (call.turnId !== undefined) {
                events.publish({ type: "turn.paused", turnId: call.turnId, awaiting: [{ interactionId: sign.attemptId }] });
            }
            settle({ type: "sign-in", ...sign });
            await finishDelivery();
            const expires = Date.parse(challenge.expiresAt ?? "");
            const limit = Number.isNaN(expires) ? SIGN_IN_TIMEOUT_MS : Math.min(SIGN_IN_TIMEOUT_MS, expires - Date.now());
            await wf.condition(() => open.callback !== undefined || open.decline !== undefined || open.relayEnding !== undefined || hasMessage(), Math.max(1, open.deadline === undefined ? limit : open.deadline - Date.now()));
            await finishDelivery();
            startDelivery();
            if (open.callback === undefined) {
                if (open.relayEnding !== undefined)
                    endSignIn(open, open.relayEnding);
                else if (open.decline !== undefined)
                    endSignIn(open, "declined", SIGN_IN_DECLINED);
                else if (hasMessage())
                    endSignIn(open, "withdrawn", "superseded-by-message");
                else
                    endSignIn(open, "expired");
                throw refusal(label, key);
            }
            return {
                open,
                completed: {
                    name,
                    attemptId: open.attemptId,
                    callbackUrl: started.callbackUrl,
                    callback: open.callback,
                    principal,
                    ...(started.resume !== undefined && { resume: started.resume }),
                },
            };
        }
        catch (error) {
            if (program && open.ending === undefined) {
                endSignIn(open, "withdrawn", "program-ended");
                if (open.callbackUrl !== undefined && delivering === undefined && running?.cancelledBy === undefined)
                    startDelivery();
            }
            else if (!program && claimed && (inline !== undefined || open.relayed) && wf.isCancellation(error)) {
                endSignIn(open, "withdrawn", "cancelled");
            }
            throw error;
        }
        finally {
            if (claimed)
                signingIn = false;
        }
    };
    const approvalTask = (interactionId, includeForeground = false) => {
        const taskId = interactions.approvalProgram(interactionId);
        const state = taskId === undefined ? undefined : tasks?.programs.approvalState(taskId);
        return state === "background" || (includeForeground && state === "detachable") ? taskId : undefined;
    };
    const detachedApproval = (interactionId) => approvalTask(interactionId) !== undefined;
    const modelForStep = (manifest, caller, turn, snapshot, step, interactive = true, steered, compact, onResult, onStreaming, streaming = true) => {
        const credential = manifest.modelCredential;
        const modelProvider = streaming ? turnProvider : provider;
        if (credential === undefined || !wf.patched("authored-model-sign-in")) {
            return modelProvider.languageModel(manifest.model, compact, onResult, onStreaming, caller);
        }
        let renewed;
        let afterSignIn;
        return modelProvider.languageModel(manifest.model, compact, onResult, onStreaming, caller, async (options, streamingTopic, retryState, adjustment) => {
            const denied = (message) => wf.ApplicationFailure.nonRetryable(message, "MODEL_AUTHORIZATION_FAILED");
            const callId = `${turn.id}:${streamingTopic === undefined ? "summary" : "model"}:${step}`;
            const retriesEnabled = wf.patched("credentialed-model-retries");
            const counted = countedRecovery && retriesEnabled && wf.patched("count-credentialed-model-recovery");
            const maximum = counted ? MAX_MODEL_STREAM_ATTEMPTS : MODEL_ATTEMPTS;
            let remaining = maximum - (counted ? retryState?.calls ?? 0 : 0);
            if (remaining < 1)
                throw wf.ApplicationFailure.nonRetryable("The model exhausted its retry allowance.", "MODEL_CALL_FAILED");
            let restart;
            const backoff = () => 1000 * 2 ** (maximum - remaining);
            const run = async (phase) => {
                const { invokeCredentialedModel } = wf.proxyActivities({
                    ...credentialedActivityOptions,
                    retry: retriesEnabled && phase === undefined
                        ? { maximumAttempts: remaining, ...(counted ? { maximumInterval: "30 seconds" } : { initialInterval: backoff() }) }
                        : { maximumAttempts: 1 },
                });
                const attempt = await invokeCredentialedModel({
                    agent: input.agent, caller, credential, turn, snapshot, callId, modelId: manifest.model,
                    ...((steered || running?.foreignModelSteering) && { steered: true }),
                    ...(interactive && schedule === undefined && !afterSignIn && { interactive: true }),
                    ...(phase !== undefined && { phase }),
                    ...(phase?.type !== "start" && { modelCall: { options, streamingTopic } }),
                    ...(retriesEnabled && { retry: { renewed, afterSignIn, restart } }),
                    ...(counted && { counted: { retryState, adjustment, allowEmptyStop: child === undefined } }),
                });
                if (counted && attempt.retryState !== undefined) {
                    retryState = attempt.retryState;
                    remaining = maximum - retryState.calls;
                }
                else
                    remaining -= attempt.retries ?? 0;
                if (attempt.retries)
                    restart = true;
                return attempt;
            };
            const check = ({ failure }) => {
                if (failure !== undefined)
                    throw wf.ApplicationFailure.nonRetryable(failure.message, failure.code);
            };
            let attempt = await run();
            if (attempt.renew) {
                renewed = true;
                restart = true;
                if (remaining < 1)
                    throw wf.ApplicationFailure.nonRetryable("The model exhausted its retry allowance.", "MODEL_CALL_FAILED");
                attempt = await run();
            }
            check(attempt);
            const request = attempt.inlineAuth?.request;
            if (request !== undefined) {
                if (!interactive || schedule !== undefined)
                    throw denied("This turn can't ask for model sign-in.");
                const key = `inline:${request.name}`;
                if (acceptedInline.has(key) || refused.has(key) || hasMessage()) {
                    throw denied("The turn got no usable model credential.");
                }
                if (child !== undefined)
                    forwardChildInteraction("sign-in");
                const sign = await signIn({ callId: turn.id, tool: manifest.model, turnId: turn.id }, request.name, { turnId: turn.id, auth: caller }, {
                    key,
                    async start({ attemptId, nonce }) {
                        const started = await run({ type: "start", request, attemptId, nonce });
                        check(started);
                        if (started.inlineAuth?.started === undefined)
                            throw denied("The model could not start sign-in.");
                        return started.inlineAuth.started;
                    },
                }).catch((error) => {
                    if (wf.isCancellation(error) || error instanceof wf.ApplicationFailure)
                        throw error;
                    throw denied("The model sign-in ended without a credential.");
                });
                try {
                    attempt = await run({ type: "resume", request, completed: sign.completed });
                }
                catch (error) {
                    const cause = error instanceof wf.ActivityFailure ? error.cause : undefined;
                    const failure = cause instanceof wf.ApplicationFailure && (counted || cause.type === "MODEL_CALL_FAILED") ? cause : undefined;
                    const details = failure?.details?.find((entry) => typeof entry === "object" && entry !== null && "signInAccepted" in entry);
                    if (!retriesEnabled || details?.signInAccepted !== true) {
                        endSignIn(sign.open, wf.isCancellation(error) ? "withdrawn" : "failed");
                        if (wf.isCancellation(error))
                            throw error;
                        throw denied("The model sign-in could not be confirmed.");
                    }
                    endSignIn(sign.open, "accepted");
                    afterSignIn = true;
                    if (counted && failure !== undefined) {
                        retryState = readRetryDetails(failure.details);
                        remaining = maximum - (retryState?.calls ?? 0);
                    }
                    else
                        remaining--;
                    if (remaining < 1 || failure?.nonRetryable)
                        throw error;
                    await wf.sleep(Math.max(1, failure?.nextRetryDelay === undefined ? details.retryAfterMs ?? backoff() : Number(failure.nextRetryDelay)));
                    restart = true;
                    attempt = await run();
                }
                if (sign.open.ending === undefined) {
                    const outcome = attempt.inlineAuth?.signedIn;
                    endSignIn(sign.open, outcome?.ok ? "accepted" : outcome?.reason === SIGN_IN_DECLINED ? "declined" : "failed", outcome?.reason);
                }
                afterSignIn = true;
                check(attempt);
            }
            if (attempt.result === undefined)
                throw denied("The turn got no usable model credential.");
            return attempt.result;
        });
    };
    const pauseForInteractions = () => {
        const pending = interactions.pending().filter(({ interactionId }) => !detachedApproval(interactionId));
        if (pending.length === 0 || running === undefined || running.cancelledBy !== undefined)
            return;
        const awaiting = pending.map(({ interactionId }) => ({ interactionId }));
        if (asked !== undefined)
            awaiting.push({ interactionId: asked.callId });
        for (const signIn of signIns.values()) {
            if (signIn.callbackUrl !== undefined)
                awaiting.push({ interactionId: signIn.attemptId });
        }
        const pause = { turnId: running.id, awaiting };
        events.publish({ type: "turn.paused", ...pause });
        settle({ type: "awaiting-input", ...pause });
    };
    const checkSessionUsageLimit = (agent) => {
        const policy = agent.sessionUsage;
        if (policy === false)
            return undefined;
        const readings = { total: usage, window: usageSince(usage, approvedAt) };
        const { window } = readings;
        const readable = Object.values(window).every((value) => Number.isFinite(value) && value >= 0);
        if (readable && window.inputTokens === 0 && window.outputTokens === 0 && !window.costUsd && !window.marketCostUsd)
            return undefined;
        if (policy === undefined && readable && !DEFAULT_SESSION_USAGE_LIMIT(readings))
            return undefined;
        if (!wf.patched("session-usage-limit"))
            return undefined;
        const failure = { ...SESSION_USAGE_LIMIT_REACHED, details: readings };
        if (!policy || !readable)
            return failure;
        return evaluateSessionUsage(input.agent, policy.revision, readings).then((exceeded) => exceeded ? failure : undefined);
    };
    const stopBudgetTurn = (turn, decisionId) => {
        if (turn.cancelledBy !== undefined)
            return;
        turn.cancelledBy = decisionId;
        tasks?.stopWorking("session usage continuation declined");
        turn.scope.cancel();
    };
    const budgetInteractionOpen = () => interactions.pending().some(({ request }) => request.kind === "budget");
    const enforceBudget = (agent, turn, ref, transport) => {
        if (budgetInteractionOpen()) {
            return wf.condition(() => !budgetInteractionOpen()).then(() => enforceBudget(agent, turn, ref, transport));
        }
        const check = checkSessionUsageLimit(agent);
        if (check === undefined)
            return undefined;
        return Promise.resolve(check).then((failure) => failure && requestBudgetContinuation(agent, turn, ref, transport, failure));
    };
    const requestBudgetContinuation = async (agent, turn, ref, transport, failure) => {
        const requester = ref.auth;
        const acceptsResponse = schedule?.instance === undefined &&
            (channel === undefined ? transport !== undefined : channel.requestInput === true) &&
            (child === undefined || activeChild?.live?.interactions === true);
        if (!acceptsResponse || !identified(requester) || (agent.sessionUsage && agent.sessionUsage.onExceed === "fail")) {
            throw wf.ApplicationFailure.nonRetryable(failure.message, failure.code, failure.details);
        }
        const suffix = `:${turn.id.slice(5)}:limit:usage:${windowIndex}`;
        const sessionId = info.workflowId.slice(info.workflowId.indexOf(":", 5) + 1);
        const localId = child === undefined && sessionId.length + suffix.length <= 128 && !sessionId.startsWith(RELAY_ID_PREFIX)
            ? sessionId : info.runId;
        const interactionId = localId + suffix;
        const row = interactions.openBudget(interactionId, turn.id, requester);
        turn.budgetRequester = requester;
        pauseForInteractions();
        try {
            if (child !== undefined)
                await openChildInteraction(row.pending);
            if (channel !== undefined)
                await finishDelivery();
            await wf.condition(() => row.resolution !== undefined);
            if (turn.budgetAnswerFrom !== undefined && row.resolution?.decision !== undefined) {
                await receive(turn.budgetAnswerFrom, { answers: [{ interactionId, optionId: row.resolution.decision.response.decision }] });
            }
        }
        catch (error) {
            interactions.settle(row, "interrupted");
            throw error;
        }
        finally {
            if (channel !== undefined && delivering === undefined)
                startDelivery();
            delete turn.budgetRequester;
            delete turn.budgetAnswerFrom;
            if (child !== undefined) {
                const declinedUsage = row.resolution?.outcome === "declined" && usage !== reportedChildUsage
                    ? usageSince(usage, reportedChildUsage) : undefined;
                if (declinedUsage !== undefined)
                    reportedChildUsage = usage;
                closeChildInteraction(interactionId, row.resolution?.outcome ?? "failed", row.resolution?.responseId, declinedUsage);
            }
        }
        const resolution = row.resolution;
        if (resolution.outcome === "accepted")
            return;
        if (resolution.outcome === "declined") {
            stopBudgetTurn(turn, resolution.responseId ?? interactionId);
            await turn.scope.cancelRequested;
        }
        throw wf.ApplicationFailure.nonRetryable(failure.message, failure.code, failure.details);
    };
    const takeBudgetMessages = async (turn) => {
        const taken = [];
        for (const message of turn.budgetMessages ?? []) {
            if (!inbox.includes(message))
                continue;
            const text = await accept(message);
            const index = inbox.indexOf(message);
            if (index === -1)
                continue;
            inbox.splice(index, 1);
            if (message.id !== undefined && !message.admissionOnly)
                waiting.push(message.id);
            appendEphemeralContext(turn, message.ephemeralContext);
            const content = { role: "user", content: userContent([...(message.context ?? []), text], message.files) };
            events.publish({ type: "message.user", text: message.text, ...(message.id !== undefined && { id: message.id }) });
            taken.push({ message, text, content });
        }
        delete turn.budgetMessages;
        return taken;
    };
    const childCallOf = ({ binding, sequence, callId }) => ({ binding, sequence, callId });
    const relayId = (id) => `${RELAY_ID_PREFIX}${id}`;
    const notifyParent = async (notice) => {
        try {
            await wf.getExternalWorkflowHandle(notice.admission.binding.parent.sessionId).signal(CHILD_INTERACTION, notice);
        }
        catch (error) {
            if (wf.isCancellation(error))
                throw error;
            wf.log.warn("teve could not report a delegated interaction", { taskId: notice.admission.binding.taskId });
            if (wf.patched("close-orphaned-interaction-child"))
                childOrphaned = true;
        }
    };
    const openChildInteraction = async (pending) => {
        if (utf8Length(JSON.stringify(pending)) > 16 * 1024)
            throw new Error("The delegated interaction exceeds its size limit.");
        await notifyParent({ kind: "opened", admission: childCallOf(activeChild), id: pending.interactionId, pending });
        if (childOrphaned) {
            childInteractionError = new Error("The parent session ended before the delegated request could open.");
            throw childInteractionError;
        }
    };
    const closeChildInteraction = (id, outcome, responseId, usage) => {
        const admission = childCallOf(activeChild);
        const settled = wf.CancellationScope.nonCancellable(() => notifyParent({ kind: "settled", admission, id, outcome, ...(responseId && { responseId }), ...(usage && { usage }) }));
        if (wf.patched("close-orphaned-interaction-child")) {
            relaySettlements.add(settled);
            void settled.finally(() => relaySettlements.delete(settled));
        }
    };
    const closeInteractionOnChild = (command) => {
        const { binding } = command.admission;
        void wf.CancellationScope.nonCancellable(async () => {
            try {
                await wf.getExternalWorkflowHandle(binding.workflowId).signal(CHILD_INTERACTION_CLOSE, command);
            }
            catch {
                wf.log.warn("teve could not close a delegated interaction", { taskId: binding.taskId });
            }
        });
    };
    const withdrawInteractions = () => interactions.closeAll("withdrawn", (route) => {
        if (wf.patched("withdraw-forwarded-interaction"))
            closeInteractionOnChild({ ...route, outcome: "withdrawn" });
    }, detachedApproval);
    const watchRelayDeadline = (id, command, expiresAt) => {
        tasks?.pauseDeadline(command.admission, id);
        if (expiresAt === undefined) {
            relayDeadlines.set(id, { admission: command.admission });
            return;
        }
        const scope = new wf.CancellationScope();
        relayDeadlines.set(id, { scope, admission: command.admission });
        void scope.run(async () => {
            await wf.sleep(Math.max(1, expiresAt - Date.now()));
            const row = interactions.relay(id);
            if (row === undefined)
                return;
            closeInteractionOnChild({ ...command, outcome: "expired" });
            interactions.settle(row, "expired");
        }).catch(() => undefined);
    };
    const recordChildInteraction = (notice) => {
        if (typeof notice?.id !== "string" || relayId(notice.id).length > 128)
            return;
        const call = tasks?.liveCall(notice.admission);
        const turn = running;
        const requester = taskIdentity?.current;
        if (call === undefined || turn === undefined || turn.cancelledBy !== undefined ||
            !identified(requester) || taskOwner(requester) !== call.owner)
            return;
        const id = relayId(notice.id);
        if (notice.kind === "opened") {
            const pending = notice.pending;
            const isBudget = pending?.request?.kind === "budget" && isBudgetInteraction(notice.id);
            if (pending?.interactionId !== notice.id || pending.subject == null ||
                pending.request.kind === "client-tool" || (!isBudget && pending.request?.kind !== "sign-in" && (!("callId" in pending.subject) ||
                !["approval", "question"].includes(pending.request?.kind))) ||
                utf8Length(JSON.stringify(pending)) > 16 * 1024 ||
                (pending.expiresAt !== undefined && pending.expiresAt <= Date.now()))
                return;
            const pauseDeadline = wf.patched("pause-call-for-forwarded-interaction");
            const route = { admission: childCallOf(notice.admission), id: notice.id };
            const { expiresAt: childExpiresAt, ...pendingWithoutExpiry } = pending;
            const relayExpiresAt = pauseDeadline ? childExpiresAt : Math.min(call.deadline, childExpiresAt ?? Infinity);
            if (interactions.openRelay({
                kind: "relay", requester, route,
                pending: {
                    ...pendingWithoutExpiry, interactionId: id, turnId: turn.id,
                    ...(relayExpiresAt !== undefined && { expiresAt: relayExpiresAt }),
                    subject: { turnId: turn.id },
                    audience: { principalIds: [requester.principalId] },
                    request: { ...pending.request, title: call.name },
                    origin: {
                        sessionId: notice.admission.binding.childId, interactionId: notice.id,
                        ...("callId" in pending.subject && { call: {
                                callId: pending.subject.callId, name: pending.toolName,
                                ...(pending.input !== null && { input: pending.input }),
                            } }),
                    },
                },
            })) {
                if (pauseDeadline)
                    watchRelayDeadline(id, route, childExpiresAt);
                pauseForInteractions();
            }
            else if (wf.patched("notify-child-when-relay-is-full")) {
                const existing = interactions.relay(id);
                if (existing === undefined || !sameChild(existing.route.admission.binding, route.admission.binding) ||
                    existing.route.admission.sequence !== route.admission.sequence || existing.route.admission.callId !== route.admission.callId) {
                    closeInteractionOnChild({ ...route, outcome: "withdrawn", reason: existing ? "id-conflict" : "capacity" });
                }
            }
            return;
        }
        const row = interactions.relay(id);
        if (row === undefined || !sameChild(row.route.admission.binding, notice.admission.binding) ||
            row.route.admission.sequence !== notice.admission.sequence || row.route.admission.callId !== notice.admission.callId)
            return;
        if (wf.patched("settle-forwarded-interaction-before-response")) {
            // The delivery stream ends at response.settled. Publish the interaction's outcome first,
            // even when the child acknowledges receipt in an earlier workflow task.
            if (notice.kind === "settled") {
                interactions.acknowledgeRelay(row, notice.responseId, "applied", notice.outcome);
                if (row.pending.request.kind === "budget" && notice.outcome === "declined") {
                    recordUsage(notice.usage);
                    stopBudgetTurn(turn, notice.responseId ?? id);
                }
            }
            else if (!notice.accepted) {
                interactions.acknowledgeRelay(row, notice.responseId, "refused");
            }
            return;
        }
        interactions.acknowledgeRelay(row, notice.responseId, notice.kind === "acknowledged" && !notice.accepted ? "refused" : "applied");
        if (notice.kind === "settled")
            interactions.settle(row, notice.outcome, undefined, notice.responseId);
    };
    const recordResponse = async (response, forwardedResponseId) => {
        if (response.answers?.[0]?.interactionId?.startsWith(RELAY_ID_PREFIX)) {
            const { rows, prior, signature } = interactions.validate(response, Date.now());
            if (prior !== undefined)
                return prior;
            const row = rows[0];
            if (row?.kind !== "relay" || taskOwner(response.auth) !== taskOwner(row.requester)) {
                throw wf.ApplicationFailure.nonRetryable("Only the delegated task's requester can respond.", "InteractionForbidden");
            }
            const responseId = `response_${wf.uuid4()}`;
            const parent = running;
            const receipt = await interactions.respondRelay(response, row, signature, responseId, async () => {
                const trackLateAnswer = wf.patched("track-delegated-answer-after-timeout");
                try {
                    const { admission, id } = row.route;
                    await wf.getExternalWorkflowHandle(admission.binding.workflowId).signal(CHILD_RESPONSE, {
                        admission, auth: response.auth, responseId, answer: { ...response.answers[0], interactionId: id },
                        ...(response.ephemeralContext !== undefined && { ephemeralContext: response.ephemeralContext }),
                    });
                    await wf.condition(() => row.response?.result !== undefined || row.resolution !== undefined, 30_000);
                    if (trackLateAnswer && row.response?.result === undefined && row.resolution === undefined)
                        return "pending";
                    return row.response?.result === "applied";
                }
                catch (error) {
                    if (wf.isCancellation(error))
                        throw error;
                    return trackLateAnswer ? "undelivered" : false;
                }
            });
            if (running === parent && !receipt.pending)
                appendEphemeralContext(parent, response.ephemeralContext);
            return receipt;
        }
        const turn = running;
        const auth = turn?.approval;
        let applied = false;
        const receipt = await interactions.respond(response, Date.now, async (row, decision) => {
            if (turn === undefined || turn.cancelledBy !== undefined) {
                throw wf.ApplicationFailure.nonRetryable("The interaction no longer waits for this response.", "InteractionStale");
            }
            try {
                const result = await new wf.CancellationScope({ cancellable: true, parent: turn.scope }).run(() => authorizeToolApproval(row.call, row.pending.interactionId, row.evaluation.fingerprint, decision));
                if (result.status === "rejected") {
                    throw wf.ApplicationFailure.nonRetryable(result.reason, "InteractionForbidden");
                }
            }
            catch (error) {
                if (error instanceof wf.ApplicationFailure)
                    throw error;
                throw wf.ApplicationFailure.nonRetryable(wf.isCancellation(error) ? "The interaction no longer waits for this response." : "Approval authorization could not be completed.", wf.isCancellation(error) ? "InteractionStale" : "InteractionForbidden");
            }
        }, (row, decision) => {
            if (!applied)
                appendEphemeralContext(turn, response.ephemeralContext);
            applied = true;
            if (row.kind === "budget") {
                if (decision.decision === "approve") {
                    approvedAt = usage;
                    windowIndex++;
                }
                return;
            }
            if (auth !== undefined && decision.decision === "approve" && row.generation === auth.generation &&
                samePrincipal(row.requester, decision.principal)) {
                auth.steeredBy = [];
                delete auth.steeredByUnidentified;
            }
        }, forwardedResponseId);
        if (applied)
            pauseForInteractions();
        return receipt;
    };
    const applyChildInteractionClose = (command) => {
        if (typeof command?.id !== "string")
            return;
        const { admission, id, outcome, reason } = command;
        if (activeChild === undefined || !sameChild(activeChild.binding, admission?.binding) ||
            activeChild.callId !== admission.callId || activeChild.sequence !== admission.sequence ||
            (outcome !== "withdrawn" && outcome !== "expired"))
            return;
        const reject = () => {
            if (reason === "capacity")
                childInteractionError = new Error("The parent session already has 16 open interactions.");
            if (reason === "id-conflict")
                childInteractionError = new Error("The delegated interaction ID is already in use.");
        };
        if (asked?.relayId === id && asked.forwardedAnswer === undefined && asked.relayEnding === undefined) {
            asked.relayEnding = outcome;
            reject();
            return;
        }
        const sign = [...signIns.values()].find((open) => open.relayed && open.attemptId === id);
        if (sign !== undefined && sign.callback === undefined && sign.decline === undefined && sign.relayEnding === undefined) {
            sign.relayEnding = outcome;
            reject();
            return;
        }
        if (interactions.closeApproval(id, outcome))
            reject();
    };
    const applyChildResponse = async ({ admission, answer, auth, responseId, ephemeralContext }) => {
        if (activeChild === undefined || !sameChild(activeChild.binding, admission.binding) ||
            activeChild.callId !== admission.callId || activeChild.sequence !== admission.sequence ||
            !samePrincipal(auth, activeChild.auth) || taskOwner(auth) !== taskOwner(activeChild.auth) ||
            running?.cancelledBy !== undefined || (!isBudgetInteraction(answer.interactionId) && hasMessage()) ||
            (ephemeralContext !== undefined && validateEphemeralContext(ephemeralContext)))
            return false;
        const question = asked;
        if (question?.relayId === answer.interactionId && question.relayEnding === undefined &&
            (question.deadline === undefined || question.deadline > Date.now())) {
            if (question.responseId === responseId)
                return true;
            if (question.forwardedAnswer !== undefined)
                return false;
            const option = question.question.options?.find(({ id }) => id === answer.optionId);
            if (answer.optionId === undefined ? !answer.text?.trim() || question.question.allowFreeform === false : option === undefined)
                return false;
            question.forwardedAnswer = { status: "answered", ...(option ? { optionId: option.id } : { text: answer.text }) };
            question.responseId = responseId;
            appendEphemeralContext(running, ephemeralContext);
            return true;
        }
        const sign = [...signIns.values()].find((open) => open.relayed && open.attemptId === answer.interactionId);
        if (sign !== undefined) {
            if (sign.decline === responseId)
                return true;
            if (sign.decline !== undefined || sign.callback !== undefined || sign.ending !== undefined || sign.relayEnding !== undefined ||
                sign.deadline <= Date.now() || (answer.optionId !== "decline" && answer.optionId !== "cancel") ||
                answer.text !== undefined)
                return false;
            sign.decline = responseId;
            appendEphemeralContext(running, ephemeralContext);
            return true;
        }
        if (!answer.interactionId.startsWith(APPROVAL_ID_PREFIX) && !isBudgetInteraction(answer.interactionId))
            return false;
        await recordResponse({ deliveryId: responseId, answers: [answer], auth, ephemeralContext }, responseId);
        return true;
    };
    const requireClientToolRequester = () => {
        const held = running?.approval;
        const requester = held?.identity.current;
        if (held?.transport === undefined || schedule !== undefined || channel !== undefined || !identified(requester)) {
            throw approvalError("Client tool execution is unavailable on this channel or without an identified requester.", "CLIENT_TOOL_UNAVAILABLE");
        }
        return requester;
    };
    const forwardChildInteraction = (kind) => {
        if (activeChild?.live?.interactions)
            return;
        childInteractionError = new Error(`A delegated child cannot ${kind === "question" ? "ask a question" : `request ${kind === "approval" ? "an" : "a"} ${kind}`} on this channel or without an identified requester. Ask the parent session to handle it.`);
        throw childInteractionError;
    };
    const liveDelegation = () => wf.patched("live-delegated-turns") ? {
        interactions: taskTransport !== undefined && channel === undefined && taskSchedule === undefined &&
            identified(taskIdentity?.current),
        ...(wf.patched("use-delegated-session-deadlines") && { sessionDeadlines: true }),
    } : undefined;
    const taskWaitInterrupted = () => steered > 0 || heldSteers.length > 0;
    const taskWaitReady = () => tasks?.ready(taskIdentity) === true || tasks?.working() !== true || taskWaitInterrupted();
    wf.setHandler(wf.defineQuery(TURN_STATE_QUERY), () => {
        if (!running)
            return { status: "idle" };
        const { id: turnId, participants: { caller, steeredBy } } = running;
        const workingTasks = taskIdentity ? tasks?.listedWorking(taskIdentity) ?? [] : [];
        const kinds = new Set(interactions.pending().filter((row) => row.turnId === turnId).map(({ request }) => request.kind));
        const waitingOn = [];
        if (kinds.has("approval") || kinds.has("budget"))
            waitingOn.push("approval");
        if (kinds.has("question") || (asked && asked.answer === undefined && !asked.forwardedAnswer && !asked.relayEnding)) {
            waitingOn.push("question");
        }
        if (kinds.has("sign-in") || [...signIns.values()].some((open) => open.callbackUrl !== undefined && !open.callback && !open.decline && !open.relayEnding)) {
            waitingOn.push("sign_in");
        }
        const paused = waitingOn.length > 0 ||
            (workingTasks.length > 0 && (awaitingTasks || running.taskWaiters > 0) && !taskWaitReady());
        if (workingTasks.length)
            waitingOn.push("tasks");
        return {
            status: paused && !running.modelRunning ? "paused" : "running",
            turnId,
            caller,
            ...(steeredBy.length > 0 && { steeredBy }),
            ...(waitingOn.length > 0 && { waitingOn }),
            ...(workingTasks.length > 0 && { workingTasks }),
        };
    });
    const waitForTask = async () => {
        if (!taskWaitReady())
            await wf.condition(taskWaitReady);
    };
    const waitForTaskTool = async (runtime, identity, timeout) => {
        const started = Date.now();
        let woke = taskWaitReady();
        if (!woke && timeout !== 0) {
            // The older managed-tool histories omitted the timer when no timeout was specified.
            if (timeout === undefined && !wf.patched("task-wait-default-timeout")) {
                await waitForTask();
                woke = true;
            }
            else {
                const ms = Math.min(Math.ceil((timeout ?? 1_800) * 1_000), Number.MAX_SAFE_INTEGER);
                woke = await wf.condition(taskWaitReady, ms);
            }
        }
        const status = !woke ? "timeout" : taskWaitInterrupted() ? "interrupt" : "settled";
        return renderTaskWaitResult(runtime.waitResult(identity, status), Date.now() - started);
    };
    // Background programs keep the exact offering they were admitted under, including its definition frame.
    const programSnapshots = new Map();
    const discardSnapshot = (id) => {
        const pin = programSnapshots.get(id);
        if (pin === undefined)
            dynamicFrames.delete(id);
        else
            pin.discarded = true;
    };
    const pinSnapshots = (ids) => {
        for (const id of ids) {
            const pin = programSnapshots.get(id);
            if (pin === undefined)
                programSnapshots.set(id, { users: 1, discarded: false });
            else
                pin.users++;
        }
        return () => {
            for (const id of ids) {
                const pin = programSnapshots.get(id);
                if (--pin.users !== 0)
                    continue;
                programSnapshots.delete(id);
                if (pin.discarded)
                    dynamicFrames.delete(id);
            }
        };
    };
    const pinToolWork = ({ offering, stepSnapshotId }) => pinSnapshots(new Set([
        ...(offering === undefined ? [] : [offering.snapshotId, offering.definitionSnapshotId ?? offering.snapshotId]),
        ...(stepSnapshotId === undefined ? [] : [stepSnapshotId]),
    ]));
    const steerWork = () => tasks?.programs.steer(beginForeground !== undefined && asked === undefined &&
        signIns.size === 0 && interactions.pending().every(({ interactionId }) => approvalTask(interactionId, true) !== undefined) &&
        !running?.approval?.evaluating);
    let toolStepSequence = 0;
    const endingCalls = new Set();
    const tools = {
        retainToolStep(messages) {
            const id = `tool-step:${++toolStepSequence}`;
            dynamicFrames.set(id, { toolMessages: messages });
            const unpin = pinSnapshots(new Set([id]));
            return { id, release: () => {
                    discardSnapshot(id);
                    unpin();
                } };
        },
        toolChannel() {
            const source = turnIdentity().channel;
            if (source !== undefined && utf8Length(JSON.stringify(source)) > 32 * 1024)
                return null;
            return source;
        },
        pinToolWork,
        serializeSandbox: () => beginForeground !== undefined && (tasks?.programs.size ?? 0) > 0,
        foregroundTasks() {
            if (beginForeground === undefined)
                return;
            if (taskIdentity === undefined)
                beginForeground();
            if (tasks !== undefined && taskIdentity !== undefined)
                return { runtime: tasks, identity: taskIdentity };
        },
        workingTasks: () => tasks?.working() === true,
        async runTaskTool(manifest, request, startTask, programTools, offeredTasks) {
            const targets = offeredTasks?.targets ?? taskCatalog?.targets ?? [];
            const offeredIdentity = offeredTasks?.dynamicModels || offeredTasks?.dynamic ? taskIdentity : undefined;
            const offeredSchedule = taskSchedule;
            const value = request.input;
            if (tasks === undefined || taskIdentity === undefined)
                throw new Error("Managed tasks are unavailable in this turn.");
            if (manifest.workflow === "task-wait") {
                const turn = running;
                turn.taskWaiters++;
                try {
                    return await waitForTaskTool(tasks, taskIdentity, value.timeoutSeconds);
                }
                finally {
                    turn.taskWaiters--;
                }
            }
            if (manifest.workflow === "task-cancel")
                return tasks.cancel(value.taskId, taskIdentity);
            if (manifest.workflow === "program" && manifest.program?.version === 1) {
                if (manifest.program.mode === "execute" && (steered > 0 || heldSteers.length > 0)) {
                    throw new Error("The program was interrupted by a steering message.");
                }
                return await executeProgramTool(manifest.program, value.js, request, {
                    runtime: tasks, identity: taskIdentity, targets, schedule: taskSchedule,
                    ask: (call, question) => tools.ask({ ...call, ...(wf.patched("clean-up-program-prompts") && { program: true }) }, question, true),
                    publish: events.publish,
                    cancelled: () => running?.cancelledBy !== undefined,
                    startTask,
                    liveDelegation,
                    childTurnAuth,
                    programTools,
                    ...((manifest.program.mode === "task"
                        ? request.offering !== undefined && wf.patched("retain-background-program-offering")
                        : beginForeground !== undefined) && { pinToolWork }),
                    ...(request.approval !== undefined && {
                        async callAgent(callId, host) {
                            const target = targets.find(({ name }) => name === host.target);
                            if (target === undefined)
                                throw new Error("This subagent is unavailable.");
                            let started = false;
                            let requested = false;
                            const announce = (input) => {
                                requested = true;
                                events.publish({
                                    type: "call.requested", callId, owner: { callId: request.callId },
                                    capability: { kind: "agent", name: target.name }, ...(input !== undefined && { input: input }),
                                });
                            };
                            try {
                                const clearance = await tools.approve({
                                    ...request, callId, approval: undefined, session: tools.toolSession(),
                                    programAgent: { target: target.name, input: host.input },
                                }, announce);
                                if (tools.cancelled())
                                    throw new Error(CANCELLED_CALL_RESULT);
                                return await tasks.callProgramChild(target, callId, host.input, offeredIdentity ?? taskIdentity, { ...request, input: null }, offeredIdentity === undefined ? taskSchedule : offeredSchedule, (taskId) => {
                                    started = true;
                                    events.publish({ type: "call.started", callId, taskId, ...(clearance.clearedBy && { clearedBy: clearance.clearedBy }) });
                                }, liveDelegation(), childTurnAuth);
                            }
                            catch (error) {
                                if (!started) {
                                    if (!requested)
                                        announce();
                                    settleApprovalFailure(events, callId, error, tools.cancelled());
                                }
                                throw error;
                            }
                        },
                    }),
                });
            }
            const target = targets.find(({ name, exposed }) => exposed && name === manifest.name);
            if (target === undefined)
                throw new Error("This subagent was not offered for the turn.");
            return await tasks.admit(target, request.callId, value, taskIdentity, request, taskSchedule, undefined, startTask, liveDelegation(), childTurnAuth);
        },
        retainToolArtifacts: () => { hasToolArtifacts = true; },
        cancelled: () => running?.cancelledBy !== undefined,
        hasMessage,
        toolSession: () => {
            const held = running?.approval;
            const identity = pinnedIdentity() ?? turnIdentity();
            return {
                turnId, turnSequence: turnEnds.length, auth: identity.current, initiator: identity.initiator,
                ...(held && { steeredBy: held.steeredBy.slice() }),
                ...(held?.steeredByUnidentified && { steeredByUnidentified: true }),
                ...(child !== undefined && { parent: child.parent }),
            };
        },
        async runSubscriptionTool(request) {
            const assertEligible = () => {
                const session = tools.toolSession();
                if (session.parent !== undefined) {
                    throw wf.ApplicationFailure.nonRetryable("Subscription tools are only available in the root session.");
                }
                if (running?.subscriptionSteeredBy !== undefined || session.steeredByUnidentified ||
                    (session.steeredBy?.length ?? 0) > 0) {
                    throw wf.ApplicationFailure.nonRetryable("Subscription tools are unavailable in a steered turn.");
                }
                return session.auth;
            };
            const caller = {
                sessionId: info.workflowId, firstExecutionRunId: info.firstExecutionRunId, auth: assertEligible(),
            };
            if (request.tool === STOP_SUBSCRIPTION_TOOL_NAME) {
                const id = await stopSubscription({
                    value: request.input, ...caller, deadlineAt: Date.now() + DEFAULT_DELIVERY_DEADLINE_MS,
                });
                activeSubscriptions.delete(id);
                pendingSubscriptions.delete(id);
                return { id, status: "stopped" };
            }
            const operationId = wf.uuid4();
            const prepared = await prepareSubscription({ agent: request.agent, value: request.input, ...caller, operationId });
            assertEligible();
            const now = Date.now();
            const active = liveSubscriptions(now);
            const pending = livePendingSubscriptions(now);
            const { agent, channelName, event, input, routeWorkflowId, bindingId, ttlMs } = prepared;
            const sameBinding = (watch) => watch.routeWorkflowId === routeWorkflowId && watch.bindingId === bindingId;
            if (pending.some(sameBinding)) {
                throw wf.ApplicationFailure.nonRetryable("A subscription registration for this route is still pending.");
            }
            const existing = active.find(sameBinding);
            const deadlineAt = now + DEFAULT_DELIVERY_DEADLINE_MS;
            const generation = existing?.generation ?? operationId;
            const watch = { id: existing?.id ?? prepared.watchId, routeWorkflowId, bindingId, generation };
            const intent = {
                ...watch, expiresAt: now + ttlMs, deadlineAt,
                ...(existing === undefined
                    ? { createRoute: { agent, channelName, event, input } }
                    : { previousExpiresAt: existing.expiresAt }),
            };
            if (existing === undefined) {
                const reserved = [...active, ...pending, intent].map((record) => ({
                    ...record, expiresAt: Number.MAX_SAFE_INTEGER,
                    deadlineAt: Number.MAX_SAFE_INTEGER, previousExpiresAt: Number.MAX_SAFE_INTEGER,
                }));
                if (reserved.length > SESSION_MAX_ACTIVE_SUBSCRIPTIONS ||
                    utf8Length(JSON.stringify(reserved)) > SESSION_MAX_ACTIVE_SUBSCRIPTION_BYTES) {
                    throw wf.ApplicationFailure.nonRetryable("The session has reached its subscription capacity.", SUBSCRIPTION_CAPACITY_ERROR);
                }
            }
            activeSubscriptions.delete(watch.id);
            pendingSubscriptions.set(watch.id, intent);
            try {
                const result = await commitSubscription({
                    prepared, ...caller, operationId, generation, expectedGeneration: existing?.generation,
                    deadlineAt, taskQueue: info.taskQueue,
                });
                const pending = pendingSubscriptions.delete(watch.id);
                const output = { id: result.id, source: channelName, event, input };
                if (!pending || result.status === "stopped")
                    return { ...output, status: "stopped" };
                activeSubscriptions.set(watch.id, { ...watch, expiresAt: result.expiresAt });
                return { ...output, status: "active", expiresAt: new Date(result.expiresAt).toISOString() };
            }
            catch (error) {
                const failure = error instanceof wf.ActivityFailure ? error.cause : error;
                if (failure instanceof wf.ApplicationFailure && failure.type === SUBSCRIPTION_REGISTRATION_REJECTED) {
                    if (pendingSubscriptions.delete(watch.id) && existing !== undefined && existing.expiresAt > Date.now()) {
                        activeSubscriptions.set(watch.id, existing);
                    }
                }
                throw error;
            }
        },
        protocolTurnId: () => running?.id ?? turnId,
        async approve(call, requested, programTaskId) {
            const turn = running;
            const held = turn?.approval;
            if (turn === undefined || held === undefined)
                throw approvalError("Approval is unavailable for this turn.", APPROVAL_UNAVAILABLE);
            if (activeChild !== undefined && held.parentSteeringGeneration !== undefined) {
                const { binding, callId, sequence } = activeChild;
                const after = held.parentSteeringGeneration;
                const parent = await readParentSteering({ binding, callId, sequence }, after);
                // Parallel gates can finish their lookups out of order. Apply a newer snapshot only once.
                if (parent.generation > held.parentSteeringGeneration) {
                    for (const auth of parent.steeredBy) {
                        recordSteering(held, auth);
                        turn.participants.join(auth);
                    }
                    if (parent.steeredByUnidentified)
                        recordSteering(held, null);
                    held.parentSteeringGeneration = parent.generation;
                }
                call = { ...call, session: tools.toolSession() };
            }
            const { memory, pending } = interactions.memoryFor(approvalMemoryKey(call));
            const { messageEpoch, generation } = held;
            held.evaluating++;
            let result;
            try {
                result = await evaluateToolApproval(call, memory, pending);
            }
            finally {
                held.evaluating--;
            }
            requested(result.input, call.projectStartLabel ? result.startLabel : undefined);
            if (result.status === "denied")
                throw approvalError(result.reason ?? "Tool execution was denied.");
            if (call.clientTool && held.messageEpoch !== messageEpoch) {
                throw new Error("The client tool was withdrawn by a newer message.");
            }
            const input = call.clientTool ? { input: result.input } : {};
            const approval = { fingerprint: result.fingerprint };
            if (result.status !== "user-approval") {
                return { approval, ...input, ...(result.status === "approved" && { clearedBy: { policy: "approval" } }) };
            }
            if (child !== undefined)
                forwardChildInteraction("approval");
            const requester = held.identity.current;
            if (held.transport === undefined || schedule !== undefined || channel !== undefined || !identified(requester)) {
                throw approvalError("Approval is unavailable for this call on this channel or without an identified requester.", APPROVAL_UNAVAILABLE);
            }
            while (asked !== undefined && held.messageEpoch === messageEpoch) {
                await wf.condition(() => asked === undefined || held.messageEpoch !== messageEpoch);
                if (!serializePromptClaims())
                    break;
            }
            if (held.messageEpoch !== messageEpoch)
                throw approvalError("Tool approval was withdrawn by a newer message.");
            if (turn.cancelledBy !== undefined)
                throw new Error(CANCELLED_CALL_RESULT);
            const interactionId = `${APPROVAL_ID_PREFIX}${info.runId}_${wf.uuid4()}`;
            const configuredTimeout = result.timeoutMs !== undefined ? result.timeoutMs : turn.approvalTimeoutMs;
            const expiresAt = configuredTimeout === null ? undefined : Date.now() + (configuredTimeout ?? APPROVAL_TIMEOUT_MS);
            const row = interactions.open({
                id: interactionId, call, evaluation: result, requester,
                generation: held.unreadSteering?.size ? -1 : generation, turnId: turn.id,
                ...(expiresAt !== undefined && { expiresAt }),
                ...(programTaskId !== undefined && child === undefined && beginForeground !== undefined &&
                    wf.patched("preserve-code-mode-approval-on-steer") && { programTaskId }),
            });
            pauseForInteractions();
            try {
                if (child !== undefined)
                    await openChildInteraction(row.pending);
                if (!(await waitWithExpiry(() => row.resolution !== undefined, configuredTimeout, expiresAt, child !== undefined && wf.patched("bound-child-interaction-deadline")))) {
                    interactions.settle(row, "expired");
                }
            }
            catch (error) {
                interactions.settle(row, "interrupted");
                throw error;
            }
            finally {
                if (child !== undefined)
                    closeChildInteraction(interactionId, row.resolution?.outcome ?? "failed", row.resolution?.responseId);
            }
            const ending = row.resolution;
            if (ending.outcome !== "accepted") {
                const note = ending.decision?.note;
                throw approvalError(ending.outcome === "expired" ? "Tool approval expired before anyone responded."
                    : ending.outcome === "withdrawn" ? "Tool approval was withdrawn by a newer message."
                        : ending.outcome === "interrupted" ? CANCELLED_CALL_RESULT
                            : note ? `Tool execution was denied. The responder said ${JSON.stringify(note)}.` : "Tool execution was denied.");
            }
            if (turn.cancelledBy !== undefined)
                throw new Error(CANCELLED_CALL_RESULT);
            const rechecked = await evaluateToolApproval({ ...call, session: tools.toolSession() }, {}, [], true);
            if (rechecked.status === "denied")
                throw approvalError(rechecked.reason ?? "Tool execution was denied.");
            if (rechecked.fingerprint !== result.fingerprint)
                throw approvalError("The validated tool input changed after approval.");
            if (turn.cancelledBy !== undefined)
                throw new Error(CANCELLED_CALL_RESULT);
            if (call.clientTool && held.messageEpoch !== messageEpoch) {
                throw new Error("The client tool was withdrawn by a newer message.");
            }
            return { ...input, approval: { ...approval, responder: ending.decision.response.principal }, clearedBy: { interactionId } };
        },
        requireClientToolRequester,
        reserveClientTool: (value, schema) => interactions.reserveClient(value, schema),
        async clientResult(call, input, outputSchema, started) {
            const requester = requireClientToolRequester();
            const turn = running;
            const held = turn.approval;
            const epoch = held.messageEpoch;
            while (asked?.exclusive) {
                await wf.condition(() => !asked?.exclusive || held.messageEpoch !== epoch);
                if (held.messageEpoch !== epoch)
                    throw new Error("The client tool was withdrawn by a newer message.");
                if (!serializePromptClaims())
                    break;
            }
            if (turn.cancelledBy !== undefined)
                throw new Error(CANCELLED_CALL_RESULT);
            const interactionId = `client_tool_${info.runId}_${wf.uuid4()}`;
            const expiresAt = Date.now() + CLIENT_TOOL_TIMEOUT_MS;
            const row = interactions.openClient({ interactionId, turnId: turn.id, call, input, outputSchema, requester, expiresAt }, started);
            pauseForInteractions();
            try {
                if (!(await wf.condition(() => row.resolution !== undefined, CLIENT_TOOL_TIMEOUT_MS)))
                    interactions.settle(row, "expired");
            }
            catch (error) {
                interactions.settle(row, "interrupted");
                throw error;
            }
            if (turn.cancelledBy !== undefined)
                throw new Error(CANCELLED_CALL_RESULT);
            if (row.result?.error !== undefined)
                throw new Error(row.result.error);
            if (row.result !== undefined)
                return row.result.output;
            throw new Error(row.resolution?.outcome === "expired" ? "The client tool result expired."
                : "The client tool request was withdrawn.");
        },
        async callConnection(call, run, signInContext) {
            const identity = pinnedIdentity();
            const caller = { turnId, auth: identity === undefined ? channel?.auth ?? sender : identity.current };
            const accepted = new Set();
            let waited;
            while (true) {
                const { open, completed } = waited ?? {};
                waited = undefined;
                const result = await run({ ...caller, ...(completed !== undefined && { completed: [completed] }) }).catch((error) => {
                    if (open !== undefined) {
                        if (!wf.isCancellation(error))
                            endSignIn(open, "failed", rootMessage(error));
                        else if (open.program)
                            endSignIn(open, "withdrawn", "program-ended");
                    }
                    throw error;
                });
                if (open !== undefined) {
                    const outcome = result.signedIn?.find((candidate) => candidate.attemptId === open.attemptId);
                    if (outcome?.ok) {
                        endSignIn(open, "accepted");
                        accepted.add(open.name);
                        if (stepIdentity !== undefined && pinnedIdentity() === undefined)
                            stepIdentity = { ...stepIdentity, current: caller.auth };
                    }
                    else if (outcome?.reason === SIGN_IN_DECLINED) {
                        endSignIn(open, "declined", SIGN_IN_DECLINED);
                    }
                    else {
                        endSignIn(open, "failed", outcome?.reason ?? outcome?.message ?? "The call did not use the sign-in.");
                    }
                }
                if (result.signIn === undefined) {
                    if (result.error !== undefined)
                        throw new Error(result.error);
                    return result.output;
                }
                if (child !== undefined)
                    forwardChildInteraction("sign-in");
                const name = result.signIn;
                if (schedule !== undefined) {
                    throw new Error(`"${name}" needs a sign-in, and a scheduled session has no person who can sign in. The creator of the schedule can sign in to ${name} in a conversation of their own.`);
                }
                if (accepted.has(name)) {
                    throw new Error(`Authorization for "${name}" failed: the service rejected the token immediately after authorization.`);
                }
                if (refused.has(name))
                    throw refusal(name);
                const other = signIns.get(name);
                if (other === undefined) {
                    waited = await signIn(call, name, caller, undefined, signInContext);
                    continue;
                }
                if (call.program || other.program) {
                    await wf.condition(() => other.ending !== undefined || hasMessage(), SIGN_IN_TIMEOUT_MS);
                }
                else
                    await wf.condition(() => other.ending !== undefined);
                if (other.ending !== "accepted")
                    throw refusal(name);
                accepted.add(name);
            }
        },
        stateSnapshot: snapshotState,
        commitState,
        runStateActivity,
        async runInlineStep(call, caller, run) {
            const accepted = new Set();
            let result = await run();
            while (result.error === undefined && result.inlineAuth?.request !== undefined) {
                if (child !== undefined)
                    forwardChildInteraction("sign-in");
                const request = result.inlineAuth.request;
                const key = `inline:${request.name}`;
                if (schedule !== undefined)
                    throw new Error("This tool needs a sign-in, and a scheduled session has no person who can sign in.");
                if (accepted.has(key))
                    throw new Error("The tool's provider rejected the token immediately after authorization.");
                if (refused.has(key) || hasMessage())
                    throw refusal(call.tool, key);
                const other = signIns.get(key);
                if (other !== undefined || acceptedInline.has(key)) {
                    if (other !== undefined) {
                        if (call.program || other.program) {
                            await wf.condition(() => other.ending !== undefined || hasMessage(), SIGN_IN_TIMEOUT_MS);
                        }
                        else
                            await wf.condition(() => other.ending !== undefined || hasMessage());
                        if (other.ending !== "accepted")
                            throw refusal(call.tool, key);
                    }
                    accepted.add(key);
                    result = await run();
                    continue;
                }
                const { open, completed } = await signIn(call, request.name, caller, {
                    key,
                    async start({ attemptId, nonce }) {
                        const started = await run({ type: "start", request, attemptId, nonce });
                        if (started.error !== undefined)
                            throw new Error(started.error);
                        if (started.inlineAuth?.started === undefined)
                            throw new Error("The tool did not start the recorded authorization.");
                        return started.inlineAuth.started;
                    },
                });
                try {
                    result = await run({ type: "resume", request, completed });
                }
                catch (error) {
                    if (wf.isCancellation(error)) {
                        endSignIn(open, "withdrawn", open.program ? "program-ended" : "cancelled");
                        throw error;
                    }
                    const message = "The tool's authorization could not be confirmed. Ask for the tool again to start a new sign-in.";
                    endSignIn(open, "failed", message);
                    throw new Error(message);
                }
                const outcome = result.inlineAuth?.signedIn;
                if (outcome?.ok && outcome.attemptId === open.attemptId) {
                    endSignIn(open, "accepted");
                    accepted.add(key);
                    if (stepIdentity !== undefined)
                        stepIdentity = { ...stepIdentity, current: caller.auth };
                }
                else {
                    endSignIn(open, outcome?.reason === SIGN_IN_DECLINED ? "declined" : "failed", outcome?.reason ?? result.error ?? "The tool did not use the callback.");
                    throw new Error(result.error ?? "The tool's authorization could not be confirmed.");
                }
            }
            if (result.error !== undefined)
                throw new Error(result.error);
            if (result.endsTurn === true)
                endingCalls.add(call.callId);
            return result;
        },
        async ask({ program, ...call }, question, exclusive) {
            if (child !== undefined)
                forwardChildInteraction("question");
            if (schedule !== undefined)
                return { status: "unavailable" };
            if (exclusive) {
                if (!promptFree())
                    throw new Error("Another question or sign-in already waits for an answer.");
                if (interactions.pending().length > 0)
                    throw new Error("Another interaction already waits for an answer.");
            }
            else if (serializePromptClaims()) {
                while (!promptFree() && !hasMessage())
                    await wf.condition(() => promptFree() || hasMessage());
            }
            else {
                await wf.condition(() => promptFree() || hasMessage());
            }
            if (hasMessage())
                return { status: "cancelled" };
            const open = { ...call, question, ...(exclusive && { exclusive: true }) };
            asked = open;
            if (child !== undefined) {
                const interactionId = open.relayId = wf.uuid4();
                const configuredTimeout = running?.approvalTimeoutMs;
                const expiresAt = configuredTimeout === null ? undefined : Date.now() + (configuredTimeout ?? APPROVAL_TIMEOUT_MS);
                open.deadline = expiresAt;
                try {
                    await openChildInteraction({
                        interactionId, subject: { callId: call.callId }, input: null, toolName: call.tool,
                        ...(expiresAt !== undefined && { expiresAt }), turnId: running.id, request: { kind: "question", ...question },
                    });
                    const resolved = await waitWithExpiry(() => open.forwardedAnswer !== undefined || open.relayEnding !== undefined || hasMessage(), configuredTimeout, expiresAt, wf.patched("bound-child-interaction-deadline"));
                    closeChildInteraction(interactionId, open.forwardedAnswer ? "accepted" : open.relayEnding ?? (resolved ? "withdrawn" : "expired"), open.responseId);
                    return open.forwardedAnswer ?? { status: "cancelled" };
                }
                catch (error) {
                    closeChildInteraction(interactionId, "interrupted");
                    throw error;
                }
                finally {
                    asked = undefined;
                }
            }
            const questionId = open.interactionId ?? call.callId;
            events.publish({ type: "question.asked", ...call, question });
            settle({ type: "question", ...call, question });
            try {
                await finishDelivery();
                await wf.condition(() => open.answer !== undefined || hasMessage());
            }
            catch (error) {
                if (asked === open && running?.cancelledBy === undefined && (program || exclusive || open.interactionId !== undefined)) {
                    asked = undefined;
                    if (program || open.interactionId !== undefined) {
                        events.publish({ type: "interaction.settled", interactionId: questionId, outcome: "withdrawn" });
                    }
                    startDelivery();
                }
                throw error;
            }
            asked = undefined;
            const { answer } = open;
            if ((program || open.interactionId !== undefined) && answer === undefined) {
                events.publish({
                    type: "interaction.settled",
                    interactionId: questionId,
                    outcome: "withdrawn",
                    ...(open.interactionId !== undefined && { reason: "superseded-by-message" }),
                });
            }
            if (open.typed !== undefined) {
                events.publish({ type: "message.user", text: open.typed.text, id: open.typed.id, answers: questionId });
            }
            const option = question.options?.find((candidate) => candidate.id === answer || candidate.label === answer);
            const chosen = option ? { optionId: option.id } : { text: answer };
            if (answer !== undefined && open.answerId !== undefined) {
                events.publish({ type: "message.user", text: option?.label ?? answer, id: open.answerId, answers: questionId });
            }
            if (answer !== undefined && open.interactionId !== undefined) {
                const response = option ? { optionId: option.id } : { text: answer };
                events.publish({
                    type: "interaction.settled",
                    interactionId: questionId,
                    outcome: "accepted",
                    response,
                });
            }
            if (answer !== undefined && open.from !== undefined) {
                await receive(open.from, { answers: [{ interactionId: questionId, ...chosen }] });
            }
            if (answer !== undefined && stepIdentity !== undefined && pinnedIdentity() === undefined) {
                const current = open.from !== undefined ? open.from.auth ?? null :
                    open.typed !== undefined ? open.typed.auth ?? null : stepIdentity.current;
                stepIdentity = turnIdentity(current);
            }
            startDelivery();
            return answer === undefined ? { status: "cancelled" } : { status: "answered", ...chosen };
        },
    };
    const mergeProviderOptions = (base, extra) => {
        if (extra === undefined)
            return base;
        const merged = { ...base };
        for (const [key, value] of Object.entries(extra)) {
            merged[key] = { ...merged[key], ...value };
        }
        return merged;
    };
    const toolDeclarationsWithoutExecute = (tools) => Object.fromEntries(Object.entries(tools).map(([name, def]) => {
        const { execute: _execute, ...rest } = def;
        return [name, rest];
    }));
    const compactionProfileOf = (manifest) => JSON.stringify([manifest.model, manifest.modelProfile]);
    const condense = async (agent, conversation, state, limits, overhead, during, turnCall, options) => {
        const condensed = (list, stage) => ({
            messages: retainToolMedia(conversation, list, tracksMediaReferences() ? 8 : undefined),
            stage,
        });
        // A memory slot can keep what the summary will lose. A capture that fails stops the compaction, as in eve.
        if (agent.memory?.some((slot) => slot.capture.includes("compaction.requested"))) {
            await captureMemory({
                agent: input.agent,
                phase: "compaction.requested",
                turn: during.turn,
                sequence: during.sequence,
                input: during.input,
                messages: conversation,
                compaction: { modelId: agent.compaction?.model ?? agent.model, usageInputTokens: state.inputTokens ?? null },
                step: during.step,
            });
        }
        const strategy = agent.compaction?.strategy ?? "auto";
        const nativeProfile = nativeCompactionProfileOf(agent.modelProfile?.nativeCompaction);
        if (strategy === "native" && agent.compaction?.model !== undefined) {
            throw new Error('compaction.strategy "native" cannot be combined with compaction.model.');
        }
        if (strategy === "native" && nativeProfile === undefined) {
            throw new Error(`Model "${agent.model}" does not support native compaction.`);
        }
        const tryNative = strategy === "native" ||
            (strategy === "auto" && agent.compaction?.model === undefined && nativeProfile !== undefined);
        if (tryNative && nativeProfile !== undefined && turnCall !== undefined) {
            try {
                const abort = new AbortController();
                const compacted = await nativeProfile.compact({
                    history: conversation,
                    requested: !options?.overflow,
                    overflow: options?.overflow === true,
                    tokens: inputTokenCount(conversation, state, overhead),
                    fixedTokens: overhead,
                    session: { id: wf.workflowInfo().workflowId },
                    model: {
                        provider: agent.modelProfile?.gateway ? "gateway" : (agent.modelProfile?.provider ?? "unknown"),
                        modelId: agent.model,
                        ...(agent.compaction?.contextWindow !== undefined && {
                            contextWindowTokens: agent.compaction.contextWindow,
                        }),
                        ...(agent.maxOutputTokens !== undefined && { maxOutputTokens: agent.maxOutputTokens }),
                    },
                    estimate: (list) => estimateTokens(list),
                    abortSignal: abort.signal,
                    call: async (req) => {
                        const mergedOptions = mergeProviderOptions(turnCall.providerOptions, req.providerOptions);
                        const prepared = prepareModelCompactionRequest(agent.modelProfile, agent.model, {
                            messages: req.messages,
                            providerOptions: mergedOptions,
                        });
                        const requestMessages = req.promptCache === "turn"
                            ? (turnCall.caching.sent(prepared.messages) ?? prepared.messages)
                            : prepared.messages;
                        const declarationTools = req.tools === "turn" ? toolDeclarationsWithoutExecute(turnCall.tools) : undefined;
                        const systemPrompt = typeof turnCall.system === "string" || Array.isArray(turnCall.system)
                            ? turnCall.system
                            : [turnCall.system];
                        const response = await generateText({
                            model: provider.languageModel(agent.model, undefined, undefined, undefined, turnCall.caller),
                            ...(countedRecovery && { maxRetries: 0 }),
                            ...(systemPrompt !== "" && { system: systemPrompt }),
                            messages: requestMessages,
                            ...(declarationTools !== undefined &&
                                Object.keys(declarationTools).length > 0 && { tools: declarationTools }),
                            ...(prepared.providerOptions !== undefined && { providerOptions: prepared.providerOptions }),
                            ...(agent.reasoning !== undefined && { reasoning: agent.reasoning }),
                        });
                        return {
                            messages: response.response.messages,
                            text: response.text,
                            finishReason: response.finishReason,
                        };
                    },
                }, options?.thresholdShare ?? agent.compaction?.threshold ?? DEFAULT_COMPACTION_THRESHOLD);
                if (compacted !== undefined)
                    return condensed([...compacted], "native");
                if (strategy === "native") {
                    throw new Error("Native compaction found no messages after the existing compaction record to compact.");
                }
            }
            catch (error) {
                if (wf.isCancellation(error) || strategy === "native")
                    throw error;
                wf.log.warn("Native compaction failed, falling back to text compaction", { error: rootMessage(error) });
            }
        }
        const fidelity = wf.patched("preserve-active-turn-compaction");
        const summarize = async ({ system, prompt }) => {
            const summaryReasoning = agent.compaction?.reasoning ??
                (agent.compaction?.model === undefined ? agent.reasoning : undefined);
            const protectedSummary = agent.compaction?.model === undefined && agent.modelCredential !== undefined;
            if (protectedSummary && turnCall?.credentialSnapshot === undefined)
                throw new Error("The summary requires the turn's model credential.");
            const summary = await generateText({
                model: protectedSummary
                    ? modelForStep(agent, turnCall?.caller ?? null, during.turn, turnCall.credentialSnapshot, during.step, !options?.idle && !options?.background, turnCall?.credentialSteered, undefined, undefined, undefined, false)
                    : provider.languageModel(agent.compaction?.model ?? agent.model, undefined, undefined, undefined, turnCall?.caller),
                ...(countedRecovery && { maxRetries: 0 }),
                system,
                messages: [{ role: "user", content: prompt }],
                ...((agent.dynamicDefinitions !== undefined && agent.compaction?.model !== undefined)
                    ? (agent.summaryProviderOptions !== undefined && { providerOptions: agent.summaryProviderOptions })
                    : (agent.providerOptions !== undefined && { providerOptions: agent.providerOptions })),
                ...(summaryReasoning !== undefined && { reasoning: summaryReasoning }),
                ...(agent.compaction?.maxOutputTokens !== undefined && { maxOutputTokens: agent.compaction.maxOutputTokens }),
            });
            if (fidelity)
                return { text: summary.text, finishReason: summary.finishReason };
            if (summary.text.trim() === "")
                throw new Error("The model returned an empty summary of the conversation.");
            return summary.text;
        };
        const compactOptions = { idle: options?.idle, legacy: !fidelity, turnStart: during.input[0], overflow: options?.overflow };
        const recordAt = nativeCompactionRecordIndex(agent.modelProfile, conversation);
        let result;
        if (recordAt !== -1 && recordAt + 1 < conversation.length) {
            const kept = conversation.slice(0, recordAt + 1);
            const rest = conversation.slice(recordAt + 1);
            try {
                const summarized = await compactMessages(rest, state, limits, summarize, overhead + estimateTokens(kept), compactOptions);
                result = { messages: [...kept, ...summarized.messages], stage: summarized.stage };
            }
            catch (error) {
                if (!(error instanceof CompactionOverLimitError))
                    throw error;
                result = await compactMessages(conversation, state, limits, summarize, overhead, compactOptions);
            }
        }
        else {
            result = await compactMessages(conversation, state, limits, summarize, overhead, compactOptions);
        }
        return condensed(result.messages, result.stage);
    };
    const dropBackgroundCompaction = () => {
        const dropped = background;
        background = undefined;
        if (dropped?.outcome === undefined)
            dropped?.scope?.cancel();
    };
    const startBackgroundCompaction = (agent, conversation, limits, overhead, during, turnCall) => {
        const scope = new wf.CancellationScope();
        const prefix = [...conversation];
        const started = { prefix, profile: compactionProfileOf(agent), scope };
        background = started;
        started.settled = scope
            .run(() => condense(agent, prefix, compaction, limits, overhead, during, { ...turnCall, tools: { ...turnCall.tools } }, { background: true }))
            .then((outcome) => {
            started.outcome = outcome;
        }, (error) => {
            started.outcome = "failed";
            if (!wf.isCancellation(error)) {
                wf.log.warn("teve could not prepare a compaction in the background", { error: rootMessage(error) });
            }
        });
    };
    const takeBackgroundCompaction = async (prepared, agent, conversation, limits, overhead) => {
        if (!startsWithMessages(conversation, prepared.prefix)) {
            dropBackgroundCompaction();
            return undefined;
        }
        await Promise.race([prepared.settled, wf.CancellationScope.current().cancelRequested]);
        if (background === prepared)
            background = undefined;
        const { outcome } = prepared;
        if (outcome === undefined || outcome === "failed")
            return undefined;
        if (outcome.stage === "native" && prepared.profile !== compactionProfileOf(agent))
            return undefined;
        const joined = [...outcome.messages, ...conversation.slice(prepared.prefix.length)];
        if (conversationTokens(joined, compaction, overhead) > limits.target)
            return undefined;
        return { messages: joined, stage: outcome.stage };
    };
    const compact = async (agent, conversation, limits, overhead, during, turnCall, options) => {
        const changeId = options?.deliveryId ?? wf.uuid4();
        events.publish({
            type: "context.started",
            changeId,
            kind: "compaction",
            inputTokens: inputTokenCount(conversation, compaction, overhead),
        });
        try {
            const result = (background === undefined ? undefined : await takeBackgroundCompaction(background, agent, conversation, limits, overhead)) ??
                (await condense(agent, conversation, compaction, limits, overhead, during, turnCall, options));
            if (options?.overflow && result.messages.length === conversation.length && startsWithMessages(result.messages, conversation)) {
                throw new Error("Compaction left the overflowing conversation unchanged.");
            }
            if (options?.deliveryId !== undefined && conversation.length === 0)
                throw new Error("The conversation was cleared.");
            compaction = afterCompaction(compaction, result.stage);
            events.publish({
                type: "context.settled",
                changeId,
                kind: "compaction",
                outcome: "completed",
                stage: result.stage,
                contextTokens: conversationTokens(result.messages, compaction, overhead),
            });
            return result.messages;
        }
        catch (error) {
            events.publish({
                type: "context.settled",
                changeId,
                kind: "compaction",
                ...(wf.isCancellation(error) ? { outcome: "cancelled" } : { outcome: "failed", message: rootMessage(error) }),
            });
            throw error;
        }
    };
    const nextMessage = async () => {
        if (hasToolArtifacts && (!hasQueued() || wf.patched("t8-renew-artifacts-between-queued-turns"))) {
            await leaseToolArtifacts(msToNumber(sessionTimeout), "extend").catch((error) => {
                if (wf.isCancellation(error))
                    throw error;
                wf.log.warn("teve could not renew the session's tool artifact lease", { error: rootMessage(error) });
            });
        }
        if (warm !== undefined)
            return await nextMessageWarm(warm);
        const idleTimeoutMs = sandbox.record.running?.idleTimeoutMs;
        const timeoutMs = msToNumber(sessionTimeout);
        if (idleTimeoutMs === undefined || idleTimeoutMs >= timeoutMs)
            return await wf.condition(hasQueued, sessionTimeout);
        const idleSince = Date.now();
        if (hasQueued() || (idleTimeoutMs > 0 && (await wf.condition(hasQueued, idleTimeoutMs))))
            return true;
        // A message that arrives now waits for the stop, so the next turn never resumes a sandbox that is stopping.
        await stopIdleSandbox({
            agent: input.agent,
            sandboxSession: sandbox.session,
            session: sandbox.record.session,
        }).catch((error) => {
            if (wf.isCancellation(error))
                throw error;
            wf.log.warn("teve could not stop the idle session's sandbox", { error: rootMessage(error) });
        });
        delete sandbox.record.running;
        return await wf.condition(hasQueued, Math.max(1, timeoutMs - (Date.now() - idleSince)));
    };
    const withTaskTools = (agent) => agent.tasks !== undefined && taskIdentity === undefined
        ? { ...agent, tools: agent.tools.filter((manifest) => !isManagedTaskTool(manifest)) }
        : agent;
    const modelCall = (agent, ref, outputSchema, extraSystemNote, textOnly = false) => {
        const caching = promptCaching(agent.modelProfile);
        // The recorded loadAgent result selects structured output on replay, so this path needs no additional
        // patch marker.
        const fromProvider = outputSchema !== undefined && agent.structuredOutput === "provider";
        const replies = outputSchema !== undefined && !fromProvider;
        return {
            caching,
            fromProvider,
            replies,
            system: caching.system(agent.systemBlocks ?? agent.instructions, extraSystemNote),
            tools: caching.tools({
                ...buildTools(agent, events, sandbox, tools, ref, textOnly),
                ...(replies && { [REPLY_TOOL_NAME]: replyTool(outputSchema, tools.workingTasks) }),
            }),
            output: fromProvider ? Output.object({ schema: jsonSchema(outputSchema) }) : undefined,
            providerOptions: caching.providerOptions(agent.providerOptions),
        };
    };
    const endKeepWarm = (kept, reason) => {
        kept.ended = reason;
        cache.publish({ type: "keep-warm.ended", reason, at: Date.now() });
    };
    const keepWarm = async (kept) => {
        const now = Date.now();
        const left = kept.agent.cacheKeepWarm.ttlMs - (now - kept.touched);
        if (left <= 0)
            return endKeepWarm(kept, "expired");
        const call = modelCall(kept.agent, kept.turn, kept.outputSchema);
        const conversation = withoutLastAnswer(messages);
        const prepared = prepareModelCompactionRequest(kept.agent.modelProfile, kept.agent.model, {
            messages: conversation,
            providerOptions: call.providerOptions,
        });
        if (prepared.messages.length === 0)
            return;
        // An activity that starts late would send the request after the entry is gone, so the activity has the
        // rest of the entry's lifetime and no more.
        try {
            const budget = checkSessionUsageLimit(kept.agent);
            if (budget !== undefined && await budget !== undefined)
                return endKeepWarm(kept, "usage-limit");
        }
        catch (error) {
            if (wf.isCancellation(error))
                throw error;
            cache.publish({ type: "keep-warm.failed", message: rootMessage(error), at: Date.now() });
            return endKeepWarm(kept, "failed");
        }
        const unstreamed = activityModels({
            startToCloseTimeout: "2 minutes", scheduleToCloseTimeout: left, retry: { maximumAttempts: 3 }, recovery,
        }, recordUsage);
        let settled = false;
        const scope = new wf.CancellationScope();
        const request = scope
            .run(() => generateText({
            experimental_download: async (requests) => requests.map(() => null),
            model: unstreamed.languageModel(kept.agent.model),
            system: call.system,
            messages: call.caching.sent(prepared.messages) ?? prepared.messages,
            tools: call.tools,
            ...(call.output !== undefined && { output: { ...call.output, parseCompleteOutput: async () => undefined } }),
            providerOptions: keepWarmOptions(prepared.providerOptions),
            maxOutputTokens: KEEP_WARM_MAX_OUTPUT_TOKENS,
            maxRetries: 0,
        }))
            .finally(() => {
            settled = true;
        });
        request.catch(() => undefined);
        await wf.condition(() => settled || hasQueued());
        if (!settled) {
            scope.cancel();
            return;
        }
        try {
            const { usage } = await request;
            const read = usage.inputTokenDetails.cacheReadTokens ?? 0;
            cache.publish({
                type: "keep-warm.sent",
                read,
                written: usage.inputTokenDetails.cacheWriteTokens ?? 0,
                uncached: usage.inputTokenDetails.noCacheTokens ?? 0,
                output: usage.outputTokens ?? 0,
                idleMs: now - kept.since,
                at: now,
            });
            // Stop warming after a cache miss. Subsequent reads would keep alive an entry created solely by the
            // warming request.
            if (read === 0)
                endKeepWarm(kept, "missed");
            else
                kept.touched = now;
        }
        catch (error) {
            if (wf.isCancellation(error))
                throw error;
            cache.publish({ type: "keep-warm.failed", message: rootMessage(error), at: Date.now() });
            endKeepWarm(kept, "failed");
        }
    };
    const nextMessageWarm = async (kept) => {
        const { intervalMs, maxIdleMs } = kept.agent.cacheKeepWarm;
        const timeoutMs = msToNumber(sessionTimeout);
        const expires = kept.since + timeoutMs;
        while (true) {
            if (hasQueued())
                return true;
            const now = Date.now();
            if (now >= expires)
                return false;
            const idleTimeoutMs = sandbox.record.running?.idleTimeoutMs;
            const stops = idleTimeoutMs === undefined || idleTimeoutMs >= timeoutMs ? undefined : kept.since + idleTimeoutMs;
            if (stops !== undefined && now >= stops) {
                await stopIdleSandbox({
                    agent: input.agent,
                    sandboxSession: sandbox.session,
                    session: sandbox.record.session,
                }).catch((error) => {
                    if (wf.isCancellation(error))
                        throw error;
                    wf.log.warn("teve could not stop the idle session's sandbox", { error: rootMessage(error) });
                });
                delete sandbox.record.running;
                continue;
            }
            const due = warm === kept && kept.ended === undefined ? kept.touched + intervalMs : undefined;
            if (due !== undefined && due > kept.since + maxIdleMs) {
                endKeepWarm(kept, "idle-limit");
                continue;
            }
            if (due !== undefined && now >= due) {
                await keepWarm(kept);
                if ((continueForDynamicBudget || wf.workflowInfo().continueAsNewSuggested) && canContinueAsNew())
                    await continueAsNew();
                continue;
            }
            if (await wf.condition(hasQueued, Math.min(expires, stops ?? expires, due ?? expires) - now))
                return true;
        }
    };
    const boundAddedCarry = () => wf.patched("bound-added-continue-state");
    const carry = (state, includeApprovals = true, memos = dynamicMemos, trimTasks = false) => ({
        agent: input.agent,
        ...(child !== undefined && { child }),
        carried: {
            messages,
            ...(Object.keys(snapshotState()).length > 0 && { sessionState: snapshotState() }),
            inbox: inbox.map((message) => message.text),
            ...carryStream(state, turnEnds, history, eventHistoryBytes, includeApprovals && interactions.carry() !== undefined, includeApprovals && tasks !== undefined),
            ...(hasSandbox ? { sandbox: sandbox.record } : {}),
            ...(channel !== undefined ? { channel } : {}),
            ...(settled.size > 0 ? { settled: [...settled] } : {}),
            ...(withdrawals.size > 0 && { withdrawals: [...withdrawals] }),
            turnEnds,
            ...(emittedData !== undefined && { emittedData }),
            ...(Object.keys(compaction).length > 0 ? { compaction } : {}),
            ...(includeApprovals && usage !== ZERO_USAGE && { budget: {
                    total: usage, approvedAt, windowIndex,
                    ...(child !== undefined && { reportedChildUsage }),
                } }),
            ...(dynamicCompactionProfile !== undefined && { dynamicCompactionProfile }),
            preparedCompaction: carriedCompaction(background, messages),
            initiator: initiator ?? null,
            ...(includeApprovals && interactions.carry() !== undefined && { interactions: interactions.carry() }),
            ...(memos !== undefined && { dynamicMemos: memos }),
            ...carryAnnouncements(),
            ...(tasks !== undefined && { tasks: tasks.carry(trimTasks) }),
            ...carrySubscriptions(),
            ...(child !== undefined && { childSequence }),
            harness: harness ?? null,
            ...(claudeRepliesFrom !== undefined && { claudeRepliesFrom }),
            ...(claude !== undefined
                ? {
                    claude: {
                        id: claude.id,
                        batches: claude.batches,
                        ...(claude.summary !== undefined && { summary: claude.summary }),
                        ...(claude.contextTokens !== undefined && { contextTokens: claude.contextTokens }),
                    },
                }
                : {}),
            ...(warm !== undefined ? { keepWarm: warm } : {}),
            ...(hasToolArtifacts && { hasToolArtifacts: true }),
            ...(hookCursor !== undefined && { hooks: hookCursor }),
        },
    });
    const canContinueAsNew = () => running === undefined && runningHooks === undefined && pendingCompact === undefined &&
        hookContinuation === undefined && hookEndSession === undefined &&
        inbox.every((message) => message.id === undefined) && deferred.length === 0 &&
        (claude?.bytes ?? 0) < claudeLimitBytes && dynamicFrames.size === 0 &&
        (continueForDynamicBudget || background === undefined || background.outcome !== undefined) &&
        !interactions.busy && childInbox.length === 0 && (tasks === undefined || tasks.canCarry(boundAddedCarry())) &&
        (!usesDynamicCarry || pagedDynamicBudgets() || boundAddedCarry() ||
            utf8Length(JSON.stringify(carry(stream.getState(), false))) <= DYNAMIC_CARRY_BYTES);
    const continueAsNew = async () => {
        continuing = true;
        pruneWithdrawals();
        const trimMemos = usesDynamicCarry && pagedDynamicBudgets();
        const trim = (tasks !== undefined || usesDynamicCarry) && boundAddedCarry();
        const memos = trimMemos || trim ? carriedDynamicMemos(dynamicMemos) : dynamicMemos;
        await stream.continueAsNew((state) => [carry(state, true, memos, trim)]);
    };
    // Register handlers after their state is initialized. Update-With-Start can invoke a handler
    // immediately.
    const unfinishedPolicy = HandlerUnfinishedPolicy.ABANDON;
    wf.setHandler(wf.defineUpdate(EMIT_DATA_UPDATE), ({ data }) => {
        emittedData ??= { count: 0, bytes: 0 };
        emittedData.count++;
        emittedData.bytes += utf8Length(JSON.stringify(data));
        publishData([data]);
    }, {
        validator: (request) => {
            if (!acceptingEvents || continuing || hookEndSession !== undefined || child !== undefined ||
                request?.firstExecutionRunId !== info.firstExecutionRunId) {
                throw wf.ApplicationFailure.nonRetryable("The session is not active.", "SessionNotActive");
            }
            if (request.auth !== undefined && !sameSubscriptionCaller(request.auth, initiator ?? null)) {
                throw wf.ApplicationFailure.nonRetryable("Only the session owner can emit data.", "InteractionForbidden");
            }
            const data = sessionData(request.data);
            if (Object.keys(request.data).some((key) => !Object.hasOwn(data, key)))
                throw new Error("Unexpected emitData fields.");
            if ((emittedData?.count ?? 0) >= 64 || (emittedData?.bytes ?? 0) + utf8Length(JSON.stringify(data)) > 128 * 1024) {
                throw new Error("emitData allows up to 64 events and 128 KiB between settled turns.");
            }
        },
    });
    wf.setHandler(wf.defineUpdate(DELIVER_EVENT_UPDATE), (delivery) => {
        if (child !== undefined || delivery?.firstExecutionRunId !== info.firstExecutionRunId) {
            throw wf.ApplicationFailure.nonRetryable("The subscription belongs to a different session lineage.", SUBSCRIPTION_LINEAGE_MISMATCH_ERROR);
        }
        if (!acceptingEvents) {
            throw wf.ApplicationFailure.nonRetryable("The subscribed session is ending.", SUBSCRIPTION_REVOKED_ERROR);
        }
        const now = Date.now();
        if (!Number.isSafeInteger(delivery.deadlineAt) || delivery.deadlineAt <= now ||
            typeof delivery.idempotencyKey !== "string" || !/^[A-Za-z0-9_-]{1,96}$/.test(delivery.idempotencyKey) ||
            typeof delivery.text !== "string" || delivery.text === "") {
            throw wf.ApplicationFailure.nonRetryable("Invalid or expired subscription delivery.", "SUBSCRIPTION_INVALID_DELIVERY");
        }
        pruneSubscriptionReceipts(now);
        if (subscriptionReceipts.has(delivery.idempotencyKey))
            return "duplicate";
        const bytes = subscriptionDeliveryBytes(delivery);
        if (subscriptionQueue.length >= SESSION_QUEUE_MAX_COUNT || subscriptionQueueBytes + bytes > SESSION_QUEUE_MAX_BYTES ||
            subscriptionReceipts.size >= SESSION_RECEIPT_MAX_COUNT) {
            throw wf.ApplicationFailure.retryable("Session subscription queue is full.", SUBSCRIPTION_QUEUE_FULL_ERROR);
        }
        subscriptionReceipts.set(delivery.idempotencyKey, Math.max(now + SESSION_RECEIPT_MIN_TTL_MS, delivery.deadlineAt + 1));
        subscriptionQueue.push(delivery);
        subscriptionQueueBytes += bytes;
        return "delivered";
    });
    wf.setHandler(wf.defineSignal(CHILD_INTERACTION), recordChildInteraction);
    if (child !== undefined) {
        wf.setHandler(wf.defineSignal(CHILD_INTERACTION_CLOSE), applyChildInteractionClose);
    }
    if (child !== undefined)
        wf.setHandler(wf.defineSignal(CHILD_RESPONSE), async (command) => {
            if (!sameChild(child, command?.admission?.binding) || typeof command.answer?.interactionId !== "string" ||
                typeof command.responseId !== "string" || command.responseId.length > 128 ||
                interactions.isResponding(command.responseId))
                return;
            const accepted = await applyChildResponse(command).catch(() => false);
            await notifyParent({
                kind: "acknowledged", admission: command.admission, id: command.answer.interactionId,
                responseId: command.responseId, accepted,
            });
        }, { unfinishedPolicy });
    wf.setHandler(wf.defineUpdate(RESPOND_UPDATE), (response) => recordResponse(response), {
        unfinishedPolicy,
        validator: (response) => {
            if (child !== undefined)
                throw wf.ApplicationFailure.nonRetryable("Respond in the parent session.", "InteractionForbidden");
            interactions.validate(response, Date.now());
        },
    });
    wf.setHandler(wf.defineUpdate(CLAIM_TOOL_UPDATE), (claim) => interactions.claim(claim, Date.now(), running?.id), {
        unfinishedPolicy,
        validator: (claim) => { interactions.validateClaim(claim, Date.now(), running?.id); },
    });
    wf.setHandler(wf.defineUpdate(SUBMIT_TOOL_RESULT_UPDATE), (result) => {
        const receipt = interactions.submitResult(result, Date.now(), running?.id);
        pauseForInteractions();
        return receipt;
    }, {
        unfinishedPolicy,
        validator: (result) => { interactions.validateResult(result, Date.now(), running?.id); },
    });
    const parseDeclarations = (message) => {
        if (!identified(message.auth) || message.channel !== undefined || message.schedule !== undefined ||
            (message.interactionTransport !== "http" && message.interactionTransport !== "direct")) {
            throw wf.ApplicationFailure.nonRetryable("Client tool declarations require an identified HTTP or direct caller.", "InteractionForbidden");
        }
        try {
            return clientToolDeclarations(message.clientTools);
        }
        catch (error) {
            throw wf.ApplicationFailure.nonRetryable(rootMessage(error), "InteractionInvalid");
        }
    };
    const checkDeclarationQueue = () => {
        if ([...inbox, ...deferred].filter((entry) => entry.clientTools !== undefined).length >= 16) {
            throw wf.ApplicationFailure.nonRetryable("Too many messages with client tool declarations are queued.", "InteractionConflict");
        }
    };
    const validSender = (auth) => auth == null ||
        (typeof auth.principalId === "string" && typeof auth.principalType === "string" && typeof auth.authenticator === "string");
    const priorOutcome = (id) => {
        if (withdrawals.size > 0) {
            pruneWithdrawals();
            if (withdrawals.has(id))
                return { type: "cancelled", withdrawn: true };
        }
        return settled.get(id);
    };
    const admitted = (id) => {
        const receipt = { type: "admitted" };
        settled.set(id, receipt);
        for (const oldest of [...settled.keys()].slice(0, -SETTLED_KEPT))
            settled.delete(oldest);
        return receipt;
    };
    wf.setHandler(wf.defineUpdate(REPLY_UPDATE), ({ id, text, auth }) => {
        const earlier = priorOutcome(id);
        if (earlier !== undefined)
            return earlier;
        if (continuing || !acceptingEvents || hookEndSession !== undefined) {
            throw wf.ApplicationFailure.nonRetryable("The session is closing.", "SessionNotActive");
        }
        const reply = { id, text, auth, reply: true, admissionOnly: true };
        const replies = inbox.filter((entry) => entry.reply);
        if (replies.length >= SESSION_QUEUE_MAX_COUNT || utf8Length(JSON.stringify([...replies, reply])) > SESSION_QUEUE_MAX_BYTES) {
            throw wf.ApplicationFailure.nonRetryable("Too many replies are queued.", "InteractionConflict");
        }
        inbox.push(reply);
        return admitted(id);
    }, {
        unfinishedPolicy,
        validator: (reply) => {
            if (child !== undefined)
                throw new Error("Send messages to a delegated session through its parent task.");
            if (typeof reply?.id !== "string" || !reply.id || reply.id.length > 256 || !validSender(reply.auth)) {
                throw new Error("A reply needs a valid delivery ID and sender.");
            }
            if (typeof reply.text !== "string" || !reply.text.trim())
                throw new Error("reply() requires nonempty text.");
        },
    });
    wf.setHandler(wf.defineUpdate(MESSAGE_UPDATE), async (message) => {
        const { id } = message;
        const earlier = priorOutcome(id);
        if (earlier !== undefined)
            return earlier;
        if (message.clientTools !== undefined) {
            checkDeclarationQueue();
            message = { ...message, clientTools: parseDeclarations(message) };
        }
        const wait = () => message.admissionOnly ? admitted(id) : outcomeOf(id);
        const auth = message.channel === undefined ? message.auth : message.channel.auth;
        if (running?.subscriptionEvent !== undefined &&
            !sameSubscriptionCaller(auth ?? null, running.subscriptionEvent.auth)) {
            deferred.push({ ...message, deferredBySubscription: true });
            return await wait();
        }
        const held = running?.approval;
        const forwarded = taskIdentity !== undefined && interactions.hasRelays() &&
            wf.patched("withdraw-forwarded-interaction");
        const relaysOnly = held === undefined && forwarded;
        const pending = held !== undefined || relaysOnly || running?.budgetRequester !== undefined ? interactions.pending() : [];
        const requester = held !== undefined ? samePrincipal(auth, held.identity.current) :
            relaysOnly && samePrincipal(auth, taskIdentity?.current) && matchesTaskCaller(message);
        const budgetPrompt = pending.find(({ request }) => request.kind === "budget");
        const duringApproval = pending.length > 0 || (held?.evaluating ?? 0) > 0;
        if (duringApproval && inbox.length + deferred.length >= 32) {
            throw wf.ApplicationFailure.nonRetryable("The approval turn has too many queued messages.", "InteractionConflict");
        }
        if (duringApproval && !message.admissionOnly &&
            [...inbox, ...deferred].filter((entry) => entry.id !== undefined && !entry.admissionOnly).length >= 4) {
            throw wf.ApplicationFailure.nonRetryable("Use an admission-only send while approval is pending.", "InteractionConflict");
        }
        const handoffMismatch = message.matchSteeringCaller === true &&
            !sameSubscriptionCaller(auth ?? null, currentTurnAuth() ?? null);
        const explicitTurn = handoffMismatch || message.history !== undefined || message.outputSchema !== undefined || message.replyTo !== undefined ||
            message.clientTools !== undefined;
        if (budgetPrompt !== undefined && running !== undefined) {
            const budgetTurn = running;
            const budgetRequester = budgetTurn.budgetRequester ?? taskIdentity?.current;
            const sameChannel = channel !== undefined && message.channel?.name === channel.name;
            const fromRequester = identified(auth) && samePrincipal(auth, budgetRequester) &&
                (channel === undefined || sameChannel);
            if (fromRequester && !explicitTurn && !message.schedule && message.turnPolicy !== "idle" &&
                (message.interactionTransport !== undefined || message.capabilities?.requestInput === true || sameChannel)) {
                const typed = budgetPrompt.request.kind === "budget"
                    ? answerFromText(message.text, { interactionId: budgetPrompt.interactionId, request: budgetPrompt.request })
                    : undefined;
                if (typed?.optionId !== undefined) {
                    budgetTurn.budgetAnswerFrom = message.channel;
                    if (!message.admissionOnly)
                        waiting.push(id);
                    try {
                        await recordResponse({ deliveryId: id, answers: [typed], auth });
                    }
                    catch (error) {
                        const position = waiting.indexOf(id);
                        if (position !== -1)
                            waiting.splice(position, 1);
                        throw error;
                    }
                    return await wait();
                }
            }
            inbox.push(message);
            if (fromRequester && !explicitTurn && !message.schedule && message.turnPolicy !== "idle") {
                (budgetTurn.budgetMessages ??= new Set()).add(message);
            }
            return await wait();
        }
        const first = pending[0];
        const typedApproval = requester && identified(auth) && message.interactionTransport !== undefined &&
            !message.schedule && !explicitTurn && first?.request.kind === "approval"
            ? answerFromText(message.text, { interactionId: first.interactionId, request: { options: APPROVAL_OPTIONS } })
            : undefined;
        const outsideTaskOwner = !matchesTaskCaller(message);
        const typedLocalApproval = outsideTaskOwner && typedApproval?.optionId !== undefined && asked === undefined &&
            first?.interactionId.startsWith(APPROVAL_ID_PREFIX) && wf.patched("typed-local-approval-requester");
        // Other verified senders in the same task scope can steer without owning its tasks or interactions.
        const owner = taskIdentity?.current;
        const collaborator = (held ?? running?.prospectiveApproval)?.delegatedSteering !== undefined &&
            identified(owner) && identified(auth) && !samePrincipal(owner, auth) && sameTaskAuthScope(owner, auth) &&
            asked === undefined && signIns.size === 0;
        if (message.turnPolicy === "idle" || (outsideTaskOwner && !collaborator && !typedLocalApproval) ||
            (taskIdentity !== undefined && JSON.stringify(message.schedule) !== JSON.stringify(taskSchedule))) {
            deferred.push(message);
            return await wait();
        }
        if (!handoffMismatch && message.clientTools === undefined && asked !== undefined && asked.answer === undefined &&
            (!duringApproval || requester)) {
            const typed = answerFromText(message.text, { interactionId: asked.interactionId ?? asked.callId, request: asked.question });
            if (typed !== undefined) {
                Object.assign(asked, { answer: typed.optionId ?? typed.text, typed: message });
                running?.participants.join(auth, "question-answer");
                if (message.channel !== undefined)
                    asked.from = message.channel;
                if (!message.admissionOnly)
                    waiting.push(id);
                return await wait();
            }
        }
        // Only the frozen requester can answer or withdraw an approval by text.
        // An idle or unattended message never counts as a response.
        let forceSteer = false;
        if (duringApproval) {
            if (typedApproval?.optionId && identified(auth)) {
                if (!message.admissionOnly)
                    waiting.push(id);
                try {
                    await recordResponse({ deliveryId: id, answers: [typedApproval], auth });
                }
                catch (error) {
                    const position = waiting.indexOf(id);
                    if (position !== -1)
                        waiting.splice(position, 1);
                    throw error;
                }
                return await wait();
            }
            if (requester && !message.schedule && (message.interactionTransport !== undefined ||
                (forwarded && message.channel === undefined && matchesTaskCaller(message)))) {
                const foregroundApproval = (held?.evaluating ?? 0) > 0 ||
                    pending.some(({ interactionId }) => !detachedApproval(interactionId));
                if (held !== undefined && foregroundApproval)
                    held.messageEpoch += 1;
                forceSteer = !explicitTurn && foregroundApproval;
            }
            else {
                inbox.push(message);
                return await wait();
            }
        }
        const turn = steering;
        const inClaude = claudeTurn?.steers === undefined ? undefined : claudeTurn;
        const ownTurn = (message.turnPolicy === "queue" && !forceSteer) || explicitTurn;
        const queueUnsteered = (entry) => {
            if (running?.subscriptionEvent !== undefined && !sameSubscriptionCaller(auth ?? null, running.subscriptionEvent.auth)) {
                deferred.push({ ...entry, deferredBySubscription: true });
            }
            else {
                inbox.push(entry);
            }
        };
        const joinedKind = forceSteer || (!message.text && !message.files?.length) ? "context" : "message";
        if (turn === undefined && awaitingTasks && !ownTurn) {
            const waitingTurn = running;
            const text = await accept(message);
            if (running !== waitingTurn || running?.cancelledBy !== undefined)
                queueUnsteered({ ...message, text, received: true });
            else {
                steerWork();
                if (forceSteer)
                    withdrawInteractions();
                const steeredMessage = { role: "user", content: userContent([...(message.context ?? []), text], message.files) };
                appendEphemeralContext(waitingTurn, message.ephemeralContext);
                if (waitingTurn !== undefined && waitingTurn.subscriptionSteeredBy === undefined)
                    waitingTurn.subscriptionSteeredBy = auth ?? null;
                waitingTurn?.participants.join(auth, joinedKind);
                recordSteering(waitingTurn?.approval ?? waitingTurn?.prospectiveApproval, auth, steeredMessage);
                if (waitingTurn !== undefined && taskOwner(auth ?? null) !== taskOwner(waitingTurn.modelCaller ?? null)) {
                    waitingTurn.foreignModelSteering = true;
                }
                joinHeldTurn(steeredMessage);
                events.publish({ type: "message.user", text: message.text, id });
                if (!message.admissionOnly)
                    waiting.push(id);
                if (held !== undefined && delivering === undefined)
                    startDelivery([id]);
            }
            return await wait();
        }
        if ((turn === undefined && inClaude === undefined) || ownTurn) {
            inbox.push(message);
            if (requester && duringApproval)
                withdrawInteractions();
            return await wait();
        }
        if (turn === undefined) {
            const text = await accept(message);
            const steers = claudeTurn === inClaude ? inClaude?.steers : undefined;
            if (steers !== undefined) {
                if (running !== undefined && running.subscriptionSteeredBy === undefined)
                    running.subscriptionSteeredBy = auth ?? null;
                steers.waiting.push({ uuid: wf.uuid4(), message, text });
            }
            else
                queueUnsteered({ ...message, text, received: true });
            return await wait();
        }
        const acceptedTurn = running;
        const text = await accept(message);
        if (running !== acceptedTurn && running?.subscriptionEvent !== undefined &&
            !sameSubscriptionCaller(auth ?? null, running.subscriptionEvent.auth)) {
            deferred.push({ ...message, text, received: true, deferredBySubscription: true });
            return await wait();
        }
        steered += 1;
        let detached = false;
        if (running === acceptedTurn || beginForeground === undefined)
            steerWork();
        try {
            const content = userContent([...(message.context ?? []), text], message.files);
            const steeredMessage = { role: "user", content };
            if (running === acceptedTurn) {
                appendEphemeralContext(acceptedTurn, message.ephemeralContext);
                if (acceptedTurn !== undefined && acceptedTurn.subscriptionSteeredBy === undefined)
                    acceptedTurn.subscriptionSteeredBy = auth ?? null;
                recordSteering(acceptedTurn?.approval ?? acceptedTurn?.prospectiveApproval, auth, steeredMessage);
                if (acceptedTurn !== undefined && taskOwner(auth ?? null) !== taskOwner(acceptedTurn.modelCaller ?? null)) {
                    acceptedTurn.foreignModelSteering = true;
                }
            }
            if (stepIdentity !== undefined && pinnedIdentity() === undefined) {
                const current = message.channel === undefined ? message.auth ?? null : message.channel.auth ?? null;
                steeringIdentities.set(steeredMessage, turnIdentity(current));
            }
            const base = segmentStepBase;
            const delivery = turn.steer(steeredMessage, { id });
            if (forceSteer && running === acceptedTurn)
                withdrawInteractions();
            const queueUnread = () => {
                if (awaitingTasks && taskIdentity !== undefined && running === acceptedTurn && running?.cancelledBy === undefined) {
                    acceptedTurn?.participants.join(auth, joinedKind);
                    joinHeldTurn(steeredMessage);
                    events.publish({ type: "message.user", text: message.text, id });
                    if (!message.admissionOnly)
                        waiting.push(id);
                }
                else
                    queueUnsteered({ ...message, text, received: true });
            };
            const read = (outcome) => (outcome.type === "delivered" || outcome.reason === "removed-by-prepare-step") &&
                (acceptedTurn?.cancelledBy === undefined || !wf.patched("requeue-unread-steer-on-cancel"));
            const receipt = message.admissionOnly ? admitted(id) : undefined;
            if (receipt !== undefined) {
                detached = true;
                void delivery.then((outcome) => {
                    steeringIdentities.delete(steeredMessage);
                    if (read(outcome)) {
                        acceptedTurn?.participants.join(auth, joinedKind);
                        acceptedTurn?.joined.push({ step: outcome.type === "delivered" ? base + outcome.stepNumber : -1, message: steeredMessage });
                        events.publish({ type: "message.user", text: message.text, id });
                        if (delivering === undefined)
                            startDelivery([id]);
                    }
                    else
                        queueUnread();
                }).catch(() => undefined).finally(() => { steered -= 1; });
                return receipt;
            }
            const outcome = await delivery;
            steeringIdentities.delete(steeredMessage);
            if (read(outcome)) {
                // A message that a compaction took is in no step's own messages. Step -1 never finishes, so a cancelled turn keeps it.
                const step = outcome.type === "delivered" ? base + outcome.stepNumber : -1;
                acceptedTurn?.participants.join(auth, joinedKind);
                acceptedTurn?.joined.push({ step, message: steeredMessage });
                events.publish({ type: "message.user", text: message.text, id });
                if (!message.admissionOnly)
                    waiting.push(id);
                if (delivering === undefined)
                    startDelivery([id]);
            }
            else
                queueUnread();
        }
        finally {
            if (!detached)
                steered -= 1;
        }
        return await wait();
    }, {
        unfinishedPolicy,
        validator: (message) => {
            if (child !== undefined)
                throw new Error("Send messages to a delegated session through its parent task.");
            if (typeof message?.id !== "string" || message.id === "" || typeof message.text !== "string") {
                throw new Error("A message needs an `id` and a `text`.");
            }
            for (const file of message.files ?? []) {
                if (typeof file?.url !== "string" || !URL.canParse(file.url) || typeof file.mediaType !== "string") {
                    throw new Error("A file of a message needs a `url` that parses and a `mediaType`.");
                }
            }
            const history = message.history;
            const entries = history === undefined ? [] : Array.isArray(history) ? history : [null];
            if (entries.some((entry) => (entry?.role !== "user" && entry?.role !== "assistant") || typeof entry.text !== "string")) {
                throw new Error("The `history` of a message is a list of `{ role, text }`, with the role `user` or `assistant`.");
            }
            if (message.outputSchema !== undefined && (typeof message.outputSchema !== "object" || message.outputSchema === null)) {
                throw new Error("The `outputSchema` of a message is a JSON Schema object.");
            }
            if (!validSender(message.auth)) {
                throw new Error("The `auth` of a message needs a `principalId`, a `principalType`, and an `authenticator`.");
            }
            if (message.clientTools !== undefined) {
                parseDeclarations(message);
                if (!settled.has(message.id))
                    checkDeclarationQueue();
            }
            if (message.ephemeralContext !== undefined) {
                const error = validateEphemeralContext(message.ephemeralContext);
                if (error !== undefined)
                    throw new Error(error);
            }
            const strings = (list) => Array.isArray(list) && list.every((entry) => typeof entry === "string");
            const { replyTo } = message;
            if (replyTo === undefined)
                return;
            const filled = (value) => typeof value === "string" && value !== "";
            if (!filled(replyTo?.agent) || !filled(replyTo.session)) {
                throw new Error("The `replyTo` of a message needs an `agent` and a `session`.");
            }
            if (workflowIdOfSession(replyTo.agent, replyTo.session) === info.workflowId) {
                throw new Error("The `replyTo` of a message names another session, and this is the session that got the message.");
            }
            if (replyTo.context !== undefined && !strings(replyTo.context)) {
                throw new Error("The `context` of a `replyTo` is a list of strings.");
            }
            if (!validSender(replyTo.auth)) {
                throw new Error("The `auth` of a `replyTo` needs a `principalId`, a `principalType`, and an `authenticator`.");
            }
            const text = replyTo.text;
            const texts = text === undefined ? [] : text !== null && typeof text === "object" ? Object.values(text) : [null];
            if (texts.some((entry) => entry !== undefined && typeof entry !== "string")) {
                throw new Error("The `text` of a `replyTo` has a `reply` and an `error`, and each is a string.");
            }
        },
    });
    const waitingSignIn = (attemptId, nonce) => [...signIns.values()].find((open) => open.attemptId === attemptId &&
        open.nonce === nonce &&
        open.callbackUrl !== undefined &&
        open.callback === undefined &&
        open.ending === undefined);
    wf.setHandler(wf.defineUpdate(SIGN_IN_UPDATE), ({ attemptId, nonce, callback }) => {
        const open = waitingSignIn(attemptId, nonce);
        if (open !== undefined)
            open.callback = callback;
    }, {
        validator: (callback) => {
            if (typeof callback?.attemptId !== "string" || typeof callback.nonce !== "string") {
                throw new Error("A sign-in callback needs an `attemptId` and a `nonce`.");
            }
            if (typeof callback.callback?.method !== "string" || typeof callback.callback.params !== "object") {
                throw new Error("A sign-in callback needs a `callback` with a `method` and `params`.");
            }
            const open = waitingSignIn(callback.attemptId, callback.nonce);
            if (open === undefined)
                throw new Error("No sign-in with this ID waits for a callback.");
            if (open.inlineKey !== undefined && callback.name !== open.name) {
                if (callback.name === undefined && !open.nonce.startsWith(INLINE_SIGN_IN_NONCE_PREFIX)) {
                    throw wf.ApplicationFailure.nonRetryable("The pending inline sign-in needs its callback name.", INLINE_SIGN_IN_CALLBACK_NAME_REQUIRED);
                }
                throw new Error("No sign-in with this ID waits for a callback.");
            }
            if (open.relayed && (open.decline !== undefined || open.relayEnding !== undefined || open.deadline <= Date.now() ||
                running?.cancelledBy !== undefined || hasMessage())) {
                throw new Error("The delegated sign-in is no longer pending.");
            }
            if (open.inlineKey !== undefined) {
                if (running?.cancelledBy !== undefined || hasMessage() ||
                    (open.deadline !== undefined && open.deadline <= Date.now())) {
                    throw new Error("The inline sign-in is no longer pending.");
                }
                const { method, params, body } = callback.callback;
                if ((method !== "GET" && method !== "POST") || params === null || Array.isArray(params) ||
                    Object.values(params).some((value) => typeof value !== "string") ||
                    (body !== undefined && typeof body !== "string")) {
                    throw new Error("The inline sign-in callback is invalid.");
                }
                if (utf8Length(JSON.stringify(callback.callback)) > SIGN_IN_CALLBACK_BYTES) {
                    throw new Error("The sign-in callback exceeds its size limit.");
                }
            }
        },
    });
    // An answer has no ID of its own, so the ID of its update names it. A second
    // answer to the same question is another update, and the session refuses it.
    const answerKey = () => `answer:${wf.currentUpdateInfo()?.id}`;
    const channelBudgetResponse = (input) => {
        if (input.channel === undefined || input.channel.name !== channel?.name || !identified(input.channel.auth)) {
            throw wf.ApplicationFailure.nonRetryable("Only the requester can approve more session usage.", "InteractionForbidden");
        }
        return {
            deliveryId: answerKey(), auth: input.channel.auth,
            answers: [{ interactionId: input.callId, optionId: input.answer }],
        };
    };
    wf.setHandler(wf.defineUpdate(ANSWER_UPDATE), async (input) => {
        const { answer, auth, channel: from, id, admissionOnly, ephemeralContext } = input;
        const key = answerKey();
        const earlier = settled.get(key);
        if (earlier !== undefined)
            return earlier;
        if (isBudgetInteraction(input.callId)) {
            const response = channelBudgetResponse(input);
            if (running !== undefined)
                running.budgetAnswerFrom = from;
            waiting.push(key);
            try {
                await recordResponse(response);
            }
            catch (error) {
                const index = waiting.indexOf(key);
                if (index !== -1)
                    waiting.splice(index, 1);
                throw error;
            }
            return await outcomeOf(key);
        }
        running?.participants.join(from === undefined ? auth : from.auth, "question-answer");
        Object.assign(asked, { answer }, from !== undefined && { from }, id !== undefined && { answerId: id });
        appendEphemeralContext(running, ephemeralContext);
        if (admissionOnly)
            return admitted(key);
        waiting.push(key);
        return await outcomeOf(key);
    }, {
        unfinishedPolicy,
        validator: (input) => {
            if (typeof input?.callId !== "string" || typeof input.answer !== "string") {
                throw new Error("An answer needs a `callId` and an `answer`.");
            }
            if (input.ephemeralContext !== undefined) {
                const error = validateEphemeralContext(input.ephemeralContext);
                if (error)
                    throw new Error(error);
            }
            const answerAuth = input.channel !== undefined ? (input.channel.auth ?? null) : (input.auth ?? null);
            if (running?.subscriptionEvent !== undefined &&
                !sameSubscriptionCaller(answerAuth, running.subscriptionEvent.auth)) {
                throw wf.ApplicationFailure.nonRetryable("The question belongs to a different principal.", "InteractionForbidden");
            }
            if (settled.has(answerKey()))
                return;
            if (isBudgetInteraction(input.callId)) {
                interactions.validate(channelBudgetResponse(input), Date.now());
                return;
            }
            if (input.channel !== undefined && !matchesTaskCaller({ channel: input.channel })) {
                throw wf.ApplicationFailure.nonRetryable("The question belongs to a different principal.", "InteractionForbidden");
            }
            const askedId = asked?.interactionId ?? asked?.callId;
            const matchesQuestion = input.callId === askedId || (asked?.interactionId !== undefined && input.callId === asked.callId);
            if (asked === undefined || asked.relayId !== undefined || !matchesQuestion || asked.answer !== undefined) {
                throw new Error("No question with this ID waits for an answer.");
            }
        },
    });
    const runClaudeTool = async (turn, call) => {
        const run = turn.runs.get(call.tool);
        const manifest = turn.tools.get(call.tool);
        if (run === undefined)
            return { text: `This agent has no tool "${call.tool}".`, error: true };
        try {
            const output = await new wf.CancellationScope({ cancellable: true, parent: turn.scope }).run(() => run(call.input, call.callId));
            if (manifest?.outputMode === "views-v1" && isToolResultViews(output)) {
                const shown = output.modelOutput;
                if (shown.type === "content") {
                    return {
                        text: claudeToolText(undefined, shown.value.map((part) => part.type === "text"
                            ? part.text
                            : `${artifactLabel(part)} did not reach you. To see it, call the tool again.`).join("\n")),
                        content: shown.value,
                    };
                }
                return {
                    text: claudeToolText(undefined, shown.type === "json" ? JSON.stringify(shown.value) : shown.value),
                    ...(shown.type === "error-text" && { error: true }),
                };
            }
            return {
                text: claudeToolText(manifest, output),
                ...(manifest?.workflow === "no_reply" && { endsTurn: true }),
            };
        }
        catch (error) {
            if (tools.cancelled())
                return { text: rootMessage(error), error: true, cancelled: true };
            if (wf.isCancellation(error))
                throw error;
            return { text: claudeToolText(undefined, rootMessage(error)), error: true };
        }
    };
    const withSteers = (turn, attempt, outcome) => {
        const steers = turn.steers;
        if (steers === undefined || steers.waiting.length === 0)
            return outcome;
        if (outcome.endsTurn || outcome.cancelled || claudeTurn !== turn || attempt < turn.attempt)
            return outcome;
        const sent = steers.waiting.splice(0);
        for (const steer of sent)
            steers.handed.set(steer.uuid, steer);
        return { ...outcome, steer: sent.map(({ uuid, message, text }) => ({ uuid, prompt: claudeParts(message, text) })) };
    };
    // The activity of a Claude Code turn sends each tool call of the model, and waits for its outcome. A second
    // attempt of the activity can send a call again, and it then gets the outcome of the first.
    wf.setHandler(wf.defineUpdate(CLAUDE_TOOL_UPDATE), async (sent) => {
        const turn = claudeTurn;
        heardFrom(turn, sent.attempt);
        const known = turn.calls.get(sent.callId);
        if (known !== undefined)
            return await known.running;
        const call = { tool: sent.tool, input: sent.input, running: runClaudeTool(turn, sent) };
        turn.calls.set(sent.callId, call);
        call.outcome = await call.running;
        const ids = { toolCallId: sent.callId, toolName: sent.tool };
        messages.push({ role: "assistant", content: [{ type: "tool-call", ...ids, input: sent.input }] }, {
            role: "tool",
            content: [
                {
                    type: "tool-result",
                    ...ids,
                    output: { type: call.outcome.error ? "error-text" : "text", value: call.outcome.text },
                },
            ],
        });
        return withSteers(turn, sent.attempt, call.outcome);
    }, {
        unfinishedPolicy,
        validator: (sent) => {
            if (typeof sent?.callId !== "string" || sent.callId === "" || typeof sent.tool !== "string") {
                throw new Error("A tool call needs a `callId` and a `tool`.");
            }
            if (claudeTurn === undefined || claudeTurn.id !== sent.turn) {
                throw new Error("No Claude Code turn with this ID runs.");
            }
            if (sent.attempt < claudeTurn.attempt)
                throw new Error("A later attempt of the turn's activity runs.");
        },
    });
    const summarizeClaude = async (kept, ref, recent, agent, changeId = wf.uuid4()) => {
        const inputTokens = kept.contextTokens ?? Math.ceil(kept.bytes / 4);
        events.publish({ type: "context.started", changeId, kind: "compaction", inputTokens });
        try {
            const { text, usage: summaryUsage } = await runClaudeCodeTurn({
                agent: input.agent,
                turn: ref,
                claudeSession: kept.id,
                promptId: wf.uuid4(),
                prompt: [{ type: "text", text: HANDOFF_REQUEST }],
                summarize: true,
                ...(agent?.dynamicDefinitions && { recordedManifest: agent }),
            });
            recordUsage(summaryUsage);
            if (text.trim() === "")
                throw new Error("The model returned an empty summary of the conversation.");
            if (pendingCompact?.scope !== undefined && claude !== kept)
                throw new Error("The conversation was cleared.");
            const fresh = (claude = claudeKept(wf.uuid4(), [], text));
            releaseClaudeImages(kept);
            messages.splice(0, messages.length - recent, { role: "user", content: CHECKPOINT_MARKER }, { role: "assistant", content: text });
            pruneAnnouncementsAfterCompaction(messages);
            events.publish({ type: "context.settled", changeId, kind: "compaction", outcome: "completed", stage: "summary-only" });
            return fresh;
        }
        catch (error) {
            events.publish({
                type: "context.settled",
                changeId,
                kind: "compaction",
                ...(wf.isCancellation(error) ? { outcome: "cancelled" } : { outcome: "failed", message: rootMessage(error) }),
            });
            throw error;
        }
    };
    const runInClaudeCode = async (agent, ref, scope, prompt, said, turn, transport) => {
        let kept = (claude ??= claudeKept(wf.uuid4()));
        if (kept.bytes >= claudeLimitBytes) {
            const beforeSummaryUsage = usage;
            kept = await summarizeClaude(kept, ref, said, agent);
            if (usage !== beforeSummaryUsage) {
                const budget = enforceBudget(agent, turn, ref, transport);
                if (budget !== undefined)
                    await budget;
                if (turn.budgetMessages !== undefined) {
                    for (const queued of await takeBudgetMessages(turn)) {
                        messages.push(queued.content);
                        prompt.push(...claudeParts(queued.message, queued.text));
                    }
                }
            }
        }
        if (kept.summary !== undefined &&
            kept.batches.some((batch) => batch.lines.some((line) => (line.type === "user" || line.type === "assistant") && line.uuid !== undefined))) {
            delete kept.summary;
        }
        const first = kept.summary === undefined ? prompt : [{ type: "text", text: `${CHECKPOINT_MARKER}\n${kept.summary}` }, ...prompt];
        const open = {
            id: ref.id,
            attempt: 0,
            scope: new wf.CancellationScope({ cancellable: true, parent: scope }),
            runs: toolRuns(agent, events, sandbox, tools, ref),
            tools: new Map(agent.tools.map((manifest) => [manifest.name, manifest])),
            calls: new Map(),
            ...(wf.patched("claude-steer") && { steers: { waiting: [], handed: new Map(), read: [] } }),
        };
        claudeTurn = open;
        try {
            const reply = await runClaudeCodeTurn({
                agent: input.agent,
                turn: ref,
                claudeSession: kept.id,
                promptId: wf.uuid4(),
                prompt: first,
                ...(agent.dynamicDefinitions && { recordedManifest: agent }),
            });
            // A result of Claude Code named these messages as read. The transcript names each of them too, but for
            // the messages that Claude Code answered together. Those are read as well.
            recordUsage(reply.usage);
            for (const uuid of reply.read ?? []) {
                const steer = open.steers?.handed.get(uuid);
                if (steer !== undefined)
                    readSteer(open, steer);
            }
            return { ...reply, joined: open.steers?.read ?? [] };
        }
        finally {
            claudeTurn = undefined;
            open.scope.cancel();
            // A message that the turn did not read starts the next turn. Its channel's hook has run.
            if (open.steers !== undefined) {
                const unread = [...open.steers.handed.values(), ...open.steers.waiting];
                inbox.unshift(...unread.map(({ message, text }) => ({ ...message, text, received: true })));
            }
        }
    };
    const authorizeTurnStop = (auth) => {
        const held = running?.approval?.identity;
        if (running?.budgetRequester !== undefined && !samePrincipal(running.budgetRequester, auth) &&
            !samePrincipal(initiator, auth)) {
            throw wf.ApplicationFailure.nonRetryable("Only the requester or session owner can stop this turn.", "InteractionForbidden");
        }
        if (held !== undefined && identified(auth) && !samePrincipal(held.current, auth) && !samePrincipal(held.initiator, auth)) {
            throw wf.ApplicationFailure.nonRetryable("Only the requester or session owner can stop this turn.", "InteractionForbidden");
        }
    };
    wf.setHandler(wf.defineUpdate(CANCEL_UPDATE), (cancel) => {
        const id = wf.currentUpdateInfo()?.id ?? wf.uuid4();
        hookContinuation = undefined;
        const turn = running;
        const forThisTurn = turn !== undefined && cancel?.turnId !== null && (cancel?.turnId === undefined || cancel.turnId === turn.id);
        if (forThisTurn && turn.cancelledBy === undefined) {
            authorizeTurnStop(cancel?.auth);
            interactions.closeAll("interrupted");
            turn.cancelledBy = id;
            tasks?.stopWorking("parent turn cancelled");
            turn.scope.cancel();
            return { status: "accepted" };
        }
        events.publish({ type: "cancel.ignored", id });
        return { status: forThisTurn ? "accepted" : "no_active_turn" };
    });
    wf.setHandler(wf.defineUpdate(WITHDRAW_UPDATE), ({ deliveryId, auth }) => {
        pruneWithdrawals();
        const checkOwner = (owner) => {
            if (auth !== undefined && taskOwner(auth) !== owner) {
                throw wf.ApplicationFailure.nonRetryable("Only the sender can withdraw this message.", "InteractionForbidden");
            }
        };
        const earlier = withdrawals.get(deliveryId);
        if (earlier !== undefined) {
            checkOwner(earlier.owner);
            return { status: "withdrawn" };
        }
        const queue = [inbox, deferred].find((entries) => entries.some((entry) => entry.id === deliveryId));
        const position = queue?.findIndex((entry) => entry.id === deliveryId) ?? -1;
        const entry = queue?.[position];
        if (queue === undefined || entry === undefined)
            return { status: "not_queued" };
        const owner = taskOwner(messageCaller(entry));
        checkOwner(owner);
        const receipt = { owner, expiresAt: Date.now() + WITHDRAWAL_TTL_MS };
        if (withdrawals.size >= MAX_WITHDRAWALS ||
            utf8Length(JSON.stringify([...withdrawals, [deliveryId, receipt]])) > MAX_WITHDRAWAL_BYTES) {
            throw wf.ApplicationFailure.nonRetryable("Too many recent withdrawals. The message is still queued.", "InteractionConflict");
        }
        queue.splice(position, 1);
        withdrawals.set(deliveryId, receipt);
        settled.delete(deliveryId);
        if (!entry.admissionOnly)
            outcomes.set(deliveryId, { type: "cancelled", withdrawn: true });
        events.publish({ type: "message.withdrawn", id: deliveryId });
        return { status: "withdrawn" };
    });
    wf.setHandler(wf.defineUpdate(COMPACT_UPDATE), async (options) => {
        const auth = options?.auth ?? null;
        if (child !== undefined || (initiator !== undefined && !sameSubscriptionCaller(initiator, auth))) {
            throw wf.ApplicationFailure.nonRetryable("Only the session owner can compact this conversation.", "InteractionForbidden");
        }
        if (pendingCompact !== undefined || continuing || !acceptingEvents || hookEndSession !== undefined ||
            (running !== undefined && initiator === undefined)) {
            throw wf.ApplicationFailure.nonRetryable("The session cannot accept another compaction now.", "InteractionConflict");
        }
        const id = wf.currentUpdateInfo()?.id ?? wf.uuid4();
        if (utf8Length(JSON.stringify([id, auth])) > SESSION_QUEUE_MAX_BYTES) {
            throw wf.ApplicationFailure.nonRetryable("The compaction request is too large.", "InteractionInvalid");
        }
        const request = { id, auth };
        pendingCompact = request;
        if (options?.admissionOnly)
            return;
        await wf.condition(() => pendingCompact !== request);
        if (request.failure === "session-usage-limit") {
            throw wf.ApplicationFailure.nonRetryable(SESSION_USAGE_LIMIT_REACHED.message, "CompactionFailed", { reason: request.failure });
        }
        if (request.failure !== undefined)
            throw wf.ApplicationFailure.nonRetryable("Session compaction failed.", "CompactionFailed");
    });
    const clearConversation = (id) => {
        if (pendingCompact?.scope !== undefined) {
            pendingCompact.cleared = true;
            pendingCompact.scope.cancel();
        }
        events.publish({ type: "context.started", changeId: id, kind: "clear" });
        tasks?.clear("parent conversation cleared");
        if (tracksMediaReferences())
            releaseMedia([...toolMediaHandles(messages)]);
        releaseClaudeImages(claude);
        messages.splice(0);
        announcedInstructions.clear();
        compaction = {};
        dropBackgroundCompaction();
        claude = undefined;
        claudeRepliesFrom = undefined;
        warm = undefined;
        events.publish({ type: "context.settled", changeId: id, kind: "clear", outcome: "completed" });
    };
    // Clear cancels the running turn. Already queued messages start against the cleared conversation.
    wf.setHandler(wf.defineUpdate(CLEAR_UPDATE), async (clear) => {
        const id = wf.currentUpdateInfo()?.id ?? wf.uuid4();
        hookContinuation = undefined;
        const turn = running;
        if (turn === undefined) {
            clearConversation(id);
            if (releasingMedia !== undefined)
                await releasingMedia;
            if (tasks !== undefined)
                await tasks.finish();
            await runClearHooks([id]);
            return;
        }
        authorizeTurnStop(clear?.auth);
        interactions.closeAll("interrupted");
        turn.clears.push(id);
        if (turn.cancelledBy === undefined) {
            turn.cancelledBy = id;
            tasks?.stopWorking("parent conversation cleared");
            turn.scope.cancel();
        }
        if (!clear?.admissionOnly)
            await wf.condition(() => !turn.clears.includes(id));
    }, {
        unfinishedPolicy,
        validator: (clear) => { authorizeTurnStop(clear?.auth); },
    });
    const installIdleCompaction = (agent, base, mediaBefore) => {
        const headLength = compactionHeadLength(base);
        const activeUserInstructions = turnInstructions(agent);
        const reannounced = pendingUserInstructions(activeUserInstructions, userMessageTexts(base));
        const nextMessages = reannounced.length === 0
            ? base
            : [...base.slice(0, headLength), ...reannounced.map(({ message }) => message), ...base.slice(headLength)];
        messages.splice(0, messages.length, ...nextMessages);
        if (mediaBefore !== undefined) {
            const referenced = toolMediaHandles(messages);
            releaseMedia([...mediaBefore].filter((handle) => !referenced.has(handle)));
        }
    };
    const compactBetweenTurns = async (request) => {
        if (messages.length === 0)
            return;
        const { id, auth } = request;
        const ref = { id, auth, now: Date.now(), ...(channel !== undefined && { channel: channel.name }) };
        const opening = `${id}:opening`;
        const step = `${id}:model:0`;
        const frame = {
            turn: ref, identity: turnIdentity(auth), input: [], messages: messages.slice(), stepNumber: 0,
            ...(Object.keys(snapshotState()).length > 0 && { sessionState: snapshotState() }),
        };
        dynamicFrames.set(opening, { frame, memos: dynamicMemos });
        try {
            const loaded = await runStateActivity((operation) => loadAgent(input.agent, ref, opening, wf.workflowInfo().historySize, undefined, snapshotState(), operation));
            const { stateChange, ...manifest } = loaded;
            commitState(stateChange);
            let agent = manifest;
            const budget = checkSessionUsageLimit(agent);
            if (budget !== undefined && await budget !== undefined) {
                request.failure = "session-usage-limit";
                return;
            }
            if (agent.dynamicDefinitions?.perStep) {
                dynamicFrames.get(opening).recorded = agent;
                dynamicFrames.set(step, { frame, memos: dynamicMemos, steps: [] });
                const revision = agent.dynamicDefinitions.revision;
                const { delta, stateChange: preparedState } = await runStateActivity((operation) => resolveModelStep(input.agent, revision, step, opening, false, snapshotState(), operation));
                commitState(preparedState);
                if (delta !== undefined)
                    agent = applyStepDelta(agent, step, delta);
            }
            if (agent.compaction === undefined || messages.length === 0)
                return;
            if (harness === "claude-code") {
                if (claude !== undefined && claude.bytes > 0)
                    await summarizeClaude(claude, ref, 0, agent, id);
                return;
            }
            if (agent.compaction.strategy === "native" && !canRunNativeCompaction(agent.modelProfile, messages))
                return;
            const overhead = estimateTokens({
                system: agent.instructions,
                tools: agent.tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })),
            });
            const mediaBefore = tracksMediaReferences() ? toolMediaHandles(messages) : undefined;
            const base = await compact(agent, messages, compactionLimits(agent.compaction), overhead, { turn: ref, sequence: turnEnds.length, input: [], step: 0 }, { ...modelCall(withTaskTools(agent), ref, undefined), caller: auth,
                ...(agent.modelCredential && { credentialSnapshot: agent.dynamicDefinitions?.perStep ? step : opening }) }, { idle: true, deliveryId: id });
            warm = undefined;
            installIdleCompaction(agent, base, mediaBefore);
            if (releasingMedia !== undefined)
                await releasingMedia;
        }
        finally {
            discardSnapshot(opening);
            discardSnapshot(step);
        }
    };
    const runCompact = async (request) => {
        const { id } = request;
        events.publish({ type: "compact.delivery", id });
        request.scope = new wf.CancellationScope();
        try {
            await request.scope.run(() => compactBetweenTurns(request));
        }
        catch (error) {
            request.failure = "compaction-failed";
            if (wf.isCancellation(error) && !request.cleared)
                throw error;
        }
        finally {
            events.publish({
                type: "compact.delivery", id, outcome: request.failure === undefined ? "applied" : "failed",
                ...(request.failure === "session-usage-limit" && { reason: request.failure }),
            });
            pendingCompact = undefined;
        }
    };
    try {
        while (true) {
            if (hookEndSession !== undefined) {
                ending = "completed";
                return;
            }
            const received = await nextMessage();
            if (hookEndSession !== undefined) {
                ending = "completed";
                return;
            }
            if (!received && subscriptionQueue.length === 0 && pendingCompact === undefined) {
                ending = "expired";
                return;
            }
            if (releasingMedia !== undefined)
                await releasingMedia;
            if (pendingCompact !== undefined) {
                await runCompact(pendingCompact);
                if ((continueForDynamicBudget || wf.workflowInfo().continueAsNewSuggested) && canContinueAsNew())
                    await continueAsNew();
                continue;
            }
            const admission = childInbox.shift();
            let subscriptionEvent;
            let batch;
            if (admission !== undefined) {
                hookContinuation = undefined;
                activeChild = admission;
                batch = [{
                        text: admission.message, auth: admission.turnAuth === undefined ? admission.auth : admission.turnAuth.requester,
                        schedule: admission.schedule,
                        ...(admission.outputSchema !== undefined && { outputSchema: admission.outputSchema }),
                        ...(admission.files !== undefined && { files: admission.files }),
                        ...(admission.live?.interactions && { interactionTransport: "direct" }),
                    }];
                childInteractionError = undefined;
            }
            else if (inbox.length > 0 || deferred.length > 0) {
                hookContinuation = undefined;
                const separate = inbox.findIndex((message) => message.reply || message.clientTools !== undefined);
                const count = strictBatching ? 1 : separate < 0 ? inbox.length : Math.max(1, separate);
                batch = inbox.length > 0 ? inbox.splice(0, count) : deferred.splice(0, 1);
            }
            else if (subscriptionQueue.length > 0) {
                hookContinuation = undefined;
                subscriptionEvent = subscriptionQueue.shift();
                if (subscriptionEvent === undefined)
                    continue;
                subscriptionQueueBytes -= subscriptionDeliveryBytes(subscriptionEvent);
                schedule = undefined;
                batch = [{
                        text: frameUntrustedSubscriptionMessage(subscriptionEvent),
                        id: subscriptionEvent.idempotencyKey,
                        auth: subscriptionEvent.auth,
                        admissionOnly: true,
                    }];
            }
            else if (hookContinuation !== undefined) {
                batch = [hookContinuation];
                hookContinuation = undefined;
            }
            else {
                continue;
            }
            const directReply = batch[0]?.reply ? batch[0] : undefined;
            const declarationMessage = batch[0]?.clientTools === undefined ? undefined : batch[0];
            const clientDeclarations = declarationMessage?.clientTools;
            const ids = batch.flatMap((message) => (message.id === undefined ? [] : [message.id]));
            turnId = ids[0] ?? wf.uuid4();
            refused.clear();
            acceptedInline.clear();
            const opener = batch[batch.length - 1];
            const participants = new TurnParticipants(opener.hookContinuation && opener.auth === undefined
                ? currentTurnAuth() : messageCaller(opener));
            for (const message of batch.slice(0, -1))
                participants.join(messageCaller(message));
            for (const auth of admission?.turnAuth?.steeredBy ?? [])
                participants.join(auth);
            const turn = {
                participants,
                taskWaiters: 0,
                modelRunning: false,
                id: turnIdOf(turnEnds.length),
                scope: new wf.CancellationScope(),
                joined: [],
                clears: [],
                ...(subscriptionEvent !== undefined && { subscriptionEvent }),
                ...((batch[0]?.deferredBySubscription || batch[0]?.reply) && { deferredCaller: { auth: messageCaller(batch[0]) } }),
            };
            running = turn;
            interactions.resetTurn();
            const said = [];
            const openingParts = [];
            let heard = messages.length;
            const turnStartOffset = streamEnd();
            const batchCallers = [];
            const hookDeliveries = [];
            for (const message of batch) {
                if (message.reply && message.id !== undefined) {
                    schedule = undefined;
                    if (initiator === undefined)
                        initiator = currentTurnAuth();
                    hookDeliveries.push({ id: message.id, text: "", auth: currentTurnAuth(), reply: true });
                    events.publish({ type: "message.reply", id: message.id });
                    continue;
                }
                const text = subscriptionEvent === undefined ? await accept(message) : message.text;
                if (initiator === undefined) {
                    initiator = admission?.turnAuth === undefined
                        ? (message.initiatorAuth ?? currentTurnAuth())
                        : admission.turnAuth.initiator;
                }
                if (batch.length > 1)
                    batchCallers.push(messageCaller(message));
                messages.push(...(message.history ?? []).map((entry) => ({
                    role: entry.role,
                    content: entry.text ?? entry.parts.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n"),
                })));
                messages.push(...(message.context ?? []).map((content) => ({ role: "user", content })));
                messages.push({ role: "user", content: userContent([text], message.files) });
                openingParts.push({ type: "text", text }, ...(message.files ?? []).map(({ url, mediaType, filename }) => ({
                    type: "file", data: url, mediaType, ...(filename !== undefined && { filename }),
                })));
                said.push(...(message.history ?? []).map((entry) => ({
                    type: "text",
                    text: `Earlier in the conversation, the ${entry.role} said:\n${entry.text ?? entry.parts.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n")}`,
                })), ...claudeParts(message, text));
                const deliveryId = message.id ?? `message_${streamEnd()}`;
                hookDeliveries.push({
                    id: deliveryId,
                    text: message.text,
                    auth: message.hookContinuation ? (message.auth ?? null) : messageCaller(message),
                    ...(message.hookSlugs !== undefined && { hookSlugs: message.hookSlugs }),
                });
                events.publish({
                    type: "message.user", text: message.text,
                    ...(message.id !== undefined && { id: message.id }),
                    ...(message.metadata !== undefined && { metadata: message.metadata }),
                });
                if (message.id !== undefined && !message.admissionOnly)
                    waiting.push(message.id);
            }
            if (ids.length > 0)
                startDelivery(ids, directReply ? initiator : undefined);
            const lastMessage = batch.at(-1);
            const budgetTransport = lastMessage?.interactionTransport ?? (lastMessage?.capabilities?.requestInput === true ? "http" : undefined);
            const outputSchema = batch.findLast((message) => message.outputSchema !== undefined)?.outputSchema;
            const asker = batch.findLast((message) => message.replyTo !== undefined && message.id !== undefined);
            let ended;
            let terminalBudgetError;
            const finished = [];
            const finishedSteps = new Set();
            let stopped = false;
            let measured = compaction;
            const sequence = turnEnds.length;
            const turnInput = messages.slice(heard);
            let completed;
            let postTurnCompaction;
            let retainTaskResults = false;
            try {
                await turn.scope.run(async () => {
                    const ref = {
                        id: turnId,
                        auth: currentTurnAuth(),
                        ...(channel !== undefined && { channel: channel.name }),
                        now: Date.now(),
                        ...(schedule !== undefined && { schedule }),
                        ...(child !== undefined && { parent: child.parent }),
                    };
                    const caller = batch.every((message) => taskOwner(messageCaller(message)) === taskOwner(ref.auth)) ? ref.auth : null;
                    turn.modelCaller = caller;
                    if (admission?.turnAuth?.steeredByUnidentified || admission?.turnAuth?.steeredBy.some(auth => taskOwner(auth) !== taskOwner(caller))) {
                        turn.foreignModelSteering = true;
                    }
                    const openingId = `${ref.id}:opening`;
                    dynamicFrames.set(openingId, {
                        frame: { turn: ref, identity: turnIdentity(), input: openingParts, messages: messages.slice(), stepNumber: 0,
                            ...(Object.keys(snapshotState()).length > 0 && { sessionState: snapshotState() }),
                        },
                        memos: dynamicMemos,
                    });
                    const historySize = wf.workflowInfo().historySize;
                    // Temporal does not compare activity inputs on replay. test/replay.test.ts covers histories recorded on e8a05a9.
                    const { stateChange, ...agent } = directReply !== undefined
                        ? await loadAgent(input.agent, "reply")
                        : await runStateActivity((stateOperation) => loadAgent(input.agent, ref, openingId, historySize, child === undefined && clientDeclarations === undefined ? undefined : child ?? true, snapshotState(), stateOperation));
                    commitState(stateChange);
                    const hasProgram = agent.tools.some(({ workflow, program }) => workflow === "program" && program?.version === 1);
                    if (hasProgram && (harness === "claude-code" || agent.harness === "claude-code")) {
                        throw new Error("workflow() requires the native harness.");
                    }
                    if (agent.tasks !== undefined || child !== undefined) {
                        if (harness === "claude-code" || agent.harness === "claude-code") {
                            throw new Error("Managed subagents require the native harness.");
                        }
                    }
                    const beginTasks = (identity = turnIdentity(messageCaller(batch[batch.length - 1]))) => {
                        tasks ??= new TaskRuntime(undefined, info, publishTask, recordUsage);
                        taskIdentity = identity;
                        taskCatalog = agent.tasks;
                        taskSchedule = schedule;
                        taskTransport = child === undefined ? batch.at(-1)?.interactionTransport : undefined;
                        strictBatching = true;
                        retainTaskResults = wf.patched("keep-unread-task-results");
                        tasks.beginTurn(agent.tasks?.historyBytes, retainTaskResults);
                    };
                    if (!directReply && new Set(batchCallers.map(taskOwner)).size <= 1) {
                        if (hasProgram || tasks !== undefined || agent.tasks?.dynamic || agent.tasks?.dynamicModels || agent.tasks?.targets.some(({ exposed }) => exposed))
                            beginTasks();
                        const canDetach = hasProgram || agent.dynamicDefinitions?.perStep || agent.tools.some((tool) => tool.authoredWorkflow || tool.builtinBash || tool.deferredTargets?.some((target) => target.authoredWorkflow));
                        if (canDetach && harness !== "claude-code" && agent.harness !== "claude-code" && wf.patched("background-on-steer")) {
                            beginForeground = () => beginTasks(pinnedIdentity() ?? turnIdentity());
                        }
                    }
                    if (clientDeclarations !== undefined) {
                        warm = undefined;
                        if (agent.harness === "claude-code" || harness === "claude-code") {
                            throw new Error("Client tools require the native harness.");
                        }
                        if (!agent.allowClientTools &&
                            !(declarationMessage?.interactionTransport === "http" && declarationMessage.clientToolsAllowedByChannel)) {
                            throw new Error("Client tool declarations are disabled for this agent and channel.");
                        }
                    }
                    const openingCatalog = withClientTools(agent, clientDeclarations, agent.clientToolCatalog);
                    const descriptor = agent.dynamicDefinitions;
                    const delegatesIdentity = taskIdentity !== undefined && wf.patched("pass-delegated-turn-auth");
                    const approvalState = () => {
                        const identity = taskIdentity ?? dynamicFrames.get(openingId)?.frame?.identity ?? turnIdentity(ref.auth);
                        const held = {
                            identity, transport: batch.at(-1)?.interactionTransport, generation: 0,
                            messageEpoch: 0, evaluating: 0, steeredBy: [],
                            ...(wf.patched("approval-hold-until-steer-read") && { unreadSteering: new Set() }),
                            ...(delegatesIdentity && { delegatedSteering: { senders: [], unidentified: 0 } }),
                        };
                        for (const message of batch.slice(0, -1))
                            recordSteering(held, messageCaller(message));
                        const inherited = admission?.turnAuth;
                        if (inherited !== undefined) {
                            held.parentSteeringGeneration = inherited.generation;
                            for (const auth of inherited.steeredBy)
                                recordSteering(held, auth);
                            if (inherited.steeredByUnidentified)
                                recordSteering(held, null);
                        }
                        return held;
                    };
                    const protect = (manifest) => {
                        turn.approvalTimeoutMs = manifest.approvalTimeoutMs;
                        if (turn.approval !== undefined || !approvalEnabled(manifest))
                            return;
                        turn.approval = turn.prospectiveApproval ?? approvalState();
                        delete turn.prospectiveApproval;
                    };
                    // A step definition can introduce the first gated tool after steering has begun.
                    if ((descriptor?.perStep || delegatesIdentity) && !approvalEnabled(openingCatalog))
                        turn.prospectiveApproval = approvalState();
                    protect(openingCatalog);
                    if (descriptor === undefined && (turn.approval !== undefined || agent.tools.some(({ program }) => program?.tools === true))) {
                        dynamicFrames.get(openingId).offered = agent;
                    }
                    const pagedBudget = descriptor !== undefined && pagedDynamicBudgets();
                    const legacyBudget = descriptor !== undefined && !pagedBudget;
                    let turnBytes = 0;
                    const charge = (value, request) => {
                        const bytes = utf8Length(JSON.stringify(value) ?? "");
                        if (request !== undefined && bytes > DYNAMIC_FRAME_BYTES) {
                            throw new Error(`${request} exceeds the 1024 KiB payload limit.`);
                        }
                        turnBytes += (legacyBudget ? bytes * 2 : bytes) + 4096;
                        if ((descriptor?.historyBytes ?? 0) + turnBytes > DYNAMIC_RUN_BYTES) {
                            continueForDynamicBudget = true;
                            if (legacyBudget)
                                throw new Error("The model step exceeds the dynamic run history budget.");
                        }
                        if (turnBytes > DYNAMIC_TURN_BYTES) {
                            throw new Error("The model step exceeds the dynamic turn history budget.");
                        }
                    };
                    if (descriptor !== undefined) {
                        usesDynamicCarry = true;
                        if (legacyBudget)
                            charge([ref, agent]);
                        if (pagedBudget && (descriptor.historyBytes ?? 0) >= DYNAMIC_RUN_BYTES)
                            continueForDynamicBudget = true;
                        const opening = dynamicFrames.get(openingId);
                        if (opening !== undefined) {
                            opening.recorded = agent;
                            if (!descriptor.perStep && !descriptor.prepare)
                                opening.offered = agent;
                        }
                        if (descriptor.memos !== undefined)
                            dynamicMemos = descriptor.memos;
                    }
                    if (agent.cacheKeepWarm === undefined)
                        warm = undefined;
                    sessionTimeout = child === undefined ? agent.sessionTimeout : Math.min(TASK_IDLE_MS, msToNumber(agent.sessionTimeout));
                    eventHistoryBytes = agent.eventHistoryBytes ?? (child === undefined ? 0 : 128 * 1024);
                    if (agent.sandbox)
                        hasSandbox = true;
                    let projectInstructions;
                    if (agent.hooks !== undefined && wf.patched("agent-hooks")) {
                        const hookConfig = agent.hooks;
                        const hookEvents = hookConfig.events;
                        hookCursor = hookCursor === undefined
                            ? { offset: turnStartOffset, line: 0, turns: sequence, events: hookEvents }
                            : { ...hookCursor, events: hookEvents };
                        const startTurnHooks = (deliveries) => {
                            if (agent.hooks.slugs.length === 0)
                                return;
                            const turnInputForHooks = {
                                ...hookContext(hookCursor),
                                turnId: turn.id,
                                sequence,
                                model: agent.model,
                                ...(deliveries !== undefined && { deliveries }),
                            };
                            runningHooks = new wf.CancellationScope({ cancellable: true, parent: sessionScope }).run(() => runStateActivity((stateOperation) => runTurnHooks({ ...turnInputForHooks, stateOperation })));
                            runningHooks.catch(() => undefined);
                        };
                        const project = agent.hooks.project;
                        const needsProject = project !== undefined && !announcedInstructions.has(project);
                        if (hasOpeningHooks(hookEvents) || needsProject) {
                            const open = agent.hooks.sandbox ? runSandboxOpening : runHookLines;
                            const opening = await runStateActivity((stateOperation) => open({
                                ...hookContext(hookCursor),
                                stateOperation,
                                ...(hookConfig.sandbox && {
                                    sandbox: {
                                        id: sandbox.session,
                                        session: sandbox.record.session,
                                        ...(sandbox.record.running !== undefined && { running: sandbox.record.running }),
                                        ...(needsProject && { project }),
                                    },
                                }),
                                kind: "opening",
                                turnId: turn.id,
                                sequence,
                                now: ref.now,
                                model: agent.model,
                                deliveries: hookDeliveries,
                                afterOffset: streamEnd(),
                            }));
                            applySandboxPatch(sandbox.record, opening.sandbox);
                            commitState(opening.stateChange);
                            hookCursor = opening.cursor;
                            publishData(opening.emittedData);
                            if (agent.hooks.sandbox && wf.CancellationScope.current().consideredCancelled) {
                                await wf.CancellationScope.current().cancelRequested;
                            }
                            if (opening.project?.content === "")
                                announcedInstructions.set(opening.project.key, "");
                            else
                                projectInstructions = opening.project;
                            startTurnHooks();
                            if (opening.error !== undefined)
                                throw new Error(opening.error.message);
                            const cancelledHook = opening.end?.hook ?? opening.cancel?.hook;
                            if (cancelledHook !== undefined) {
                                if (opening.end !== undefined) {
                                    hookEndSession ??= opening.end;
                                    hookContinuation = undefined;
                                }
                                turn.cancelledBy = `hook:${cancelledHook}`;
                                turn.scope.cancel();
                                await wf.CancellationScope.current().cancelRequested;
                            }
                        }
                        else {
                            startTurnHooks(hookDeliveries);
                        }
                    }
                    if (directReply !== undefined) {
                        if (turn.scope.consideredCancelled)
                            await turn.scope.cancelRequested;
                        const { text } = directReply;
                        if (harness === undefined && agent.harness === "claude-code") {
                            harness = agent.harness;
                            knowsClaude();
                        }
                        if (harness === "claude-code")
                            claudeRepliesFrom ??= messages.length;
                        messages.push({ role: "assistant", content: text });
                        events.publish({ type: "turn.end", text });
                        ended = { type: "reply", text };
                        settle(ended);
                        return;
                    }
                    const openingAnnouncements = [
                        ...pendingUserInstructions(descriptor?.perStep ? agent.userInstructions : turnInstructions(agent)),
                        ...pendingUserInstructions(projectInstructions ? [projectInstructions] : undefined, userMessageTexts(messages)),
                    ];
                    const announced = openingAnnouncements.map(({ message }) => message);
                    if (announced.length > 0) {
                        messages.splice(heard, 0, ...announced);
                        heard += announced.length;
                        commitUserInstructions(openingAnnouncements);
                    }
                    if (projectInstructions !== undefined)
                        announcedInstructions.set(projectInstructions.key, projectInstructions.content);
                    const recalled = (agent.memory?.length ?? 0) > 0 ? await recallMemory({ agent: input.agent, turn: ref, sequence, input: turnInput }) : [];
                    const ephemeralContext = batch.flatMap((message) => (message.ephemeralContext ?? []).map((content) => ({ role: "user", content })));
                    const turnEphemeral = [...recalled, ...ephemeralContext];
                    const captures = agent.memory?.filter((slot) => slot.capture.includes("turn.completed")).length ?? 0;
                    // What memory recalled is in the turn's model calls and never in the conversation. `own` are the
                    // conversation's messages of a model call.
                    const recalledTexts = new Set(recalled.map((message) => message.content));
                    const ephemeralSet = new Set(ephemeralContext);
                    const own = (list) => turnEphemeral.length === 0
                        ? list
                        : list.filter((message) => !ephemeralSet.has(message) && !(message.role === "user" && recalledTexts.has(message.content)));
                    if (harness === undefined) {
                        harness = agent.harness ?? null;
                        if (harness === "claude-code")
                            knowsClaude();
                    }
                    else if (harness === "claude-code" && agent.harness === undefined && wf.patched("leave-claude-code")) {
                        // Native turns can resume from the session's messages after Claude Code exits. Claude Code requires its
                        // own transcript to resume.
                        harness = null;
                        claudeRepliesFrom = undefined;
                        releaseClaudeImages(claude);
                        claude = undefined;
                    }
                    if (harness === "claude-code") {
                        if (measuresClaude)
                            claudeLimitBytes = agent.claudeTranscriptLimitBytes ?? CLAUDE_TRANSCRIPT_LIMIT_BYTES;
                        if (outputSchema !== undefined) {
                            throw new Error("An agent on the Claude Code harness cannot answer a message that has an `outputSchema`.");
                        }
                        const budget = enforceBudget(agent, turn, ref, budgetTransport);
                        if (budget !== undefined)
                            await budget;
                        for (const queued of turn.budgetMessages === undefined ? [] : await takeBudgetMessages(turn)) {
                            messages.push(queued.content);
                            said.push(...claudeParts(queued.message, queued.text));
                        }
                        const announcedParts = announced.map((message) => ({ type: "text", text: String(message.content) }));
                        const ephemeralParts = turnEphemeral.map((message) => ({ type: "text", text: String(message.content) }));
                        const priorReplies = claudeRepliesFrom === undefined ? [] : messages
                            .slice(claudeRepliesFrom, heard - announced.length)
                            .flatMap((message) => message.role === "assistant" && typeof message.content === "string"
                            ? [{ type: "text", text: `Earlier in the conversation, the assistant said:\n${message.content}` }]
                            : []);
                        const prompt = [...announcedParts, ...ephemeralParts, ...priorReplies, ...said];
                        if (legacyBudget)
                            charge([agent, prompt], "The Claude Code turn request");
                        const reply = await runInClaudeCode(agent, ref, turn.scope, prompt, messages.length - (heard - announced.length), turn, budgetTransport);
                        claudeRepliesFrom = undefined;
                        const text = reply.silent ? "" : reply.text;
                        if (text !== "")
                            messages.push({ role: "assistant", content: text });
                        if (measuresClaude && claude !== undefined && reply.contextTokens !== undefined) {
                            claude.contextTokens = reply.contextTokens;
                        }
                        const tokenLimit = measuresClaude && agent.compaction !== undefined ? compactionLimits(agent.compaction).threshold : undefined;
                        const full = tokenLimit !== undefined && (claude?.contextTokens ?? 0) >= tokenLimit;
                        const summaryBudget = claude !== undefined && (full || claude.bytes >= claudeLimitBytes)
                            ? checkSessionUsageLimit(agent) : undefined;
                        if (claude !== undefined && (full || claude.bytes >= claudeLimitBytes) &&
                            (summaryBudget === undefined || await summaryBudget === undefined)) {
                            const start = messages.indexOf(turnInput[0]);
                            await summarizeClaude(claude, ref, start < 0 ? 0 : messages.length - start, agent).catch((error) => {
                                if (wf.isCancellation(error))
                                    throw error;
                                wf.log.warn("teve could not summarize a long conversation in Claude Code", { error: rootMessage(error) });
                            });
                        }
                        events.publish({ type: "turn.end", text });
                        ended = { type: "reply", text };
                        settle(ended);
                        if (captures > 0) {
                            completed = {
                                turn: ref,
                                messages: [...turnInput, ...reply.joined, ...(text === "" ? [] : [{ role: "assistant", content: text }])],
                            };
                        }
                        return;
                    }
                    let limits = compacts && agent.compaction !== undefined ? compactionLimits(agent.compaction) : undefined;
                    let overhead = limits === undefined
                        ? 0
                        : estimateTokens({
                            system: agent.instructions,
                            tools: openingCatalog.tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })),
                        });
                    if (background !== undefined && (background.outcome === "failed" || !startsWithMessages(messages, background.prefix))) {
                        dropBackgroundCompaction();
                    }
                    let prompt = messages;
                    let rebased;
                    const call = modelCall(withTaskTools(openingCatalog), ref, outputSchema);
                    const { fromProvider, replies } = call;
                    let { caching } = call;
                    let offered = agent;
                    let activeSnapshot = openingId;
                    let lastModelSnapshot = openingId;
                    let effective = openingCatalog;
                    const perStep = descriptor?.perStep === true;
                    const canRepair = perStep || openingCatalog.tools.some((tool) => tool.deferredTargets?.length);
                    const prepares = perStep || descriptor?.prepare === true;
                    if (descriptor !== undefined) {
                        const matchingProfile = !perStep && dynamicCompactionProfile === compactionProfileOf(agent);
                        compaction = matchingProfile ? { estimateRatio: compaction.estimateRatio } : {};
                    }
                    if (prepares)
                        stepIdentity = dynamicFrames.get(openingId)?.frame?.identity;
                    let precedingEnvelope;
                    const summaries = [];
                    let suffix = new Set();
                    const cacheKeepWarm = clientDeclarations === undefined ? agent.cacheKeepWarm : undefined;
                    let calledAt = 0;
                    let activeTaskNote;
                    const taskSystemNote = () => {
                        if (taskIdentity === undefined || tasks?.hasStarted !== true)
                            return;
                        const guidance = asker === undefined && outputSchema === undefined ? TASK_SYSTEM_BLOCK : FINAL_REPLY_TASK_SYSTEM_BLOCK;
                        return interactions.pending().some(({ interactionId }) => detachedApproval(interactionId))
                            ? `${guidance}\n${TASK_APPROVAL_GUIDANCE}` : guidance;
                    };
                    const injected = new Map();
                    const pendingAnnouncements = new Map();
                    const capturedSegments = [];
                    let replyRetries = 0;
                    let recallAt = heard;
                    let lengthContinuations = 0;
                    let partialReply = "";
                    const checkTaskTurnCancellation = () => {
                        if (taskIdentity !== undefined && turn.cancelledBy !== undefined) {
                            throw new wf.CancelledFailure("The turn was cancelled.");
                        }
                    };
                    const onStreaming = (active) => { turn.modelRunning = active; };
                    const segment = async (stepBase) => {
                        if (releasingMedia !== undefined)
                            await releasingMedia;
                        checkTaskTurnCancellation();
                        let failure;
                        let compactedMedia;
                        let recoveredPrompt;
                        let providerToolMayHaveRun = false;
                        const recordModelResult = (result) => {
                            providerToolMayHaveRun = result.providerToolMayHaveRun === true;
                        };
                        let lastCompactionTurnCall;
                        segmentStepBase = stepBase;
                        awaitingTasks = false;
                        suffix = new Set();
                        rebased = undefined;
                        steering = experimental_createSteering();
                        let directive;
                        const repairAuthored = canRepair && wf.patched("repair-deferred-tool-calls");
                        const repairSchedules = (perStep || openingCatalog.tools.some((tool) => tool.deferredScheduleTargets?.length))
                            && wf.patched("repair-deferred-schedule-calls");
                        const result = streamText({
                            experimental_steering: steering,
                            repairToolCall: repairAuthored || repairSchedules
                                ? repairDeferredToolCall(() => deferredRoute(effective, directive?.toolChoice), repairAuthored, repairSchedules)
                                : undefined,
                            // A workflow cannot download a file. The worker reads each file when it calls the model.
                            experimental_download: async (requests) => requests.map(() => null),
                            model: modelForStep(agent, caller, ref, openingId, stepBase, true, undefined, undefined, recordModelResult, onStreaming),
                            maxRetries: 0,
                            ...(!perStep && agent.reasoning !== undefined && { reasoning: agent.reasoning }),
                            ...(!perStep && agent.maxOutputTokens !== undefined && { maxOutputTokens: agent.maxOutputTokens }),
                            system: call.system,
                            messages: turnEphemeral.length === 0 ? messages : stepBase === 0
                                ? [...messages.slice(0, heard), ...turnEphemeral, ...turnInput]
                                : [...messages.slice(0, recallAt), ...turnEphemeral, ...messages.slice(recallAt)],
                            tools: call.tools,
                            ...(call.output !== undefined && { output: call.output }),
                            ...(!perStep && call.providerOptions !== undefined && { providerOptions: call.providerOptions }),
                            prepareStep: async ({ messages: given, steps: done, stepNumber: localStep, experimental_steeringMessages }) => {
                                endingCalls.clear();
                                const stepNumber = stepBase + localStep;
                                const budget = enforceBudget(agent, turn, ref, budgetTransport);
                                if (budget !== undefined)
                                    await budget;
                                const budgetMessages = turn.budgetMessages === undefined ? [] :
                                    (await takeBudgetMessages(turn)).map(({ content }) => content);
                                const unread = (turn.approval ?? turn.prospectiveApproval)?.unreadSteering;
                                const readSteers = [...(experimental_steeringMessages ?? [])];
                                for (const message of experimental_steeringMessages ?? []) {
                                    const correction = childSteers.get(message);
                                    if (correction === undefined)
                                        continue;
                                    consumedCorrections.push(correction);
                                    childSteers.delete(message);
                                    childInbox.splice(childInbox.indexOf(correction), 1);
                                    events.publish({ type: "message.user", text: correction.message, id: correction.callId });
                                }
                                calledAt = Date.now();
                                const previous = done.at(-1);
                                const recovered = recoveredPrompt !== undefined && previous !== undefined
                                    ? [...recoveredPrompt, ...previous.response.messages, ...readSteers]
                                    : undefined;
                                const unmarked = caching.received(recovered ?? given);
                                recoveredPrompt = undefined;
                                const hadSuffix = suffix.size > 0;
                                let next = hadSuffix ? unmarked.filter((message) => !suffix.has(message)) : unmarked;
                                suffix = new Set();
                                if (budgetMessages.length > 0) {
                                    injected.set(stepNumber, budgetMessages);
                                    next = [...next, ...budgetMessages];
                                }
                                if (taskIdentity !== undefined && tasks !== undefined) {
                                    const steers = heldSteers.splice(0);
                                    for (const steer of steers) {
                                        steer.step = stepNumber;
                                        if (unread !== undefined)
                                            readSteers.push(steer.message);
                                    }
                                    const arrived = [...steers.map(({ message }) => message), ...tasks.takeResults(taskIdentity)];
                                    if (arrived.length > 0) {
                                        injected.set(stepNumber, [...budgetMessages, ...arrived]);
                                        next = [...next, ...arrived];
                                    }
                                }
                                if (previous !== undefined) {
                                    if (legacyBudget)
                                        charge(previous.response.messages);
                                    compaction = withMeasurement(compaction, { inputTokens: previous.usage.inputTokens, prompt, overhead });
                                }
                                let settings;
                                if (prepares && descriptor !== undefined) {
                                    for (const steer of experimental_steeringMessages ?? []) {
                                        stepIdentity = steeringIdentities.get(steer) ?? stepIdentity;
                                    }
                                    const snapshot = `${ref.id}:model:${stepNumber}`;
                                    const frame = {
                                        turn: { ...ref, now: calledAt },
                                        identity: pinnedIdentity() ?? stepIdentity ?? turnIdentity(),
                                        input: openingParts,
                                        messages: next,
                                        stepNumber,
                                        ...(Object.keys(snapshotState()).length > 0 && { sessionState: snapshotState() }),
                                    };
                                    dynamicFrames.set(snapshot, { frame, memos: dynamicMemos, steps: summaries.slice() });
                                    const args = [input.agent, offered.dynamicDefinitions?.revision ?? descriptor.revision, snapshot, activeSnapshot, replies];
                                    if (legacyBudget)
                                        charge(args);
                                    const prepared = await runStateActivity((stateOperation) => resolveModelStep(...args, snapshotState(), stateOperation));
                                    charge(prepared);
                                    commitState(prepared.stateChange);
                                    if (prepared.revision !== undefined && dynamicMemos?.revision !== prepared.revision) {
                                        dynamicMemos = undefined;
                                    }
                                    const resolved = prepared.delta === undefined ? offered : applyStepDelta(offered, snapshot, prepared.delta);
                                    directive = prepared.directive;
                                    const changedModel = compactionProfileOf(resolved) !== compactionProfileOf(offered);
                                    const textOnly = directive?.toolChoice === "none";
                                    const active = textOnly && !wf.patched("retain-text-only-tools") ? [] : directive?.activeTools;
                                    const catalog = withClientTools(resolved, clientDeclarations, agent.clientToolCatalog);
                                    effective = {
                                        ...catalog,
                                        tools: catalog.tools.filter(({ name }) => active === undefined || active.includes(name))
                                            .map((tool) => ({
                                            ...tool,
                                            ...(tool.offering && { offering: {
                                                    ...tool.offering,
                                                    snapshotId: snapshot,
                                                    ...(prepared.delta === undefined && { definitionSnapshotId: activeSnapshot }),
                                                } }),
                                        })),
                                    };
                                    if (taskCatalog?.dynamic || taskCatalog?.dynamicModels)
                                        taskCatalog = effective.tasks;
                                    protect(effective);
                                    const stepAnnouncements = pendingUserInstructions(turnInstructions(effective));
                                    if (stepNumber === 0 && stepAnnouncements.at(-1)?.key === PROMPT_CACHE_ANNOUNCEMENT_KEY) {
                                        const hint = stepAnnouncements.pop();
                                        next = [...next.slice(0, heard), hint.message, ...next.slice(heard)];
                                        messages.splice(heard, 0, hint.message);
                                        recallAt++;
                                        commitUserInstructions([hint]);
                                    }
                                    if (stepAnnouncements.length > 0) {
                                        const stepMessages = stepAnnouncements.map(({ message }) => message);
                                        const existing = injected.get(stepNumber) ?? [];
                                        injected.set(stepNumber, [...existing, ...stepMessages]);
                                        pendingAnnouncements.set(stepNumber, { entries: stepAnnouncements });
                                        next = [...next, ...stepMessages];
                                    }
                                    activeTaskNote = taskSystemNote();
                                    const current = modelCall(withTaskTools(effective), ref, outputSchema, activeTaskNote, textOnly);
                                    const envelope = {
                                        system: current.system,
                                        tools: effective.tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })),
                                    };
                                    const fingerprint = JSON.stringify(envelope);
                                    if (changedModel)
                                        compaction = {};
                                    else if (precedingEnvelope !== fingerprint || hadSuffix || directive?.appendMessages !== undefined) {
                                        compaction = { estimateRatio: compaction.estimateRatio };
                                    }
                                    precedingEnvelope = fingerprint;
                                    overhead = estimateTokens(envelope);
                                    limits = compacts && resolved.compaction !== undefined ? compactionLimits(resolved.compaction) : undefined;
                                    if (resolved.sandbox)
                                        hasSandbox = true;
                                    const staged = dynamicFrames.get(snapshot);
                                    staged.offered = effective;
                                    if (prepared.delta !== undefined) {
                                        staged.recorded = resolved;
                                        dynamicMemos = resolved.dynamicDefinitions?.memos;
                                        activeSnapshot = snapshot;
                                    }
                                    if (turn.approval !== undefined) {
                                        const retained = new Set([openingId, snapshot, activeSnapshot, ...effective.tools.flatMap(({ offering }) => offering?.definitionSnapshotId ? [offering.definitionSnapshotId] : [])]);
                                        for (const id of dynamicFrames.keys())
                                            if (!retained.has(id))
                                                discardSnapshot(id);
                                    }
                                    else if (lastModelSnapshot !== openingId)
                                        discardSnapshot(lastModelSnapshot);
                                    lastModelSnapshot = snapshot;
                                    offered = resolved;
                                    caching = current.caching;
                                    for (const name of Object.keys(call.tools))
                                        delete call.tools[name];
                                    Object.assign(call.tools, current.tools);
                                    settings = {
                                        model: modelForStep(resolved, caller, ref, activeSnapshot, stepNumber, true, undefined, undefined, recordModelResult, onStreaming),
                                        instructions: current.system,
                                        providerOptions: current.providerOptions,
                                        maxOutputTokens: resolved.maxOutputTokens,
                                        reasoning: resolved.reasoning,
                                        toolChoice: directive?.toolChoice,
                                    };
                                }
                                else {
                                    activeTaskNote = taskSystemNote();
                                    if (activeTaskNote !== undefined) {
                                        settings = { instructions: caching.system(agent.systemBlocks ?? agent.instructions, activeTaskNote) };
                                    }
                                    if (agent.modelCredential !== undefined) {
                                        settings = { ...settings, model: modelForStep(agent, caller, ref, openingId, stepNumber, true, undefined, undefined, recordModelResult, onStreaming) };
                                    }
                                }
                                if (activeTaskNote !== undefined && beginForeground !== undefined && directive?.activeTools === undefined && directive?.toolChoice !== "none") {
                                    const controls = taskTools({ version: 1, targets: [] }, true).filter(({ name }) => !Object.hasOwn(call.tools, name));
                                    if (controls.length > 0)
                                        Object.assign(call.tools, buildTools({ ...agent, tools: controls }, events, sandbox, tools, ref, false));
                                }
                                prompt = next;
                                // The breakpoints go on the messages of this call only. The session keeps none of them.
                                const append = [
                                    ...(directive?.appendMessages?.map(({ content }) => ({ role: "user", content })) ?? []),
                                    ...(turn.ephemeralContext ?? []),
                                ];
                                const awaitingApproval = new Set(interactions.pending().flatMap(({ interactionId }) => {
                                    const taskId = approvalTask(interactionId);
                                    return taskId === undefined ? [] : [taskId];
                                }));
                                const taskNote = taskIdentity === undefined ? undefined : tasks?.note(taskIdentity, awaitingApproval);
                                if (taskNote !== undefined)
                                    append.push(taskNote);
                                suffix = new Set(append);
                                const baseStepProviderOptions = (settings?.providerOptions ?? call.providerOptions);
                                const turnCall = {
                                    caller,
                                    system: settings?.instructions ?? call.system,
                                    tools: call.tools,
                                    providerOptions: baseStepProviderOptions,
                                    caching,
                                    ...(offered.modelCredential !== undefined && { credentialSnapshot: activeSnapshot }),
                                };
                                lastCompactionTurnCall = turnCall;
                                if (limits !== undefined &&
                                    offered.compaction?.strategy === "native" &&
                                    nativeCompactionProfileOf(offered.modelProfile?.nativeCompaction) === undefined) {
                                    throw new Error(`Model "${offered.model}" does not support native compaction.`);
                                }
                                const sent = (list) => {
                                    const rawPrompt = append.length === 0 ? list : [...list, ...append];
                                    const nativePrepared = prepareModelCompactionRequest(offered.modelProfile, offered.model, {
                                        messages: rawPrompt,
                                        providerOptions: baseStepProviderOptions,
                                    });
                                    if (nativePrepared.warning !== undefined)
                                        wf.log.warn(nativePrepared.warning);
                                    prompt = nativePrepared.messages;
                                    const marked = caching.sent(prompt) ?? prompt;
                                    const effectiveProviderOptions = nativePrepared.providerOptions;
                                    if (legacyBudget) {
                                        charge({
                                            messages: marked,
                                            system: settings?.instructions ?? call.system,
                                            model: effective.model,
                                            tools: effective.tools,
                                            providerOptions: effectiveProviderOptions ?? call.providerOptions,
                                            outputSchema,
                                            reasoning: effective.reasoning,
                                            maxOutputTokens: effective.maxOutputTokens,
                                        }, "The model request");
                                    }
                                    return {
                                        ...settings,
                                        ...(effectiveProviderOptions !== baseStepProviderOptions && {
                                            providerOptions: effectiveProviderOptions,
                                        }),
                                        messages: marked,
                                    };
                                };
                                const compactStep = async (budget, overflow) => {
                                    if (tracksMediaReferences()) {
                                        compactedMedia ??= new Set();
                                        for (const handle of toolMediaHandles(next))
                                            compactedMedia.add(handle);
                                    }
                                    const beforeCompactionUsage = usage;
                                    const history = own(next);
                                    const fixed = overhead + (append.length ? estimateTokens(append) : 0);
                                    const base = await compact(offered, history, overflow ? overflowLimits(history, compaction, budget, fixed) : budget, fixed, { turn: ref, sequence, input: turnInput, step: stepNumber }, turnCall, { overflow });
                                    if (overflow || usage !== beforeCompactionUsage) {
                                        const budget = enforceBudget(offered, turn, ref, budgetTransport);
                                        if (budget !== undefined)
                                            await budget;
                                        if (turn.budgetMessages !== undefined) {
                                            const additions = (await takeBudgetMessages(turn)).map(({ content }) => content);
                                            base.push(...additions);
                                        }
                                    }
                                    const headLength = compactionHeadLength(base);
                                    const activeUserInstructions = turnInstructions(effective);
                                    const reannounced = pendingUserInstructions(activeUserInstructions, userMessageTexts(base));
                                    const rebasedBase = reannounced.length === 0
                                        ? base
                                        : [...base.slice(0, headLength), ...reannounced.map(({ message }) => message), ...base.slice(headLength)];
                                    if (announcedInstructions.size > 0 || activeUserInstructions.length > 0) {
                                        pendingAnnouncements.set(stepNumber, { entries: activeUserInstructions, compactedBase: rebasedBase });
                                    }
                                    rebased = { base: rebasedBase, step: localStep };
                                    next = turnEphemeral.length === 0
                                        ? rebasedBase
                                        : [...rebasedBase.slice(0, headLength), ...turnEphemeral, ...rebasedBase.slice(headLength)];
                                    return sent(next);
                                };
                                const withSuffix = append.length === 0 ? next : [...next, ...append];
                                const cannotCompact = () => offered.compaction?.strategy === "native" && !canRunNativeCompaction(offered.modelProfile, own(next));
                                const skipStrictNative = cannotCompact();
                                const unchanged = descriptor === undefined && agent.modelProfile?.anthropicCache === undefined &&
                                    taskIdentity === undefined && budgetMessages.length === 0 && append.length === 0 && settings === undefined && !hadSuffix && recovered === undefined &&
                                    !hasNativeCompactionRecord(next) && !hasNativeCompactionTrigger(offered.modelProfile, baseStepProviderOptions);
                                const overflowBudget = limits;
                                if (overflowBudget !== undefined && !skipStrictNative) {
                                    settings = {
                                        ...settings,
                                        model: modelForStep(offered, caller, ref, activeSnapshot, stepNumber, true, undefined, async () => {
                                            if (cannotCompact())
                                                return undefined;
                                            const retry = await compactStep(overflowBudget, true);
                                            recoveredPrompt = retry.messages;
                                            return { instructions: turnCall.system, messages: retry.messages, providerOptions: retry.providerOptions };
                                        }, recordModelResult, onStreaming),
                                    };
                                }
                                if (limits === undefined ||
                                    skipStrictNative ||
                                    !shouldCompact(withSuffix, compaction, limits, overhead)) {
                                    for (const message of readSteers)
                                        unread?.delete(message);
                                    if (limits?.background !== undefined &&
                                        !skipStrictNative &&
                                        background === undefined &&
                                        shouldCompact(withSuffix, compaction, { ...limits, threshold: limits.background }, overhead)) {
                                        startBackgroundCompaction(offered, own(next), limits, overhead, { turn: ref, sequence, input: turnInput, step: stepNumber }, lastCompactionTurnCall);
                                    }
                                    return unchanged ? settings : sent(next);
                                }
                                const prepared = await compactStep(limits, false);
                                for (const message of readSteers)
                                    unread?.delete(message);
                                return prepared;
                            },
                            stopWhen: descriptor?.stop === true && outputSchema === undefined && asker === undefined
                                ? async (options) => {
                                    if (childInteractionError !== undefined || stepCountIs(agent.maxSteps - stepBase)(options) || await endsWithoutReply(offered, endingCalls)(options))
                                        return true;
                                    const last = options.steps.at(-1);
                                    if (last === undefined || last.finishReason === "error" || last.content.some(({ type }) => type === "tool-error")) {
                                        return false;
                                    }
                                    const snapshot = `${ref.id}:stop:${stepBase + last.stepNumber}`;
                                    dynamicFrames.set(snapshot, { steps: summaries.slice() });
                                    try {
                                        const args = [input.agent, offered.dynamicDefinitions?.revision ?? descriptor.revision, snapshot];
                                        if (legacyBudget)
                                            charge(args);
                                        const stop = await runStateActivity((stateOperation) => stopModelStep(...args, snapshotState(), stateOperation));
                                        charge(stop);
                                        if (typeof stop === "boolean")
                                            return stop;
                                        commitState(stop.stateChange);
                                        return stop.stop;
                                    }
                                    catch (error) {
                                        failure = error;
                                        return true;
                                    }
                                    finally {
                                        dynamicFrames.delete(snapshot);
                                    }
                                }
                                : [
                                    stepCountIs(agent.maxSteps - stepBase),
                                    ...(child === undefined ? [] : [() => childInteractionError !== undefined]),
                                    perStep ? (options) => endsWithoutReply(offered, endingCalls)(options) : endsWithoutReply(agent, endingCalls),
                                    ...(replies ? [endsWithReply] : []),
                                ],
                            onStepEnd: (step) => {
                                const globalStep = stepBase + step.stepNumber;
                                if (descriptor?.prepare || descriptor?.stop)
                                    summaries.push({ ...completedStep(step), stepNumber: globalStep });
                                finishedSteps.add(globalStep);
                                const announcement = pendingAnnouncements.get(globalStep);
                                if (announcement !== undefined) {
                                    if (announcement.compactedBase !== undefined)
                                        pruneAnnouncementsAfterCompaction(announcement.compactedBase);
                                    commitUserInstructions(announcement.entries);
                                    pendingAnnouncements.delete(globalStep);
                                }
                                finished.push(...(step.experimental_steeringMessages ?? []), ...(injected.get(globalStep) ?? []), ...step.response.messages);
                                const { cacheReadTokens = 0, cacheWriteTokens = 0 } = step.usage.inputTokenDetails;
                                if (cacheKeepWarm !== undefined && cacheReadTokens + cacheWriteTokens > 0) {
                                    warm = {
                                        agent: {
                                            ...withTaskTools(agent), cacheKeepWarm,
                                            ...(activeTaskNote !== undefined && {
                                                systemBlocks: [...(agent.systemBlocks ?? [agent.instructions]), activeTaskNote],
                                            }),
                                        },
                                        turn: ref,
                                        ...(outputSchema !== undefined && { outputSchema }),
                                        touched: calledAt,
                                        since: 0,
                                    };
                                }
                            },
                            // A failed model call arrives here as an error part, not as a rejection.
                            onError: ({ error }) => {
                                failure = error;
                            },
                        });
                        await result.consumeStream({
                            onError: (error) => {
                                failure ??= error;
                            },
                        });
                        awaitingTasks = taskIdentity !== undefined;
                        steering = undefined;
                        if (failure !== undefined)
                            throw failure;
                        if (childInteractionError !== undefined)
                            throw childInteractionError;
                        const steps = await result.steps;
                        // Closing tasks can make a concurrent last model step look like a final reply.
                        checkTaskTurnCancellation();
                        const holds = () => taskIdentity !== undefined &&
                            (tasks?.working() === true || tasks?.ready(taskIdentity) === true || heldSteers.length > 0);
                        const hold = holds();
                        const last = steps.at(-1);
                        const reply = outputSchema === undefined
                            ? undefined
                            : fromProvider
                                ? providerAnswer(outputSchema, last?.text)
                                : last?.toolResults.find((made) => made.toolName === REPLY_TOOL_NAME);
                        const missingReply = !hold && outputSchema !== undefined && reply === undefined;
                        if (missingReply && (!replies || !wf.patched("retry-missing-structured-reply"))) {
                            throw new Error(OUTPUT_SCHEMA_NOT_FULFILLED.message);
                        }
                        const silent = await endsWithoutReply(offered, endingCalls)({ steps });
                        if (steps.some((step) => step.toolCalls.length > 0)) {
                            partialReply = "";
                            lengthContinuations = 0;
                        }
                        const safeToContinue = !countedRecovery || !providerToolMayHaveRun;
                        const resumeLength = (!missingReply || (countedRecovery && !fromProvider)) && safeToContinue &&
                            !hold && !silent && reply === undefined && last?.finishReason === "length" &&
                            stepBase + steps.length < agent.maxSteps && lengthContinuations < 2 && wf.patched("continue-length-limited-reply");
                        const taken = (step) => [
                            ...(step.experimental_steeringMessages ?? []), ...(injected.get(stepBase + step.stepNumber) ?? []),
                        ];
                        const compacted = rebased;
                        if (compacted === undefined) {
                            messages.push(...steps.flatMap((step) => [...taken(step), ...step.response.messages]));
                        }
                        else {
                            recallAt = compactionHeadLength(compacted.base);
                            messages.splice(0, messages.length, ...compacted.base, ...steps
                                .slice(compacted.step)
                                .flatMap((step, index) => [...(index === 0 ? [] : taken(step)), ...step.response.messages]));
                        }
                        if (compactedMedia !== undefined) {
                            const referenced = toolMediaHandles(messages);
                            releaseMedia([...compactedMedia].filter((handle) => !referenced.has(handle)));
                        }
                        if (retainTaskResults) {
                            tasks.commitResults(steps.flatMap(taken));
                            finished.length = 0;
                        }
                        if (last !== undefined) {
                            compaction = withMeasurement(compaction, { inputTokens: last.usage.inputTokens, prompt: own(prompt), overhead });
                            dynamicCompactionProfile = descriptor !== undefined && offered.compaction !== undefined ? compactionProfileOf(offered) : undefined;
                            if (retainTaskResults && compacted !== undefined && wf.patched("keep-committed-task-compaction-measurement")) {
                                measured = compaction;
                            }
                        }
                        const waiting = hold || holds();
                        if (missingReply && !waiting && !resumeLength && (!safeToContinue || last === undefined || last.finishReason === "length" ||
                            last.finishReason === "error" || last.finishReason === "content-filter" ||
                            replyRetries >= MAX_REPLY_RETRIES || stepBase + steps.length >= agent.maxSteps ||
                            await endsWithoutReply(offered, endingCalls)({ steps })))
                            throw new MissingStructuredReplyError();
                        if (resumeLength || waiting || missingReply) {
                            if (steps.length === 0 || stepBase + steps.length >= agent.maxSteps) {
                                throw new Error("The turn reached its model step limit while waiting for delegated work.");
                            }
                            if (captures > 0) {
                                capturedSegments.push(...steps.flatMap((step) => [...taken(step), ...step.response.messages]));
                            }
                            finished.length = 0;
                            injected.clear();
                            pendingAnnouncements.clear();
                            if (resumeLength) {
                                lengthContinuations++;
                                partialReply += last?.text ?? "";
                                messages.push({ role: "user", content: countedRecovery
                                        ? "Your previous response reached the single-step output length limit before finishing. Continue directly from where it stopped, keep large writes split into smaller incremental steps or modular files, and take the next tool call or complete your reply. Do not repeat completed work and do not mention this notice."
                                        : "Your previous response reached the single-step output length limit before finishing. Continue directly from where it stopped. Keep large writes in smaller steps. Do not repeat completed work or mention this notice." });
                            }
                            else if (!waiting) {
                                replyRetries += 1;
                                messages.push({ role: "user", content: MISSING_REPLY_NOTICE });
                            }
                            else if (heldSteers.length === 0)
                                await waitForTask();
                            return steps.length;
                        }
                        awaitingTasks = false;
                        const text = silent || reply !== undefined ? "" : partialReply + (last?.text ?? "");
                        const answer = reply === undefined ? {} : { data: reply.input };
                        events.publish({ type: "turn.end", text, ...answer });
                        ended = { type: "reply", text, ...answer };
                        settle(ended);
                        if (compacts && offered.compaction?.afterTurnThreshold !== undefined) {
                            postTurnCompaction = {
                                agent: offered,
                                overhead,
                                turn: ref,
                                step: stepBase + steps.length,
                                turnCall: {
                                    ...(lastCompactionTurnCall ?? { caller, system: call.system, tools: call.tools, providerOptions: call.providerOptions, caching }),
                                    ...(turn.foreignModelSteering && { credentialSteered: true }),
                                },
                            };
                        }
                        if (captures > 0) {
                            completed = {
                                turn: ref,
                                messages: [...turnInput, ...capturedSegments, ...steps.flatMap((step) => [...taken(step), ...step.response.messages])],
                            };
                        }
                        return 0;
                    };
                    for (let stepBase = 0;;) {
                        const used = await segment(stepBase);
                        if (used === 0)
                            break;
                        stepBase += used;
                    }
                });
            }
            catch (error) {
                steering = undefined;
                if (wf.isCancellation(error) && turn.cancelledBy === undefined && turn.hookFailure === undefined)
                    throw error;
                // Restore the measurement from before the uncommitted part of the turn. Completed segments can
                // already have replaced the conversation with a compacted one.
                compaction = measured;
                if (retainTaskResults) {
                    // The cancelled path keeps these finished steps below. A failed managed turn also keeps
                    // them so the receipts and any results already delivered in those steps stay together.
                    tasks.commitResults(finished);
                    tasks.restoreUnreadResults();
                    if (turn.cancelledBy === undefined)
                        messages.push(...finished);
                }
                if (turn.cancelledBy === undefined) {
                    tasks?.stopWorking("parent turn failed");
                    if (harness === "claude-code" && (asked !== undefined || signIns.size > 0)) {
                        asked = undefined;
                        signIns.clear();
                        if (delivering === undefined)
                            startDelivery();
                    }
                    if (error instanceof wf.ApplicationFailure && error.type === SESSION_USAGE_LIMIT_REACHED.code) {
                        terminalBudgetError = error;
                    }
                    const message = turn.hookFailure ?? rootMessage(error);
                    let code = turn.hookFailure === undefined && error instanceof MissingStructuredReplyError
                        ? OUTPUT_SCHEMA_NOT_FULFILLED.code
                        : undefined;
                    if (code === undefined && turn.hookFailure === undefined) {
                        for (let failure = error; failure instanceof Error; failure = failure.cause) {
                            const type = failure instanceof wf.ApplicationFailure ? failure.type : undefined;
                            if (type === "MODEL_AUTHORIZATION_FAILED" || type === "MODEL_CREDENTIAL_FAILED" ||
                                type === "MODEL_CREATE_FAILED" || type === "MODEL_CALL_FAILED") {
                                code = type;
                                break;
                            }
                        }
                    }
                    const budgetError = terminalBudgetError === undefined ? undefined : {
                        ...SESSION_USAGE_LIMIT_REACHED, details: terminalBudgetError.details?.[0],
                    };
                    const failure = { message, ...(budgetError && { error: budgetError }), ...(code !== undefined && { code }) };
                    events.publish({ type: "turn.error", ...failure });
                    ended = { type: "error", ...failure };
                    settle(ended);
                }
                else {
                    stopped = true;
                    messages.push(...finished, ...turn.joined.flatMap((entry) => (finishedSteps.has(entry.step) ? [] : [entry.message])));
                    if (messages.at(-1)?.role === "user" && wf.patched("note-cancelled-turn")) {
                        messages.push({ role: "user", content: CANCELLED_TURN_NOTE });
                    }
                    if (asked?.answer !== undefined) {
                        const answered = asked.typed ?? (asked.answerId === undefined ? undefined : { id: asked.answerId, text: asked.answer });
                        if (answered !== undefined) {
                            events.publish({ type: "message.user", text: answered.text, id: answered.id, answers: asked.interactionId ?? asked.callId });
                        }
                    }
                    asked = undefined;
                    signIns.clear();
                    if (delivering === undefined)
                        startDelivery();
                    events.publish({
                        type: "turn.cancelled",
                        id: turn.cancelledBy,
                        ...(turn.clears.includes(turn.cancelledBy) && { clear: true }),
                    });
                    settle({ type: "cancelled" });
                }
            }
            finally {
                interactions.closeAll("interrupted");
                for (const id of dynamicFrames.keys())
                    discardSnapshot(id);
                steeringIdentities.clear();
                stepIdentity = undefined;
                taskIdentity = undefined;
                beginForeground = undefined;
                taskCatalog = undefined;
                taskSchedule = undefined;
                taskTransport = undefined;
                activeChild = undefined;
                childSteers.clear();
                awaitingTasks = false;
                segmentStepBase = 0;
                heldSteers.length = 0;
            }
            if (turn.cancelledBy !== undefined && !stopped && !turn.clears.includes(turn.cancelledBy)) {
                events.publish({ type: "cancel.ignored", id: turn.cancelledBy });
            }
            running = undefined;
            turnEnds.push(streamEnd());
            emittedData = undefined;
            if (warm !== undefined)
                warm.since = Date.now();
            const clearedIds = turn.clears.splice(0);
            for (const id of clearedIds)
                clearConversation(id);
            if (releasingMedia !== undefined)
                await releasingMedia;
            if (tasks !== undefined)
                await tasks.finish();
            await finishDelivery();
            const hookResult = await finishHooks();
            await runClearHooks(clearedIds);
            if (hookResult?.end !== undefined)
                hookEndSession ??= hookResult.end;
            const outcome = ended;
            if (asker !== undefined && outcome !== undefined)
                await sendAnswer(asker, outcome);
            if (admission !== undefined) {
                if (relaySettlements.size > 0)
                    await Promise.all(relaySettlements);
                if (childOrphaned) {
                    ending = "expired";
                    return;
                }
                await reportChildOutcome(admission, outcome ?? { type: "cancelled" }, undefined, usage !== reportedChildUsage ? usageSince(usage, reportedChildUsage) : undefined);
                reportedChildUsage = usage;
                if (outcome?.type === "reply") {
                    for (const correction of consumedCorrections) {
                        await reportChildOutcome(correction, { type: "reply", text: "" }, { callId: admission.callId });
                    }
                }
                consumedCorrections.length = 0;
            }
            if (terminalBudgetError !== undefined && outcome?.type === "error" && outcome.error !== undefined) {
                events.publish({ type: "session.ended", outcome: "failed", turnId: turn.id, error: outcome.error });
                throw terminalBudgetError;
            }
            if (completed !== undefined) {
                const done = completed;
                await captureMemory({
                    agent: input.agent,
                    phase: "turn.completed",
                    turn: done.turn,
                    sequence,
                    input: turnInput,
                    messages: done.messages,
                }).catch((error) => {
                    if (wf.isCancellation(error))
                        throw error;
                    wf.log.warn("teve could not capture a turn in memory", { error: rootMessage(error) });
                });
            }
            if (hookEndSession !== undefined) {
                hookContinuation = undefined;
                ending = "completed";
                return;
            }
            if (postTurnCompaction !== undefined &&
                pendingCompact === undefined &&
                clearedIds.length === 0 &&
                !hasUserQueued() &&
                wf.patched("compaction-after-turn")) {
                const bg = postTurnCompaction;
                const bgSettings = bg.agent.compaction;
                if (bgSettings?.afterTurnThreshold !== undefined) {
                    const bgLimits = compactionLimits({ ...bgSettings, threshold: bgSettings.afterTurnThreshold });
                    const skipStrictNative = bgSettings.strategy === "native" && !canRunNativeCompaction(bg.agent.modelProfile, messages);
                    if (!skipStrictNative && shouldCompact(messages, compaction, bgLimits, bg.overhead)) {
                        try {
                            const budget = checkSessionUsageLimit(bg.agent);
                            if (budget === undefined || await budget === undefined) {
                                const mediaBefore = tracksMediaReferences() ? toolMediaHandles(messages) : undefined;
                                const base = await compact(bg.agent, messages, bgLimits, bg.overhead, {
                                    turn: bg.turn,
                                    sequence,
                                    input: turnInput,
                                    step: bg.step,
                                }, bg.turnCall, { idle: true, thresholdShare: bgSettings.afterTurnThreshold });
                                installIdleCompaction(bg.agent, base, mediaBefore);
                                if (mediaBefore !== undefined && releasingMedia !== undefined)
                                    await releasingMedia;
                            }
                        }
                        catch (error) {
                            if (wf.isCancellation(error))
                                throw error;
                            wf.log.warn("teve could not compact a conversation after a turn", { error: rootMessage(error) });
                        }
                    }
                }
            }
            if (hookResult !== undefined &&
                hookResult.continuations.length > 0 &&
                clearedIds.length === 0 &&
                !hasUserQueued()) {
                const continuations = hookResult.continuations;
                const note = "This message was sent automatically after the last turn, not by a person.";
                const extraContext = continuations.flatMap((entry) => entry.context ?? []);
                const explicitAuth = continuations.find((entry) => entry.auth !== undefined)?.auth;
                hookContinuation = {
                    id: `continue:${turn.id}`,
                    text: continuations.map((entry) => entry.text).join("\n\n"),
                    context: [note, ...extraContext],
                    ...(explicitAuth !== undefined && { auth: explicitAuth }),
                    hookContinuation: true,
                    hookSlugs: continuations.map((entry) => entry.slug),
                };
            }
            if ((continueForDynamicBudget || wf.workflowInfo().continueAsNewSuggested) && canContinueAsNew())
                await continueAsNew();
        }
    }
    catch (error) {
        if (wf.isCancellation(error)) {
            ending = "completed";
            // The session may be cancelled while Continue-As-New is still draining stream handlers.
            if (continuing && wf.patched("cleanup-on-cancelled-continue-as-new"))
                continuing = false;
            // An internal close signal cancels the scope, not the workflow execution.
            if (childClosedByParent && wf.patched("complete-child-on-parent-close"))
                return;
        }
        else {
            sessionEndError = error instanceof wf.ApplicationFailure && error.type === SESSION_USAGE_LIMIT_REACHED.code
                ? SESSION_USAGE_LIMIT_REACHED : { code: "SESSION_FAILED", message: rootMessage(error) };
        }
        throw error;
    }
    finally {
        acceptingEvents = false;
        if (pendingCompact !== undefined) {
            const { id } = pendingCompact;
            pendingCompact.failure = "compaction-failed";
            events.publish({ type: "compact.delivery", id });
            events.publish({ type: "compact.delivery", id, outcome: "failed" });
            pendingCompact = undefined;
        }
        if (!continuing && hookCursor !== undefined && hasSessionEndHooks(hookCursor.events)) {
            await wf.CancellationScope.nonCancellable(() => runStateActivity((stateOperation) => runHookLines({
                ...hookContext(hookCursor),
                stateOperation,
                kind: "session.ended",
                now: Date.now(),
                outcome: sessionEndError !== undefined ? "failed" : "completed",
                ...(hookEndSession !== undefined && { cause: { hook: hookEndSession.hook } }),
                ...(sessionEndError !== undefined && { error: sessionEndError }),
            }))).catch((error) => {
                wf.log.warn("teve could not run session.ended hooks", { error: rootMessage(error) });
            });
        }
        if (!continuing && (activeSubscriptions.size > 0 || pendingSubscriptions.size > 0)) {
            const now = Date.now();
            const subscriptions = [...liveSubscriptions(now), ...livePendingSubscriptions(now)];
            if (subscriptions.length > 0) {
                await wf.CancellationScope.nonCancellable(() => retireSessionSubscriptions({
                    subscriptions, sessionId: info.workflowId,
                    firstExecutionRunId: info.firstExecutionRunId, deadlineAt: now + 25_000, taskQueue: info.taskQueue,
                })).catch((error) => {
                    wf.log.warn("teve could not retire the session's subscriptions", { error: rootMessage(error) });
                });
            }
        }
        if (!continuing && tasks !== undefined) {
            tasks.clear("parent session ended");
            await tasks.finish();
        }
        const closeArtifactLease = hasToolArtifacts && !continuing;
        const closeArtifactsInBackground = closeArtifactLease && child !== undefined &&
            wf.patched("close-delegated-artifact-lease-in-background");
        if (closeArtifactLease && !closeArtifactsInBackground) {
            await wf.CancellationScope.nonCancellable(() => leaseToolArtifacts(0, "close")).catch((error) => {
                wf.log.warn("teve could not close the session's tool artifact lease", { error: rootMessage(error) });
            });
        }
        if (hasSandbox && !continuing) {
            await wf.CancellationScope.nonCancellable(() => endSandbox({ agent: input.agent, sandboxSession: sandbox.session, session: sandbox.record.session, reason: ending })).catch((error) => {
                wf.log.warn("teve could not delete the session's sandbox", { error: rootMessage(error) });
            });
        }
        if (closeArtifactsInBackground) {
            // Wait for Temporal to start the cleanup workflow so it can finish after this session exits.
            await wf.CancellationScope.nonCancellable(() => wf.startChild(closeDelegatedArtifacts, {
                workflowId: `${info.workflowId}:artifact-lease-close`,
                args: [info.workflowId, info.firstExecutionRunId, Date.now()],
                parentClosePolicy: wf.ParentClosePolicy.ABANDON,
                workflowExecutionTimeout: "20 seconds",
            })).catch((error) => {
                wf.log.warn("teve could not start closing the delegated session's tool artifact lease", { error: rootMessage(error) });
            });
        }
        if (child !== undefined && ending === "expired") {
            await wf.getExternalWorkflowHandle(child.parent.sessionId).signal(CHILD_EXPIRED, child).catch(() => undefined);
        }
    }
}
export async function closeDelegatedArtifacts(workflowId, firstRunId, expiresAt) {
    await closeDelegatedArtifactLease(workflowId, firstRunId, expiresAt);
}
export async function scheduleOccurrence(input) {
    const info = wf.workflowInfo();
    const scheduledAt = info.typedSearchAttributes.get(SCHEDULED_START) ?? info.startTime;
    const occurrence = {
        executionId: info.workflowId,
        name: input.name,
        scheduleId: input.scheduleId,
        scheduledAt: scheduledAt.toISOString(),
        collection: input.collection,
    };
    const fired = {
        agent: input.agent,
        collection: input.collection,
        namespace: input.namespace,
        payload: input.payload,
        occurrence,
    };
    try {
        await dispatchScheduleOccurrence(fired);
    }
    catch (error) {
        if (wf.isCancellation(error))
            throw error;
        const reason = rootMessage(error);
        await failScheduleOccurrence({ ...fired, reason }).catch((failure) => {
            if (wf.isCancellation(failure))
                throw failure;
            wf.log.warn("teve could not report a failed occurrence to its schedule", { error: rootMessage(failure) });
        });
        throw wf.ApplicationFailure.nonRetryable(reason, "ScheduleOccurrenceFailed");
    }
}
export async function fixedSchedule(input) {
    const info = wf.workflowInfo();
    const scheduledAt = info.typedSearchAttributes.get(SCHEDULED_START) ?? info.startTime;
    await runFixedSchedule({ ...input, executionId: info.workflowId, scheduledAt: scheduledAt.toISOString() });
}
