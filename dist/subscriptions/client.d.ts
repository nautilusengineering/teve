import { type Client } from "@temporalio/client";
import type { ChannelOccurrence, SessionAuthContext } from "../channels/shims/channel.js";
import { type ActiveSessionSubscription, type PendingSessionSubscription, type RegisterSubscriptionResult, type StopSubscriptionRequest, type StopSubscriptionResult, type SubscriptionRoute } from "./types.js";
export declare function subscriptionRouteIdentity(route: SubscriptionRoute, sessionId: string, firstExecutionRunId: string, auth: SessionAuthContext | null): {
    routeWorkflowId: string;
    bindingId: string;
};
export declare function registerChannelSubscription(client: Client, options: SubscriptionRoute & {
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
}): Promise<RegisterSubscriptionResult>;
type StopOptions = Omit<Extract<StopSubscriptionRequest, {
    reason: "session_end";
}>, "bindingId" | "generation"> | Omit<Extract<StopSubscriptionRequest, {
    reason: "caller";
}>, "bindingId" | "generation">;
export declare function stopChannelSubscription(client: Client, options: StopOptions & {
    readonly id: string;
    readonly deadlineAt?: number;
    readonly createRoute?: SubscriptionRoute;
    readonly taskQueue?: string;
}): Promise<StopSubscriptionResult>;
export declare function emitToSubscriptionRoute(client: Client, options: SubscriptionRoute & {
    readonly occurrence: ChannelOccurrence;
    readonly deadlineAt?: number;
}): Promise<boolean>;
export declare function retireSessionSubscriptions(client: Client, options: {
    readonly subscriptions: readonly (Pick<ActiveSessionSubscription, "id"> | Pick<PendingSessionSubscription, "id" | "createRoute" | "deadlineAt">)[];
    readonly sessionId: string;
    readonly firstExecutionRunId: string;
    readonly deadlineAt: number;
    readonly taskQueue: string;
}): Promise<void>;
export {};
