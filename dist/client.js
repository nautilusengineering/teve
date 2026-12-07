import { createHash, randomUUID } from "node:crypto";
import { taskOwner } from "./execution/tasks/table.js";
import { boundTask, readTaskSnapshot } from "./subagents/read.js";
import { WithStartWorkflowOperation, WorkflowNotFoundError, WorkflowUpdateFailedError, } from "@temporalio/client";
import { WorkflowStreamClient } from "@temporalio/workflow-streams/client";
import { identified, principalTuple, responseSignature, } from "./interactions.js";
import { clientJson, clientToolDeclarations } from "./client-tool-schema.js";
import { CLIENT_TOOL_CLAIM_HEX, clientToolResultKind, createToolClaim } from "./shared.js";
import { ANSWER_UPDATE, CANCEL_UPDATE, CLEAR_UPDATE, REWIND_UPDATE, CLAIM_TOOL_UPDATE, SUBMIT_TOOL_RESULT_UPDATE, DEFAULT_TASK_QUEUE, EVENTS_TOPIC, MESSAGE_UPDATE, MESSAGES_QUERY, PENDING_INTERACTIONS_QUERY, RESPOND_UPDATE, MODEL_TOPIC, SANDBOX_STATE_QUERY, SESSION_WORKFLOW, workflowIdOfSession, } from "./types.js";
/**
 * The session's read Queries and the ID of its nth turn, for callers that use Temporal directly.
 * `events` takes `(from, before?)` and returns an `EventsPage`. `readFrom` takes an offset and returns
 * the `ReadFrom` of the turn at that offset: `turnIdOf(turns)` is the turn that runs.
 */
export { EVENTS_QUERY, READ_FROM_QUERY, turnIdOf } from "./types.js";
export { channelFileUrl } from "./file-ref.js";
function modelOutput(data, decoder) {
    const part = JSON.parse(decoder.decode(data));
    if (part.type === "text-delta" && part.delta)
        return { type: "text.delta", text: part.delta };
    if (part.type === "source")
        return part;
}
export const sessionWorkflowId = (ref) => workflowIdOfSession(ref.agent, ref.session);
const ignoreNotFound = (error) => {
    if (error instanceof WorkflowNotFoundError)
        return undefined;
    throw error;
};
const refusal = (error) => error instanceof WorkflowUpdateFailedError && error.cause ? new Error(error.cause.message, { cause: error }) : error;
async function* readTurn(stream, offset, begins, includeSources = false) {
    const decoder = new TextDecoder();
    let begun = begins === undefined;
    for await (const item of stream.subscribe([EVENTS_TOPIC, MODEL_TOPIC], offset, { resultType: true })) {
        if (item.topic === MODEL_TOPIC) {
            if (!begun)
                continue;
            const output = modelOutput(item.data, decoder);
            if (output !== undefined && (output.type !== "source" || includeSources))
                yield output;
            continue;
        }
        const published = item.data;
        if (published.type === "cancel.ignored")
            continue;
        const { at: _at, channelProjected: _channelProjected, ...event } = published;
        begun ||= begins?.(event) ?? true;
        if (!begun)
            continue;
        yield event;
        if (event.type === "turn.end" ||
            event.type === "turn.error" ||
            event.type === "turn.cancelled" ||
            event.type === "question.asked" ||
            event.type === "turn.paused") {
            return;
        }
    }
}
async function* turnOutputs(update, outputs) {
    const failed = update.result().then(() => undefined, (error) => ({ error: refusal(error) }));
    try {
        while (true) {
            const next = outputs.next();
            const failureOrNext = async () => (await failed) ?? (await next);
            const first = await Promise.race([next, failureOrNext()]);
            if ("error" in first)
                throw first.error;
            if (first.done) {
                const failure = await failed;
                if (failure !== undefined)
                    throw failure.error;
                return;
            }
            yield first.value;
        }
    }
    finally {
        void outputs.return(undefined).catch(() => undefined);
    }
}
function messageInput(options) {
    const clientTools = options.clientTools === undefined ? undefined : clientToolDeclarations(options.clientTools);
    return {
        id: options.deliveryId ?? randomUUID(),
        text: options.text,
        ...((options.approvals || clientTools !== undefined) && { interactionTransport: "direct" }),
        ...(clientTools !== undefined && { clientTools }),
        ...(options.context !== undefined && { context: options.context }),
        ...(options.turnPolicy !== undefined && { turnPolicy: options.turnPolicy }),
        ...(options.files !== undefined && { files: options.files }),
        ...(options.auth != null && { auth: options.auth }),
        ...(options.outputSchema !== undefined && { outputSchema: options.outputSchema }),
        ...(options.replyTo !== undefined && { replyTo: options.replyTo }),
    };
}
function startMessage(client, workflowId, options, message) {
    return client.workflow.startUpdateWithStart(MESSAGE_UPDATE, {
        args: [message],
        updateId: message.id,
        waitForStage: "ACCEPTED",
        startWorkflowOperation: new WithStartWorkflowOperation(SESSION_WORKFLOW, {
            workflowId,
            taskQueue: options.taskQueue ?? DEFAULT_TASK_QUEUE,
            args: [{ agent: options.agent }],
            workflowIdConflictPolicy: "USE_EXISTING",
        }),
    });
}
export async function* sendMessage(client, options) {
    const workflowId = sessionWorkflowId(options);
    const stream = WorkflowStreamClient.create(client, workflowId);
    const message = messageInput(options);
    const description = await client.workflow.getHandle(workflowId).describe().catch(ignoreNotFound);
    const offset = description?.status.name === "RUNNING" ? await stream.getOffset() : 0;
    const update = await startMessage(client, workflowId, options, message);
    const mine = (event) => (event.type === "message.user" && event.id === message.id) ||
        (event.type === "response.submitted" && event.deliveryId === message.id);
    yield* turnOutputs(update, readTurn(stream, offset, mine, options.includeSources));
}
/** Durably admits a message and releases its Update slot before the turn completes. */
export async function submitMessage(client, options) {
    const message = { ...messageInput(options), admissionOnly: true };
    const update = await startMessage(client, sessionWorkflowId(options), options, message);
    await update.result().catch((error) => { throw refusal(error); });
    return { deliveryId: message.id };
}
export function streamTurn(client, ref, offset, deliveryId, options = {}) {
    const begins = deliveryId === undefined ? undefined : (event) => (event.type === "message.user" && event.id === deliveryId) ||
        (event.type === "response.submitted" && event.deliveryId === deliveryId);
    return readTurn(WorkflowStreamClient.create(client, sessionWorkflowId(ref)), offset, begins, options.includeSources);
}
/** Returns the current durable stream offset. Capture it before submitting a response. */
export function sessionStreamOffset(client, ref) {
    return WorkflowStreamClient.create(client, sessionWorkflowId(ref)).getOffset();
}
/** Lists open interactions without using a Temporal Update slot. */
export function pendingInteractions(client, ref, auth) {
    return client.workflow.getHandle(sessionWorkflowId(ref))
        .query(PENDING_INTERACTIONS_QUERY, ...(auth === undefined ? [] : [auth]));
}
/** Submits a batch using a verified backend identity, then returns after the decisions are recorded. */
export async function respond(client, options) {
    if (!identified(options.auth))
        throw new Error("An identified responder is required.");
    const input = { deliveryId: options.deliveryId ?? randomUUID(), answers: options.answers, auth: options.auth };
    const updateId = "respond_" + createHash("sha256").update(JSON.stringify([input.deliveryId, responseSignature(input)])).digest("hex");
    return client.workflow.getHandle(sessionWorkflowId(options))
        .executeUpdate(RESPOND_UPDATE, { args: [input], updateId });
}
/** Generate and retain one claim per client instance and interaction. */
export { createToolClaim };
function claimInput({ interactionId, claim, auth }) {
    if (!identified(auth))
        throw new Error("An identified requester is required.");
    if (!CLIENT_TOOL_CLAIM_HEX.test(claim))
        throw new Error("A client tool claim must be 32 random bytes encoded as lowercase hex.");
    return { interactionId, digest: createHash("sha256").update(claim).digest("hex"), auth };
}
/** Claim a pending tool before executing any work for it. Identical retries keep the same claim. */
export async function claimTool(client, options) {
    const input = claimInput(options);
    const updateId = "claim_" + createHash("sha256")
        .update(JSON.stringify([input.interactionId, input.digest, principalTuple(input.auth)])).digest("hex");
    return client.workflow.getHandle(sessionWorkflowId(options))
        .executeUpdate(CLAIM_TOOL_UPDATE, { args: [input], updateId });
}
/** Submit one output or error under the claim. An invalid output leaves the call pending. */
export async function submitToolResult(client, options) {
    const claim = claimInput(options);
    const kind = clientToolResultKind(options);
    if (kind === undefined) {
        throw new Error("Provide exactly one output or nonempty error.");
    }
    const result = kind === "output"
        ? { ...claim, output: clientJson(options.output, "Client tool output", undefined, true).value }
        : { ...claim, error: clientJson(options.error, "Client tool error", undefined, true).value };
    return client.workflow.getHandle(sessionWorkflowId(options))
        .executeUpdate(SUBMIT_TOOL_RESULT_UPDATE, { args: [result] });
}
export async function* answerQuestion(client, options) {
    const workflowId = sessionWorkflowId(options);
    const stream = WorkflowStreamClient.create(client, workflowId);
    const offset = await stream.getOffset();
    const update = await client.workflow
        .getHandle(workflowId)
        .startUpdate(ANSWER_UPDATE, {
        args: [{
                callId: options.callId,
                answer: options.answer,
                ...(options.auth !== undefined && { auth: options.auth }),
            }],
        waitForStage: "ACCEPTED",
    });
    yield* turnOutputs(update, readTurn(stream, offset, undefined, options.includeSources));
}
/**
 * Acknowledges cancellation of the targeted turn immediately. Follow the stream for the terminal
 * outcome.
 */
export async function cancelTurn(client, options) {
    return await client.workflow
        .getHandle(sessionWorkflowId(options))
        .executeUpdate(CANCEL_UPDATE, {
        args: [{ ...(options.turnId !== undefined && { turnId: options.turnId }), ...(options.auth !== undefined && { auth: options.auth }) }],
    });
}
/**
 * Cancels any active turn and clears its conversation while preserving the session, channel, and
 * sandbox.
 */
export async function clearSession(client, ref) {
    const handle = client.workflow.getHandle(sessionWorkflowId(ref));
    if (ref.auth === undefined)
        await handle.executeUpdate(CLEAR_UPDATE);
    else
        await handle.executeUpdate(CLEAR_UPDATE, { args: [{ auth: ref.auth }] });
}
/**
 * Removes the message with the given `id` and everything after it from the conversation, after cancelling
 * any active turn. Send the replacement under a new `id`. Rejects with `RewindUnavailable` when the message is
 * no longer in the conversation.
 */
export async function rewindSession(client, options) {
    await client.workflow.getHandle(sessionWorkflowId(options)).executeUpdate(REWIND_UPDATE, {
        args: [{ messageId: options.messageId, ...(options.auth !== undefined && { auth: options.auth }) }],
    });
}
/** The session's conversation so far, as AI SDK messages. */
export const getMessages = (client, ref) => client.workflow.getHandle(sessionWorkflowId(ref)).query(MESSAGES_QUERY);
/** Reads the recorded sandbox state without opening it. */
export const getSandboxState = (client, ref) => client.workflow.getHandle(sessionWorkflowId(ref)).query(SANDBOX_STATE_QUERY);
const END_SESSION_GRACE_MS = 30_000;
/** Ends the current session and cleans up its sandbox. Reusing the session ID starts a new conversation. */
export async function endSession(client, ref) {
    const handle = client.workflow.getHandle(sessionWorkflowId(ref));
    // Termination stops a workflow without running its cleanup. Cancellation runs it.
    await handle.cancel().catch(ignoreNotFound);
    let timer;
    const closed = await Promise.race([
        handle.result().then(() => true, () => true),
        new Promise((resolve) => {
            timer = setTimeout(() => resolve(false), END_SESSION_GRACE_MS);
        }),
    ]);
    clearTimeout(timer);
    if (!closed)
        await handle.terminate("Session ended").catch(ignoreNotFound);
}
/** Reads recent events without subscribing to the child's stream. */
export function readTask(client, options) {
    return readTaskSnapshot(client, sessionWorkflowId(options), {
        taskId: options.taskId,
        ...(options.cursor !== undefined && { cursor: options.cursor }),
        owner: taskOwner(options.auth ?? null),
    });
}
/** Follows a child from a recorded child.opened event. Resume at the last offset plus one. */
export async function* followTask(client, options) {
    const { child, offset = 0 } = options;
    if (!Number.isSafeInteger(offset) || offset < 0)
        throw new Error("A task stream offset must be a non-negative integer.");
    const { binding } = await boundTask(client, sessionWorkflowId(options), {
        callId: child.owner.callId, childId: child.sessionId, owner: taskOwner(options.auth ?? null),
    });
    const stream = WorkflowStreamClient.create(client, binding.workflowId);
    const decoder = new TextDecoder();
    for await (const item of stream.subscribe([EVENTS_TOPIC, MODEL_TOPIC], offset, { resultType: true })) {
        const event = item.topic === MODEL_TOPIC ? modelOutput(item.data, decoder) : item.data;
        if (event !== undefined)
            yield { offset: item.offset, event };
    }
}
