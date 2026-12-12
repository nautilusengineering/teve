import { randomUUID } from "node:crypto";
import { WithStartWorkflowOperation, WorkflowNotFoundError, } from "@temporalio/client";
import { WorkflowStreamClient } from "@temporalio/workflow-streams/client";
import { sessionWorkflowId } from "../client.js";
import { readSessionStream } from "../session-stream.js";
import { createLogger } from "../sandbox/shims/logging.js";
import { emitToSubscriptionRoute } from "../subscriptions/client.js";
import { checkEventInput, closestEventsHint, readEventCatalog } from "../subscriptions/events.js";
import { ANSWER_UPDATE, DEFAULT_TASK_QUEUE, EVENTS_TOPIC, MODEL_TOPIC, MESSAGE_UPDATE, OPEN_QUESTION_QUERY, SESSION_WORKFLOW, } from "../types.js";
import { EVE_SESSION_ROUTE_PATH } from "../vendor/eve/protocol/routes.js";
import { localDev, placeholderAuth, vercelOidc } from "../vendor/eve/public/channels/auth.js";
import { validateSessionHistory } from "../vendor/eve/shared/session-history.js";
import { sessionEvents } from "./deliver.js";
import { eveChannel } from "./eve.js";
import { messageParts, sessionOperations, withSessionHost } from "./session.js";
import { attachRouteSessionCreator, channelDefinition, SessionNotActiveError, } from "./shims/channel.js";
const log = createLogger("channels");
export const EVE_CHANNEL = "eve";
const DEFAULT_EVE_CHANNEL = channelDefinition(eveChannel({ auth: [vercelOidc(), localDev(), placeholderAuth()] }));
const servesSessions = (definition) => definition.routes.some((route) => route.method === "POST" && route.path === EVE_SESSION_ROUTE_PATH);
function delivery(client, sessionId, deliveryId, update, turn) {
    return {
        sessionId,
        deliveryId,
        stream() {
            const items = readSessionStream(client, sessionId, [EVENTS_TOPIC, MODEL_TOPIC], turn.offset);
            const events = sessionEvents({ sessionId, turnId: deliveryId, channel: { name: "", offset: turn.offset }, ...(turn.begins && { begins: turn.begins }) }, items);
            return events;
        },
        async result() {
            const outcome = await update.result();
            return {
                deliveryId,
                sessionId,
                sessionEnded: false,
                reply: outcome.type === "reply" ? outcome.text : undefined,
                data: outcome.type === "reply" ? outcome.data : undefined,
                interactions: [],
                ...(outcome.type === "error"
                    ? { outcome: "failed", status: "failed", error: { code: "TURN_FAILED", message: outcome.message } }
                    : outcome.type === "cancelled"
                        ? { outcome: "cancelled", status: "cancelled" }
                        : { outcome: "completed", status: outcome.type === "reply" ? "completed" : "waiting" }),
            };
        },
    };
}
const path = (value) => (value.length > 1 ? value.replace(/\/$/, "") : value);
/**
 * The values of a route's `:name` segments in a request's path, or undefined
 * when the path is not the route's. Like eve, it decodes a value but leaves an
 * encoded `/` or `\` as it is, so no value gains a path separator.
 */
function matchPath(route, pathname) {
    const wanted = path(route).split("/");
    const given = path(pathname).split("/");
    if (wanted.length !== given.length)
        return undefined;
    const params = {};
    for (const [index, segment] of wanted.entries()) {
        const value = given[index];
        if (!segment.startsWith(":")) {
            if (segment !== value)
                return undefined;
            continue;
        }
        if (value === "")
            return undefined;
        try {
            params[segment.slice(1)] = decodeURIComponent(value.replace(/%(2f|5c)/gi, "%25$1"));
        }
        catch {
            return undefined;
        }
    }
    return params;
}
/**
 * A response's body is read after its route returned. This keeps each read
 * inside the route's scope, where the code that streams the body finds its
 * session host.
 */
function scoped(host, response) {
    if (response.body === null)
        return response;
    const reader = response.body.getReader();
    const body = new ReadableStream({
        pull: (controller) => withSessionHost(host, async () => {
            const chunk = await reader.read();
            if (chunk.done)
                controller.close();
            else
                controller.enqueue(chunk.value);
        }),
        cancel: (reason) => withSessionHost(host, () => reader.cancel(reason)),
    });
    return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
}
export function channelFrom(host, agent, channel, schedule) {
    const { registry, client, taskQueue } = host;
    return (address) => {
        const workflowId = sessionWorkflowId({ agent, session: `${channel}:${address}` });
        return {
            async send(message, sent = {}) {
                const policy = sent.turnPolicy ?? registry.get(agent).channels.get(channel)?.turnPolicy;
                const history = validateSessionHistory(sent.history);
                const input = {
                    id: sent.idempotencyKey ?? randomUUID(),
                    ...messageParts(message, { agent, channel }),
                    channel: { name: channel, state: sent.state, auth: sent.auth ?? null },
                    ...(sent.context !== undefined && { context: sent.context }),
                    ...(sent.ephemeralContext !== undefined && { ephemeralContext: sent.ephemeralContext }),
                    ...(policy !== undefined && { turnPolicy: policy }),
                    ...(schedule !== undefined && { schedule }),
                    ...(history !== undefined && history.length > 0 && { history }),
                    ...(sent.outputSchema !== undefined && { outputSchema: sent.outputSchema }),
                };
                const update = await client.workflow.startUpdateWithStart(MESSAGE_UPDATE, {
                    args: [input],
                    updateId: input.id,
                    waitForStage: "ACCEPTED",
                    startWorkflowOperation: new WithStartWorkflowOperation(SESSION_WORKFLOW, {
                        workflowId,
                        taskQueue,
                        args: [{ agent }],
                        workflowIdConflictPolicy: "USE_EXISTING",
                        ...(sent.title !== undefined && { staticSummary: sent.title }),
                    }),
                });
                return delivery(client, workflowId, input.id, update, { offset: 0, begins: [input.id] });
            },
            async respond(answers, responded) {
                const [answer] = answers;
                if (answer === undefined)
                    throw new Error("respond() requires at least one answer.");
                const handle = client.workflow.getHandle(workflowId);
                const open = await handle.query(OPEN_QUESTION_QUERY).catch((error) => {
                    if (error instanceof WorkflowNotFoundError)
                        return null;
                    throw error;
                });
                if (open !== answer.interactionId) {
                    throw new SessionNotActiveError("The session does not wait for an answer to this question.");
                }
                const input = {
                    callId: answer.interactionId,
                    answer: answer.optionId ?? answer.text ?? "",
                    channel: { name: channel, state: responded.state, auth: responded.auth },
                };
                const offset = await WorkflowStreamClient.create(client, workflowId).getOffset();
                const update = await handle.startUpdate(ANSWER_UPDATE, {
                    args: [input],
                    waitForStage: "ACCEPTED",
                });
                return delivery(client, workflowId, answer.interactionId, update, { offset });
            },
        };
    };
}
/** Returns an HTTP request handler for the project's channels and their outbound delivery API. */
export function createChannelHandler(options) {
    const { registry, client } = options;
    const taskQueue = options.taskQueue ?? DEFAULT_TASK_QUEUE;
    const pending = new Set();
    const channelsOf = (agent) => {
        const channels = registry.channelsFor(agent);
        if (options.devAgent === undefined)
            return channels;
        if (agent !== options.devAgent)
            return new Map([...channels].filter(([, definition]) => !servesSessions(definition)));
        if ([...channels.values()].some(servesSessions))
            return channels;
        return new Map([[EVE_CHANNEL, DEFAULT_EVE_CHANNEL], ...channels]);
    };
    const describe = async (agent) => {
        const { manifest, skills } = registry.get(agent);
        return {
            name: manifest.name,
            tools: manifest.tools.map((tool) => ({
                name: tool.name,
                description: tool.description,
                inputSchema: tool.inputSchema,
                approval: false,
            })),
            skills: skills
                .map(({ name, description }) => ({ name, description }))
                .toSorted((a, b) => a.name.localeCompare(b.name)),
        };
    };
    const from = (agent, channel) => channelFrom({ registry, client, taskQueue }, agent, channel);
    const emit = async ({ agent, channel, event, input, occurrence }) => {
        const subscriptions = channelsOf(agent).get(channel)?.experimental?.subscriptions;
        if (subscriptions === undefined)
            throw new Error(`Channel "${channel}" of agent "${agent}" does not declare subscriptions.`);
        const catalog = await readEventCatalog(subscriptions.catalog);
        const definition = catalog.find(({ name }) => name === event);
        if (definition === undefined) {
            throw new Error(`Channel "${channel}" does not declare event "${event}".${closestEventsHint(event, catalog)}`);
        }
        return emitToSubscriptionRoute(client, {
            agent, channelName: channel, event, input: await checkEventInput(definition, input), occurrence,
        });
    };
    const find = (method, pathname) => {
        for (const agent of registry.names()) {
            for (const [channel, definition] of channelsOf(agent)) {
                for (const route of definition.routes) {
                    const params = route.method === method ? matchPath(route.path, pathname) : undefined;
                    if (params !== undefined)
                        return { agent, channel, route, params };
                }
            }
        }
        return undefined;
    };
    const handler = async (request, info) => {
        const found = find(request.method, new URL(request.url).pathname);
        if (found === undefined)
            return undefined;
        let checkedAgent;
        const loaded = () => checkedAgent ??= registry.get(found.agent);
        const host = {
            client, agent: found.agent, channel: found.channel, taskQueue,
            get allowClientTools() { return loaded().manifest.allowClientTools; },
            get claudeCode() { return loaded().manifest.harness === "claude-code"; },
            get runtimeInteractions() {
                const { manifest, hasDynamicTools } = loaded();
                return hasDynamicTools === true || manifest.tasks !== undefined || manifest.dynamicDefinitions !== undefined;
            },
            get protectedInteractions() {
                const agent = loaded().manifest;
                return agent.approval === true || agent.tools.some((tool) => tool.approval || tool.clientOutputSchema !== undefined);
            },
        };
        const sessions = sessionOperations(host);
        const args = attachRouteSessionCreator({
            from: from(found.agent, found.channel),
            attachSession: sessions.attachSession,
            resolveSession: sessions.resolveSession,
            describe: () => describe(found.agent),
            params: found.params,
            requestIp: info?.ip ?? null,
            experimental: {
                subscriptions: {
                    emit: (event, input, occurrence) => emit({ agent: found.agent, channel: found.channel, event, input, occurrence }),
                },
            },
            waitUntil(task) {
                const settled = task
                    .catch((error) => log.error("work that a channel route started failed", { error }))
                    .finally(() => pending.delete(settled));
                pending.add(settled);
            },
        }, sessions.createSession);
        return scoped(host, await withSessionHost(host, () => found.route.handler(request, args)));
    };
    return Object.assign(handler, {
        emit,
        async settled() {
            while (pending.size > 0)
                await Promise.all([...pending]);
        },
        async receive({ agent, channel, message, target, ...sent }) {
            const definition = registry.get(agent).channels.get(channel);
            if (definition?.receive === undefined) {
                throw new Error(`Agent "${agent}" has no channel "${channel}" that can start a conversation.`);
            }
            return await definition.receive({ message, target, ...sent }, { from: from(agent, channel) });
        },
        routes: () => registry.names().flatMap((agent) => [...channelsOf(agent).values()].flatMap((definition) => definition.routes.map((route) => `${route.method} ${route.path}`))),
    });
}
