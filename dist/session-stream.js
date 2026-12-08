import { setTimeout as sleep } from "node:timers/promises";
import { isGrpcCancelledError, isGrpcDeadlineError, isGrpcServiceError, QueryNotRegisteredError, ServiceError, } from "@temporalio/client";
import { WorkflowStreamClient } from "@temporalio/workflow-streams/client";
import { decodePayloadWire } from "@temporalio/workflow-streams/workflow";
import { STREAM_ITEMS_QUERY } from "./types.js";
const CLOSED = new Set(["COMPLETED", "FAILED", "CANCELLED", "TERMINATED", "TIMED_OUT"]);
// The client throws QueryNotRegisteredError for any INVALID_ARGUMENT, a throwing handler too, so match the worker's text.
const unregistered = (error) => error instanceof QueryNotRegisteredError && error.message.includes(`did not register a handler for ${STREAM_ITEMS_QUERY}`);
// A Query needs a worker to answer it. While none polls, it fails at the call's deadline (CANCELLED when the server's
// timer for that deadline ends the call first), or at once after the task queue has gone a while without a poller.
// The poll Update waits for a worker instead, and so does the reader.
const unanswered = (error) => {
    const cause = error instanceof ServiceError ? error.cause : undefined;
    return (isGrpcServiceError(cause) && cause.message.includes("no poller seen")) ||
        isGrpcDeadlineError(cause) || isGrpcCancelledError(cause);
};
const paused = (ms, signal) => sleep(ms, true, { signal }).catch(() => false);
/**
 * Follows a session's stream from `from` through the `streamItems` Query, which spends none of the run's
 * Workflow Updates. It reads again 100 ms after a read that found items. After an empty read it describes
 * the workflow, at a tenth of the time since the last item and between 100 ms and 1 s, and reads only once the
 * history grew. It follows Continue-As-New to the latest run, and ends after it reads the rest of a closed run.
 * An empty `topics` reads every topic. While no worker answers the Query, it waits and reads again, as after an
 * empty read. A worker from before the Query gets the library's poll Updates instead. `signal` ends the read
 * during a wait or a Query, which `return()` cannot do until the next item, and the read gives no item after it.
 */
export async function* readSessionStream(client, workflowId, topics, from, signal) {
    const { payloadConverter } = client.options.loadedDataConverter;
    const latest = client.workflow.getHandle(workflowId);
    let handle = latest;
    let offset = from;
    let lastItemAt = Date.now();
    // A Query sees all the history from before it reached the server, so a read after this description saw at least
    // the history it counts. A description taken after the read can count events that the read missed.
    let seen;
    let quiet = false;
    let closed = false;
    let answered = false;
    while (true) {
        if (quiet) {
            if (!(await paused(Math.min(1_000, Math.max(100, (Date.now() - lastItemAt) / 10)), signal)))
                return;
            const { runId, historyLength, status } = await latest.describe();
            closed = CLOSED.has(status.name);
            if (seen?.runId === runId && seen.historyLength === historyLength) {
                if (closed)
                    return;
                continue;
            }
            seen = { runId, historyLength };
            if (closed)
                handle = client.workflow.getHandle(workflowId, runId);
        }
        if (signal?.aborted)
            return;
        let page;
        try {
            const ask = () => handle.query(STREAM_ITEMS_QUERY, { topics, from_offset: offset });
            page = await (signal === undefined ? ask() : client.connection.withAbortSignal(signal, ask));
        }
        catch (error) {
            if (signal?.aborted)
                return;
            if (unanswered(error)) {
                // Read again after the wait, also when the history did not grow.
                seen = undefined;
                quiet = true;
                continue;
            }
            if (answered || !unregistered(error))
                throw error;
            console.warn(`[teve] ${workflowId} has no ${STREAM_ITEMS_QUERY} Query, so this reader polls with Updates. Deploy the worker first.`);
            yield* WorkflowStreamClient.create(client, workflowId)
                .subscribe(topics.length > 0 ? topics : undefined, offset, { resultType: true });
            return;
        }
        answered = true;
        for (const item of page.items) {
            if (signal?.aborted)
                return;
            yield { topic: item.topic, data: payloadConverter.fromPayload(decodePayloadWire(item.data)), offset: item.offset };
        }
        offset = page.next_offset;
        quiet = page.items.length === 0;
        if (page.more_ready)
            continue;
        if (closed)
            return;
        if (!quiet) {
            lastItemAt = Date.now();
            if (!(await paused(100, signal)))
                return;
        }
    }
}
