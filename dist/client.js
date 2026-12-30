import { TURN_STATE_QUERY } from "./active-turn.js";
import { createHash, randomUUID } from "node:crypto";
import { taskOwner } from "./execution/tasks/table.js";
import { boundTask, readTaskSnapshot } from "./subagents/read.js";
import { WithStartWorkflowOperation, WorkflowNotFoundError, WorkflowUpdateFailedError, } from "@temporalio/client";
import { ApplicationFailure } from "@temporalio/common";
import { WorkflowStreamClient } from "@temporalio/workflow-streams/client";
import { SessionNotActiveError } from "./channels/shims/channel.js";
import { sessionData } from "./session-data.js";
import { identified, principalTuple, responseSignature, } from "./interactions.js";
import { clientJson, clientToolDeclarations } from "./client-tool-schema.js";
import { readSessionStream } from "./session-stream.js";
import { CLIENT_TOOL_CLAIM_HEX, clientToolResultKind, createToolClaim } from "./shared.js";
import { ANSWER_UPDATE, CANCEL_UPDATE, CLEAR_UPDATE, EMIT_DATA_UPDATE, COMPACT_UPDATE, CLAIM_TOOL_UPDATE, SUBMIT_TOOL_RESULT_UPDATE, WITHDRAW_UPDATE, DEFAULT_TASK_QUEUE, EVENTS_QUERY, EVENTS_TOPIC, MESSAGE_UPDATE, MESSAGES_QUERY, MODEL_RESTART, PENDING_INTERACTIONS_QUERY, RESPOND_UPDATE, MODEL_TOPIC, SANDBOX_STATE_QUERY, SESSION_WORKFLOW, workflowIdOfSession, } from "./types.js";
export { channelFileUrl } from "./file-ref.js";
function modelOutput(data, decoder, reasoning = false) {
    const part = JSON.parse(decoder.decode(data));
    if (part.type === "text-delta" && part.delta)
        return { type: "text.delta", text: part.delta };
    if (part.type === "reasoning-delta" && part.delta && reasoning)
        return { type: "reasoning.delta", text: part.delta };
    if (part.type === MODEL_RESTART)
        return { type: "text.reset" };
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
async function beforeAbort(client, signal, run) {
    if (signal === undefined)
        return await run();
    signal.throwIfAborted();
    try {
        return await client.connection.withAbortSignal(signal, run);
    }
    catch (error) {
        signal.throwIfAborted();
        throw error;
    }
}
async function* readTurn(client, workflowId, offset, begins, options = {}, signal, deliveryId, runId) {
    const decoder = new TextDecoder();
    let begun = begins === undefined;
    for await (const item of readSessionStream(client, workflowId, [EVENTS_TOPIC, MODEL_TOPIC], offset, signal, runId)) {
        if (item.topic === MODEL_TOPIC) {
            if (!begun)
                continue;
            const output = modelOutput(item.data, decoder, options.includeReasoning);
            if (output !== undefined && (output.type !== "source" || options.includeSources))
                yield output;
            continue;
        }
        const published = item.data;
        if (published.type === "cancel.ignored" || published.type === "compact.delivery")
            continue;
        if (published.type === "message.withdrawn") {
            if (begun || published.id !== deliveryId)
                continue;
            yield { type: "turn.cancelled", id: published.id };
            return;
        }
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
/** The event that a turn's outcome ends a reader with. */
function outcomeEvent(outcome) {
    switch (outcome.type) {
        case "reply": {
            const { type: _type, ...ended } = outcome;
            return { type: "turn.end", ...ended };
        }
        case "error": {
            const { type: _type, ...error } = outcome;
            return { type: "turn.error", ...error };
        }
        case "cancelled":
            return { type: "turn.cancelled" };
        case "question": {
            const { type: _type, ...asked } = outcome;
            return { type: "question.asked", ...asked };
        }
        case "awaiting-input": {
            const { type: _type, ...paused } = outcome;
            return { type: "turn.paused", ...paused };
        }
        case "sign-in": {
            const { type: _type, ...asked } = outcome;
            return { type: "signin.asked", ...asked };
        }
    }
}
/** The offset of the first event at or after `offset` in the session's stream that `mine` matches. */
async function streamOffsetOf(client, workflowId, offset, deliveryId, mine) {
    const handle = client.workflow.getHandle(workflowId);
    for (let from = offset;;) {
        const page = await handle.query(EVENTS_QUERY, from);
        const found = page.events.find(([, event]) => event.type === "message.withdrawn" ? event.id === deliveryId : event.type !== "cancel.ignored" && event.type !== "compact.delivery" && mine(event));
        if (found !== undefined)
            return found[0];
        if (page.next >= page.end || page.next <= from)
            return undefined;
        from = page.next;
    }
}
/**
 * Yields the turn that `read` reads, and stops the reader when the send fails or the caller leaves. A repeated send
 * reads with the reader that `repeated` gives instead.
 */
async function* turnOutputs(update, read, repeated, signal) {
    const reader = (read) => read(signal === undefined ? reading.signal : AbortSignal.any([reading.signal, signal]));
    let reading = new AbortController();
    let outputs = reader(read);
    const stop = () => {
        reading.abort();
        void outputs.return(undefined).catch(() => undefined);
    };
    const failed = update.result().then(() => undefined, (error) => ({ error: refusal(error) }));
    const never = new Promise(() => { });
    let repeat = (repeated ?? never).then((read) => (read === undefined ? never : { read }));
    try {
        while (true) {
            const next = outputs.next();
            const failureOrNext = async () => (await failed) ?? (await next);
            const first = await Promise.race([next, failureOrNext(), repeat]);
            if ("read" in first) {
                stop();
                reading = new AbortController();
                outputs = reader(first.read);
                repeat = never;
                continue;
            }
            if ("error" in first)
                throw first.error;
            if (first.done) {
                signal?.throwIfAborted();
                const failure = await failed;
                if (failure !== undefined)
                    throw failure.error;
                return;
            }
            yield first.value;
        }
    }
    finally {
        stop();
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
        ...(options.ephemeralContext !== undefined && { ephemeralContext: options.ephemeralContext }),
        ...(options.turnPolicy !== undefined && { turnPolicy: options.turnPolicy }),
        ...(options.files !== undefined && { files: options.files }),
        ...(options.auth != null && { auth: options.auth }),
        ...(options.history !== undefined && { history: options.history }),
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
    const { offset, update } = await beforeAbort(client, options.signal, async () => {
        const description = await client.workflow.getHandle(workflowId).describe().catch(ignoreNotFound);
        const offset = description?.status.name === "RUNNING" ? await stream.getOffset() : 0;
        options.signal?.throwIfAborted();
        return { offset, update: await startMessage(client, workflowId, options, message) };
    });
    let begun = false;
    const mine = (event) => ((event.type === "message.user" || event.type === "message.reply") && event.id === message.id) ||
        (event.type === "response.submitted" && event.deliveryId === message.id);
    const begins = (event) => (begun ||= mine(event));
    const readFrom = (from) => (signal) => readTurn(client, workflowId, from, begins, options, signal, message.id, update.workflowRunId);
    // A repeated ID gets the first send's outcome while its message is before `offset` or gone with an earlier run.
    // A new message is in the stream before its outcome, so a reader that lags behind still reads its turn. A failed
    // Query counts as no message, so the outcome is never lost. A message that submitMessage admitted has no outcome:
    // its turn is read from its message, or from `offset` while the message waits to start it.
    const repeated = options.deliveryId === undefined ? undefined : update.result().then(async (outcome) => {
        if (begun)
            return undefined;
        const admitted = outcome.type === "admitted";
        const at = await streamOffsetOf(client, workflowId, admitted ? 0 : offset, message.id, mine).catch(() => undefined);
        if (admitted)
            return at === undefined || at >= offset ? undefined : readFrom(at);
        if (at !== undefined)
            return undefined;
        const event = outcomeEvent(outcome);
        return async function* () { yield event; };
    }, () => undefined);
    yield* turnOutputs(update, readFrom(offset), repeated, options.signal);
}
/** Durably admits a message and releases its Update slot before the turn completes. */
export async function submitMessage(client, options) {
    const message = { ...messageInput(options), admissionOnly: true };
    const update = await startMessage(client, sessionWorkflowId(options), options, message);
    await update.result().catch((error) => { throw refusal(error); });
    return { deliveryId: message.id };
}
export async function* streamTurn(client, ref, offset, deliveryId, options = {}) {
    const begins = deliveryId === undefined ? undefined : (event) => ((event.type === "message.user" || event.type === "message.reply") && event.id === deliveryId) ||
        (event.type === "response.submitted" && event.deliveryId === deliveryId);
    const workflowId = sessionWorkflowId(ref);
    for (let begun = false, read; !begun;) {
        const { runId } = await beforeAbort(client, options.signal, () => client.workflow.getHandle(workflowId).describe());
        if (runId === read)
            return;
        read = runId;
        for await (const output of readTurn(client, workflowId, offset, begins, options, options.signal, deliveryId, runId)) {
            begun = true;
            yield output;
        }
        options.signal?.throwIfAborted();
    }
}
/** Returns the current durable stream offset. Capture it before submitting a response. */
export function sessionStreamOffset(client, ref) {
    return WorkflowStreamClient.create(client, sessionWorkflowId(ref)).getOffset();
}
export async function emitData(client, options) {
    const data = sessionData(options);
    const handle = client.workflow.getHandle(sessionWorkflowId(options));
    try {
        const { raw, status } = await handle.describe();
        const firstExecutionRunId = raw.workflowExecutionInfo?.firstRunId;
        if (status.name !== "RUNNING")
            throw new SessionNotActiveError();
        if (!firstExecutionRunId)
            throw new Error("Temporal did not return the first execution run ID.");
        await handle.executeUpdate(EMIT_DATA_UPDATE, {
            args: [{ data, firstExecutionRunId, ...(options.auth !== undefined && { auth: options.auth }) }],
        });
    }
    catch (error) {
        if (error instanceof WorkflowNotFoundError ||
            (error instanceof WorkflowUpdateFailedError && error.cause instanceof ApplicationFailure && error.cause.type === "SessionNotActive")) {
            throw new SessionNotActiveError();
        }
        throw refusal(error);
    }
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
    const input = {
        deliveryId: options.deliveryId ?? randomUUID(), answers: options.answers, auth: options.auth,
        ...(options.ephemeralContext !== undefined && { ephemeralContext: options.ephemeralContext }),
    };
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
    const { offset, update } = await beforeAbort(client, options.signal, async () => {
        const offset = await stream.getOffset();
        options.signal?.throwIfAborted();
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
        return { offset, update };
    });
    const read = (signal) => readTurn(client, workflowId, offset, undefined, options, signal, undefined, update.workflowRunId);
    yield* turnOutputs(update, read, undefined, options.signal);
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
export async function withdrawMessage(client, options) {
    return await client.workflow
        .getHandle(sessionWorkflowId(options))
        .executeUpdate(WITHDRAW_UPDATE, {
        args: [{ deliveryId: options.deliveryId, ...(options.auth !== undefined && { auth: options.auth }) }],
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
export async function getTurnState(client, ref) {
    const handle = client.workflow.getHandle(sessionWorkflowId(ref));
    return (await handle.query(TURN_STATE_QUERY).catch(ignoreNotFound)) ?? { status: "idle" };
}
export async function compactSession(client, ref) {
    await client.workflow.getHandle(sessionWorkflowId(ref)).executeUpdate(COMPACT_UPDATE, {
        args: [{ auth: ref.auth }],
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
    const decoder = new TextDecoder();
    for await (const item of readSessionStream(client, binding.workflowId, [EVENTS_TOPIC, MODEL_TOPIC], offset)) {
        const event = item.topic === MODEL_TOPIC ? modelOutput(item.data, decoder) : item.data;
        if (event !== undefined)
            yield { offset: item.offset, event };
    }
}
