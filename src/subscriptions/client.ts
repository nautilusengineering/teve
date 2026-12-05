import {
  ApplicationFailure,
  type Client,
  WithStartWorkflowOperation,
  WorkflowNotFoundError,
  WorkflowUpdateFailedError,
} from "@temporalio/client";
import type { Workflow } from "@temporalio/common";
import type { ChannelOccurrence, SessionAuthContext } from "../channels/shims/channel.js";
import { DEFAULT_TASK_QUEUE } from "../types.js";
import { parseSubscriptionJsonObject } from "./identity.js";
import {
  channelEventKey,
  decodeWatchId,
  encodeWatchId,
  ownerScopeKey,
  subscriptionBindingId,
  subscriptionRouteWorkflowId,
} from "./keys.js";
import {
  type ActiveSessionSubscription,
  DEFAULT_DELIVERY_DEADLINE_MS,
  EMIT_EVENT_UPDATE,
  type EmitEventRequest,
  type EmitEventResult,
  MAX_CONCURRENT_SUBSCRIPTION_STOPS,
  type PendingSessionSubscription,
  REGISTER_SUBSCRIPTION_UPDATE,
  type RegisterSubscriptionRequest,
  type RegisterSubscriptionResult,
  STOP_SUBSCRIPTION_UPDATE,
  SUBSCRIPTION_CAPACITY_ERROR,
  SUBSCRIPTION_ROUTE_WORKFLOW,
  type StopSubscriptionRequest,
  type StopSubscriptionResult,
  SubscriptionCapacityError,
  type SubscriptionRoute,
  type SubscriptionRouteInput,
} from "./types.js";

const MAX_ROUTE_BYTES = 32 * 1024;
const notFound: StopSubscriptionResult = { found: false, authorized: false, stopped: false };

function routeId(route: SubscriptionRoute): string {
  return subscriptionRouteWorkflowId({ ...route, key: channelEventKey(route.event, route.input) });
}

export function subscriptionRouteIdentity(
  route: SubscriptionRoute, sessionId: string, firstExecutionRunId: string, auth: SessionAuthContext | null,
) {
  if (Buffer.byteLength(JSON.stringify(route)) > MAX_ROUTE_BYTES) {
    throw new TypeError("Subscription route scope is too large.");
  }
  return {
    routeWorkflowId: routeId(route),
    bindingId: subscriptionBindingId(sessionId, firstExecutionRunId, ownerScopeKey(auth)),
  };
}

function startRoute(route: SubscriptionRoute, workflowId: string, taskQueue: string) {
  return new WithStartWorkflowOperation(SUBSCRIPTION_ROUTE_WORKFLOW, {
    workflowId,
    taskQueue,
    args: [route satisfies SubscriptionRouteInput],
    workflowIdConflictPolicy: "USE_EXISTING",
    workflowIdReusePolicy: "ALLOW_DUPLICATE",
  });
}

function translateCapacity(error: unknown): never {
  const failure = error instanceof WorkflowUpdateFailedError ? error.cause : error;
  if (failure instanceof ApplicationFailure && failure.type === SUBSCRIPTION_CAPACITY_ERROR) {
    throw new SubscriptionCapacityError(failure.message, { cause: error });
  }
  throw error;
}

export async function registerChannelSubscription(
  client: Client,
  options: SubscriptionRoute & {
    readonly sessionId: string;
    readonly firstExecutionRunId: string;
    readonly auth: SessionAuthContext | null;
    readonly ttlMs: number;
    /** Persist these before the activity starts so retries submit the same logical registration. */
    readonly operationId: string;
    readonly deadlineAt: number;
    readonly generation?: string;
    readonly expectedGeneration?: string;
    readonly taskQueue?: string;
  }
): Promise<RegisterSubscriptionResult> {
  const {
    sessionId, firstExecutionRunId, auth, ttlMs, operationId, deadlineAt, expectedGeneration,
    generation = expectedGeneration ?? operationId, taskQueue = DEFAULT_TASK_QUEUE, ...route
  } = options;
  const { routeWorkflowId, bindingId } = subscriptionRouteIdentity(route, sessionId, firstExecutionRunId, auth);
  const req: RegisterSubscriptionRequest = {
    bindingId, generation, operationId,
    watchId: encodeWatchId({ routeWorkflowId, bindingId, generation }),
    sessionId, firstExecutionRunId, auth, ttlMs, deadlineAt, expectedGeneration,
  };
  try {
    return await client.connection.withDeadline(deadlineAt, () =>
      client.workflow.executeUpdateWithStart<Workflow, RegisterSubscriptionResult, [RegisterSubscriptionRequest]>(
        REGISTER_SUBSCRIPTION_UPDATE,
        {
          // The route owns operation receipts so a later attempt can observe a stop, even across runs.
          args: [req],
          startWorkflowOperation: startRoute(route, routeWorkflowId, taskQueue),
        }
      )
    );
  } catch (error) {
    translateCapacity(error);
  }
}

type StopOptions = Omit<Extract<StopSubscriptionRequest, { reason: "session_end" }>, "bindingId" | "generation"> |
  Omit<Extract<StopSubscriptionRequest, { reason: "caller" }>, "bindingId" | "generation">;

export async function stopChannelSubscription(
  client: Client,
  options: StopOptions & {
    readonly id: string;
    readonly deadlineAt?: number;
    readonly createRoute?: SubscriptionRoute;
    readonly taskQueue?: string;
  }
): Promise<StopSubscriptionResult> {
  const { id, deadlineAt = Date.now() + DEFAULT_DELIVERY_DEADLINE_MS, createRoute, taskQueue = DEFAULT_TASK_QUEUE, ...caller } = options;
  const watch = decodeWatchId(id);
  if (watch === undefined) return notFound;
  const { routeWorkflowId, bindingId, generation } = watch;
  const args: [StopSubscriptionRequest] = [{ ...caller, bindingId, generation }];
  try {
    return await client.connection.withDeadline(deadlineAt, () => createRoute === undefined
      ? client.workflow.getHandle(routeWorkflowId).executeUpdate<StopSubscriptionResult, [StopSubscriptionRequest]>(
        STOP_SUBSCRIPTION_UPDATE, { args }
      )
      : client.workflow.executeUpdateWithStart<Workflow, StopSubscriptionResult, [StopSubscriptionRequest]>(
        STOP_SUBSCRIPTION_UPDATE, { args, startWorkflowOperation: startRoute(createRoute, routeWorkflowId, taskQueue) }
      ));
  } catch (error) {
    if (error instanceof WorkflowNotFoundError) return notFound;
    translateCapacity(error);
  }
}

export async function emitToSubscriptionRoute(
  client: Client,
  options: SubscriptionRoute & { readonly occurrence: ChannelOccurrence; readonly deadlineAt?: number }
): Promise<boolean> {
  const { occurrence, deadlineAt = Date.now() + DEFAULT_DELIVERY_DEADLINE_MS, ...route } = options;
  try {
    const result = await client.connection.withDeadline(deadlineAt, () =>
      client.workflow.getHandle(routeId(route)).executeUpdate<EmitEventResult, [EmitEventRequest]>(
        EMIT_EVENT_UPDATE,
        { args: [{ occurrence: { id: occurrence.id, data: parseSubscriptionJsonObject(occurrence.data) }, deadlineAt }] }
      )
    );
    return result.matched;
  } catch (error) {
    if (error instanceof WorkflowNotFoundError) return false;
    translateCapacity(error);
  }
}

export async function retireSessionSubscriptions(
  client: Client,
  options: {
    readonly subscriptions: readonly (Pick<ActiveSessionSubscription, "id"> |
      Pick<PendingSessionSubscription, "id" | "createRoute" | "deadlineAt">)[];
    readonly sessionId: string;
    readonly firstExecutionRunId: string;
    readonly deadlineAt: number;
    readonly taskQueue: string;
  }
): Promise<void> {
  const { subscriptions, ...session } = options;
  const failures: unknown[] = [];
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
    for (const result of results) if (result.status === "rejected") failures.push(result.reason);
  }
  if (failures.length > 0) throw new AggregateError(failures, "Could not retire all session subscriptions.");
}
