import { ApplicationFailure, WithStartWorkflowOperation, WorkflowNotFoundError, WorkflowUpdateFailedError, } from "@temporalio/client";
import { DEFAULT_TASK_QUEUE } from "../types.js";
import { parseSubscriptionJsonObject } from "./identity.js";
import { channelEventKey, decodeWatchId, encodeWatchId, ownerScopeKey, subscriptionBindingId, subscriptionRouteWorkflowId, } from "./keys.js";
import { DEFAULT_DELIVERY_DEADLINE_MS, EMIT_EVENT_UPDATE, MAX_CONCURRENT_SUBSCRIPTION_STOPS, REGISTER_SUBSCRIPTION_UPDATE, STOP_SUBSCRIPTION_UPDATE, SUBSCRIPTION_CAPACITY_ERROR, SUBSCRIPTION_ROUTE_WORKFLOW, SubscriptionCapacityError, } from "./types.js";
const MAX_ROUTE_BYTES = 32 * 1024;
const notFound = { found: false, authorized: false, stopped: false };
function routeId(route) {
    return subscriptionRouteWorkflowId({ ...route, key: channelEventKey(route.event, route.input) });
}
export function subscriptionRouteIdentity(route, sessionId, firstExecutionRunId, auth) {
    if (Buffer.byteLength(JSON.stringify(route)) > MAX_ROUTE_BYTES) {
        throw new TypeError("Subscription route scope is too large.");
    }
    return {
        routeWorkflowId: routeId(route),
        bindingId: subscriptionBindingId(sessionId, firstExecutionRunId, ownerScopeKey(auth)),
    };
}
function startRoute(route, workflowId, taskQueue) {
    return new WithStartWorkflowOperation(SUBSCRIPTION_ROUTE_WORKFLOW, {
        workflowId,
        taskQueue,
        args: [route],
        workflowIdConflictPolicy: "USE_EXISTING",
        workflowIdReusePolicy: "ALLOW_DUPLICATE",
    });
}
function translateCapacity(error) {
    const failure = error instanceof WorkflowUpdateFailedError ? error.cause : error;
    if (failure instanceof ApplicationFailure && failure.type === SUBSCRIPTION_CAPACITY_ERROR) {
        throw new SubscriptionCapacityError(failure.message, { cause: error });
    }
    throw error;
}
export async function registerChannelSubscription(client, options) {
    const { sessionId, firstExecutionRunId, auth, ttlMs, operationId, deadlineAt, expectedGeneration, generation = expectedGeneration ?? operationId, taskQueue = DEFAULT_TASK_QUEUE, ...route } = options;
    const { routeWorkflowId, bindingId } = subscriptionRouteIdentity(route, sessionId, firstExecutionRunId, auth);
    const req = {
        bindingId, generation, operationId,
        watchId: encodeWatchId({ routeWorkflowId, bindingId, generation }),
        sessionId, firstExecutionRunId, auth, ttlMs, deadlineAt, expectedGeneration,
    };
    try {
        return await client.connection.withDeadline(deadlineAt, () => client.workflow.executeUpdateWithStart(REGISTER_SUBSCRIPTION_UPDATE, {
            // The route owns operation receipts so a later attempt can observe a stop, even across runs.
            args: [req],
            startWorkflowOperation: startRoute(route, routeWorkflowId, taskQueue),
        }));
    }
    catch (error) {
        translateCapacity(error);
    }
}
export async function stopChannelSubscription(client, options) {
    const { id, deadlineAt = Date.now() + DEFAULT_DELIVERY_DEADLINE_MS, createRoute, taskQueue = DEFAULT_TASK_QUEUE, ...caller } = options;
    const watch = decodeWatchId(id);
    if (watch === undefined)
        return notFound;
    const { routeWorkflowId, bindingId, generation } = watch;
    const args = [{ ...caller, bindingId, generation }];
    try {
        return await client.connection.withDeadline(deadlineAt, () => createRoute === undefined
            ? client.workflow.getHandle(routeWorkflowId).executeUpdate(STOP_SUBSCRIPTION_UPDATE, { args })
            : client.workflow.executeUpdateWithStart(STOP_SUBSCRIPTION_UPDATE, { args, startWorkflowOperation: startRoute(createRoute, routeWorkflowId, taskQueue) }));
    }
    catch (error) {
        if (error instanceof WorkflowNotFoundError)
            return notFound;
        translateCapacity(error);
    }
}
export async function emitToSubscriptionRoute(client, options) {
    const { occurrence, deadlineAt = Date.now() + DEFAULT_DELIVERY_DEADLINE_MS, ...route } = options;
    try {
        const result = await client.connection.withDeadline(deadlineAt, () => client.workflow.getHandle(routeId(route)).executeUpdate(EMIT_EVENT_UPDATE, { args: [{ occurrence: { id: occurrence.id, data: parseSubscriptionJsonObject(occurrence.data) }, deadlineAt }] }));
        return result.matched;
    }
    catch (error) {
        if (error instanceof WorkflowNotFoundError)
            return false;
        translateCapacity(error);
    }
}
export async function retireSessionSubscriptions(client, options) {
    const { subscriptions, ...session } = options;
    const failures = [];
    for (let index = 0; index < subscriptions.length; index += MAX_CONCURRENT_SUBSCRIPTION_STOPS) {
        const batch = subscriptions.slice(index, index + MAX_CONCURRENT_SUBSCRIPTION_STOPS);
        const results = await Promise.allSettled(batch.map((watch) => {
            const pending = "deadlineAt" in watch && watch.createRoute !== undefined ? watch : undefined;
            return stopChannelSubscription(client, {
                ...session, id: watch.id, reason: "session_end",
                ...(pending && {
                    createRoute: pending.createRoute,
                    pendingCreate: { watchId: watch.id, deadlineAt: pending.deadlineAt },
                }),
            });
        }));
        for (const result of results)
            if (result.status === "rejected")
                failures.push(result.reason);
    }
    if (failures.length > 0)
        throw new AggregateError(failures, "Could not retire all session subscriptions.");
}
