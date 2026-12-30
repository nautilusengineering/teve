import { Context } from "@temporalio/activity";
import { ApplicationFailure } from "@temporalio/common";
import { z } from "zod";
import { TEVE_CREATE_OPERATION_ID, TEVE_CREATE_OPERATION_PATH, TEVE_CREATE_OPERATION_SCOPE } from "../http-client.js";
import { readBoundedRequestBytes } from "../channels/server.js";
import { digest } from "../dynamic-step.js";
import { TASK_RESULTS_MAX_BYTES, truncateTaskResult } from "../execution/tasks/render.js";
import { taskOwner } from "../execution/tasks/table.js";
import { addTokenUsage, ZERO_USAGE } from "../session-budget.js";
import { utf8Length } from "../shared.js";
import { ClientError } from "../vendor/eve/client/client-error.js";
import { followStreamLines } from "../vendor/eve/client/open-stream.js";
import { Client } from "../vendor/eve/client/client.js";
import { createEveSessionCancelRoutePath, createEveSessionEndRoutePath, createEveSessionRoutePath, createEveSessionStreamRoutePath, EVE_SESSION_ROUTE_PATH, } from "../vendor/eve/protocol/routes.js";
import { usage } from "../vendor/eve/protocol/session-events/common.js";
import { contentSchemas } from "../vendor/eve/protocol/session-events/families/content.js";
import { deliverySchemas } from "../vendor/eve/protocol/session-events/families/delivery.js";
import { sessionSchemas } from "../vendor/eve/protocol/session-events/families/session.js";
import { turnSchemas } from "../vendor/eve/protocol/session-events/families/turn.js";
import { usageSchemas } from "../vendor/eve/protocol/session-events/families/usage.js";
import { EVE_SESSION_ID_HEADER } from "../vendor/eve/protocol/session-http.js";
import { validChildBinding } from "../execution/tasks/path.js";
const remoteUsage = usageSchemas["usage.recorded"].extend({
    data: z.object({
        usage: usage.extend({ marketCostUsd: z.number().finite().nonnegative().optional() }),
    }),
});
const remoteFact = z.union([
    contentSchemas["content.completed"], deliverySchemas["delivery.consumed"], deliverySchemas["delivery.settled"],
    sessionSchemas["session.ended"], turnSchemas["turn.paused"], turnSchemas["turn.settled"], remoteUsage,
]);
function assertParent(binding) {
    if (binding.parent.sessionId !== Context.current().info.workflowExecution?.workflowId ||
        !validChildBinding(binding, binding.workflowId)) {
        throw ApplicationFailure.nonRetryable("Invalid HTTP subagent binding.");
    }
}
async function headersFor(definition) {
    try {
        const configured = typeof definition.headers === "function" ? await definition.headers() : definition.headers;
        const authorized = definition.auth === undefined ? undefined : (await definition.auth()).headers;
        const headers = new Headers();
        for (const source of [configured, authorized]) {
            for (const [name, value] of Object.entries(source ?? {})) {
                if (typeof value !== "string")
                    throw new TypeError();
                headers.set(name, value);
            }
        }
        return headers;
    }
    catch {
        throw ApplicationFailure.nonRetryable("Remote agent request credentials could not be resolved.");
    }
}
async function destinationFor(definition, expected) {
    let url;
    try {
        url = new URL((typeof definition.url === "function" ? await definition.url() : definition.url).trim());
        if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || url.hash || url.search) {
            throw new TypeError();
        }
    }
    catch {
        throw ApplicationFailure.nonRetryable("The authored remote agent URL must be an HTTP(S) base URL without credentials, query, or fragment.");
    }
    const baseUrl = url.toString();
    const destination = digest(JSON.stringify([baseUrl, definition.path]));
    if (expected !== undefined && expected.destination !== destination) {
        throw ApplicationFailure.nonRetryable("The remote agent destination changed after the session opened.");
    }
    return { baseUrl, destination };
}
function identityOnly(auth) {
    const { authenticator, principalId, principalType, issuer, subject, attributes } = auth;
    return { authenticator, principalId, principalType, issuer, subject, attributes };
}
const receiptId = (value) => typeof value === "string" && value.length > 0 && value.length <= 256 && !/[\u0000-\u0020\u007f]/.test(value);
const operationIdFor = (binding) => `teve_${digest(JSON.stringify(["remote-create", binding.parentRunId, binding.taskId]))}`;
async function receiptOf(response) {
    try {
        const bytes = await readBoundedRequestBytes(response, 4096);
        return bytes === undefined ? undefined : JSON.parse(bytes.toString("utf8"));
    }
    catch {
        return undefined;
    }
}
export function remoteActivities(registry, checkedOffering) {
    const definitionOf = (parent, agent) => {
        const definition = registry.get(parent).httpAgents?.get(agent);
        if (definition === undefined)
            throw ApplicationFailure.nonRetryable("This HTTP subagent is no longer available.");
        return definition;
    };
    const checkedDefinition = async (agent, admission, request) => {
        assertParent(admission.binding);
        const parent = request.offering === undefined ? registry.get(request.agent) : await checkedOffering(request);
        const program = parent.manifest.tools.some(({ name, workflow }) => name === request.tool && workflow === "program");
        const target = parent.manifest.tasks?.targets.find((candidate) => candidate.agent === agent && candidate.remoteHttp &&
            (program || (candidate.exposed && candidate.name === request.tool)));
        if (!target || (parent.manifest.tasks?.dynamic && (!request.offering ||
            taskOwner(request.turn?.auth ?? null) !== taskOwner(admission.auth)))) {
            throw ApplicationFailure.nonRetryable("This HTTP subagent is no longer available.");
        }
        return definitionOf(request.agent, agent);
    };
    return {
        async probeRemoteCreate(agent, admission, request) {
            const definition = await checkedDefinition(agent, admission, request);
            if (definition.path !== EVE_SESSION_ROUTE_PATH)
                return undefined;
            const { baseUrl, destination } = await destinationFor(definition);
            const headers = await headersFor(definition);
            headers.set(TEVE_CREATE_OPERATION_ID, operationIdFor(admission.binding));
            try {
                const response = await new Client({ baseUrl }).fetch(TEVE_CREATE_OPERATION_PATH, {
                    headers, signal: AbortSignal.any([Context.current().cancellationSignal, AbortSignal.timeout(3_000)]),
                });
                const scope = response.headers.get(TEVE_CREATE_OPERATION_SCOPE);
                void response.body?.cancel().catch(() => undefined);
                if (response.status === 204 && scope !== null && /^[a-f0-9]{64}$/.test(scope))
                    return { destination, scope };
            }
            catch {
                Context.current().cancellationSignal.throwIfAborted();
            }
        },
        async admitRemoteChild(agent, admission, request, session, create) {
            const definition = await checkedDefinition(agent, admission, request);
            const durable = create !== undefined && create !== false;
            const { baseUrl, destination } = await destinationFor(definition, durable ? create : session);
            const client = new Client({ baseUrl });
            const auth = admission.auth;
            const initiator = session === undefined ? admission.turnAuth?.initiator : undefined;
            const message = session !== undefined ? admission.message : [
                `You are the subagent "${agent.split("/").at(-1)}".`,
                `Description: ${definition.description.trim()}`,
                "",
                "The caller delegated the following task to you. Complete it and return the result directly. The caller may send follow-up messages after you answer.",
                "",
                "Caller message:",
                admission.message,
            ].join("\n");
            const body = {
                message: admission.files?.length ? [
                    { type: "text", text: message },
                    ...admission.files.map(({ url, mediaType, filename }) => ({ type: "file", data: url, mediaType, filename })),
                ] : message,
                ...(session === undefined && { capabilities: { requestInput: false } }),
                ...(definition.forwardPrincipal && auth && auth.principalType !== "anonymous" && {
                    forwardedPrincipal: {
                        current: identityOnly(auth),
                        ...(initiator && initiator.principalType !== "anonymous" && { initiator: identityOnly(initiator) }),
                    },
                }),
                ...(session !== undefined && { idempotencyKey: `teve_${admission.binding.taskId}_${admission.sequence}` }),
                ...(admission.outputSchema !== undefined && { outputSchema: admission.outputSchema }),
            };
            const action = session === undefined ? "create-session" : "continue-session";
            const path = durable ? TEVE_CREATE_OPERATION_PATH :
                session === undefined ? definition.path : createEveSessionRoutePath(session.sessionId);
            const operationId = session === undefined && create !== undefined ? operationIdFor(admission.binding) : undefined;
            const signal = Context.current().cancellationSignal;
            const uncertain = (message) => durable ? ApplicationFailure.retryable(message) : ApplicationFailure.nonRetryable(message);
            const post = async (id) => {
                const headers = await headersFor(definition);
                headers.set("content-type", "application/json");
                if (durable)
                    headers.set(TEVE_CREATE_OPERATION_SCOPE, create.scope);
                try {
                    return await client.fetch(path, {
                        method: "POST", headers, body: JSON.stringify(id === undefined ? body : { ...body, operationId: id }),
                        signal: durable ? AbortSignal.any([signal, AbortSignal.timeout(7_000)]) : signal,
                    });
                }
                catch {
                    signal.throwIfAborted();
                    throw uncertain(`Remote agent "${request.tool}" ${action} request failed. The outcome is unknown.`);
                }
            };
            let response = await post(operationId);
            if (!durable && operationId !== undefined && response.status === 400) {
                const rejected = (await receiptOf(response))?.error;
                if (rejected === "operationId requires an authenticated principal." ||
                    (typeof rejected === "string" && rejected.startsWith("Unknown field 'operationId'. Accepted fields: "))) {
                    response = await post();
                }
            }
            if (!response.ok) {
                void response.body?.cancel().catch(() => undefined);
                const message = `Remote agent "${request.tool}" ${action} request failed with HTTP ${response.status}.`;
                if (response.status >= 500)
                    throw uncertain(`${message} The outcome is unknown.`);
                const earlierAttempt = durable && Context.current().info.attempt > 1;
                throw ApplicationFailure.nonRetryable(earlierAttempt ? `${message} The outcome is unknown.` : message);
            }
            const receipt = await receiptOf(response);
            if (receipt?.ok !== true || !receiptId(receipt.sessionId) || !receiptId(receipt.deliveryId) ||
                receipt.sessionId === "." || receipt.sessionId === ".." || (durable && response.status !== 202) ||
                (session !== undefined && receipt.sessionId !== session.sessionId)) {
                throw uncertain(`Remote agent "${request.tool}" returned an invalid delivery receipt. The outcome is unknown.`);
            }
            return { sessionId: receipt.sessionId, deliveryId: receipt.deliveryId, destination };
        },
        async waitRemoteChild(parent, agent, binding, delivery, next) {
            assertParent(binding);
            const activity = Context.current();
            const definition = definitionOf(parent, agent);
            const { baseUrl } = await destinationFor(definition, delivery);
            const resumed = activity.info.heartbeatDetails;
            const checkpoint = resumed?.sessionId === delivery.sessionId && resumed.deliveryId === delivery.deliveryId ? resumed : {
                sessionId: delivery.sessionId, deliveryId: delivery.deliveryId, next, parts: [],
            };
            const complete = (outcome) => ({
                outcome, next: checkpoint.next, ...(checkpoint.usage !== undefined && { usage: checkpoint.usage }),
            });
            const heartbeat = () => activity.heartbeat(checkpoint);
            const timer = setInterval(heartbeat, 1_000);
            heartbeat();
            try {
                for await (const { line, position } of followStreamLines({
                    baseUrl, path: createEveSessionStreamRoutePath(delivery.sessionId), startIndex: checkpoint.next,
                    resolveHeaders: () => headersFor(definition), signal: activity.cancellationSignal, redirect: "error",
                    reconnect: false, onPosition: (index) => { checkpoint.next = Math.max(index, checkpoint.next); },
                    onOpen: (headers) => {
                        const received = headers.get(EVE_SESSION_ID_HEADER);
                        if (received !== null && received !== delivery.sessionId) {
                            throw ApplicationFailure.nonRetryable("The remote agent returned a different session stream.");
                        }
                    },
                })) {
                    if (line === undefined)
                        throw new Error("Incomplete remote session stream record.");
                    if (!("facts" in line))
                        continue;
                    checkpoint.next = position + 1;
                    for (const raw of line.facts) {
                        const parsed = remoteFact.safeParse(raw);
                        if (!parsed.success)
                            continue;
                        const fact = parsed.data;
                        if (fact.type === "session.ended") {
                            return complete({ type: "error", message: "The remote session ended before returning a result." });
                        }
                        if (fact.type === "delivery.consumed" && fact.data.deliveryId === delivery.deliveryId) {
                            checkpoint.turnId = fact.data.turnId;
                        }
                        if (fact.type === "delivery.settled" && fact.data.deliveryId === delivery.deliveryId && fact.data.outcome === "ignored") {
                            return complete({ type: "error", message: "The remote session did not consume the request." });
                        }
                        if (checkpoint.turnId === undefined)
                            continue;
                        if (fact.type === "usage.recorded" && fact.scope?.turnId === checkpoint.turnId) {
                            checkpoint.usage = addTokenUsage(checkpoint.usage ?? ZERO_USAGE, fact.data.usage);
                        }
                        if (fact.type === "content.completed" && fact.scope?.turnId === checkpoint.turnId && fact.data.phase === "reply" &&
                            (fact.data.kind === "text" || fact.data.kind === "result") && fact.data.value !== undefined) {
                            const value = fact.data.kind === "text" && typeof fact.data.value === "string"
                                ? truncateTaskResult(fact.data.value) : fact.data.value;
                            checkpoint.parts.push([fact.data.partId, fact.data.kind === "text" ? "text" : "result", value]);
                            if (utf8Length(JSON.stringify(checkpoint.parts)) > TASK_RESULTS_MAX_BYTES) {
                                return complete({ type: "error", message: "The remote reply exceeded the delegated result limit." });
                            }
                        }
                        if (fact.type === "turn.paused" && fact.data.turnId === checkpoint.turnId) {
                            return complete({ type: "error", message: "The remote turn needs an interaction. Remote interactions are unavailable." });
                        }
                        if (fact.type === "turn.settled" && fact.data.turnId === checkpoint.turnId) {
                            const parts = (fact.data.reply ?? []).flatMap((id) => {
                                const part = checkpoint.parts.find(([part]) => part === id);
                                return part === undefined ? [] : [part];
                            });
                            const result = parts.find(([, kind]) => kind === "result");
                            const outcome = fact.data.outcome === "cancelled" ? { type: "cancelled" } :
                                fact.data.outcome !== "completed" ? { type: "error", message: "The remote agent's turn failed." } :
                                    result ? { type: "reply", text: "", data: result[2] } :
                                        { type: "reply", text: parts.flatMap(([, kind, value]) => kind === "text" && typeof value === "string" ? [value] : []).join("\n") };
                            return complete(outcome);
                        }
                    }
                    heartbeat();
                }
                activity.cancellationSignal.throwIfAborted();
            }
            catch (error) {
                activity.cancellationSignal.throwIfAborted();
                if (error instanceof ApplicationFailure)
                    throw error;
                if (error instanceof ClientError && error.status < 500 && error.status !== 429) {
                    throw ApplicationFailure.nonRetryable(`Remote agent stream request failed with HTTP ${error.status}.`);
                }
            }
            finally {
                clearInterval(timer);
            }
            throw ApplicationFailure.retryable("The remote agent stream disconnected before returning a result.");
        },
        async closeRemoteChild(parent, agent, binding, remote, cancel) {
            assertParent(binding);
            const definition = definitionOf(parent, agent);
            const { baseUrl } = await destinationFor(definition, remote);
            const client = new Client({ baseUrl });
            const post = async (path) => {
                try {
                    const response = await client.fetch(path, {
                        method: "POST", headers: await headersFor(definition), signal: AbortSignal.timeout(4_000),
                    });
                    void response.body?.cancel().catch(() => undefined);
                    return response.ok || response.status === 404 || response.status === 409;
                }
                catch {
                    return false;
                }
            };
            if (cancel)
                await post(createEveSessionCancelRoutePath(remote.sessionId));
            if (!await post(createEveSessionEndRoutePath(remote.sessionId))) {
                throw ApplicationFailure.retryable("The remote agent session could not be ended.");
            }
        },
    };
}
