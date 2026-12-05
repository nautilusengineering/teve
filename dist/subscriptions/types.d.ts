import type { ChannelOccurrence, SessionAuthContext } from "../channels/shims/channel.js";
import type { JsonObject } from "../vendor/eve/shared/json.js";
export declare const SUBSCRIPTION_ROUTE_WORKFLOW = "subscriptionRoute";
export declare const REGISTER_SUBSCRIPTION_UPDATE = "registerSubscription";
export declare const STOP_SUBSCRIPTION_UPDATE = "stopSubscription";
export declare const EMIT_EVENT_UPDATE = "emitEvent";
export declare const DELIVER_EVENT_UPDATE = "deliverSubscriptionEvent";
export declare const SUBSCRIBE_TOOL_NAME = "teve__subscribe";
export declare const STOP_SUBSCRIPTION_TOOL_NAME = "teve__subscription_stop";
export declare const MIN_TTL_MS = 120000;
export declare const MAX_TTL_MS = 31536000000;
export declare const DEFAULT_DELIVERY_DEADLINE_MS: number;
export declare const MAX_BINDINGS_PER_ROUTE = 64;
export declare const MAX_PENDING_DELIVERIES = 128;
export declare const MAX_PENDING_DELIVERY_BYTES: number;
export declare const MAX_CONCURRENT_DELIVERIES = 8;
export declare const MAX_OCCURRENCE_DATA_BYTES: number;
export declare const MAX_OCCURRENCE_ID_BYTES = 256;
export declare const MAX_WATCH_ID_LENGTH = 360;
export declare const ROUTE_CAN_UPDATE_THRESHOLD = 256;
export declare const MAX_EMIT_RECEIPTS = 512;
export declare const MAX_REGISTER_RECEIPTS = 512;
export declare const MAX_TOMBSTONES = 512;
export declare const MAX_CLOSED_SESSIONS = 1024;
export declare const MAX_CONCURRENT_SUBSCRIPTION_STOPS = 8;
export declare const EMIT_RECEIPT_TTL_MS: number;
export declare const REGISTER_RECEIPT_TTL_MS: number;
export declare const TOMBSTONE_TTL_MS: number;
export declare const SESSION_QUEUE_MAX_COUNT = 64;
export declare const SESSION_QUEUE_MAX_BYTES: number;
export declare const SESSION_RECEIPT_MAX_COUNT = 512;
export declare const SESSION_RECEIPT_MIN_TTL_MS: number;
export declare const SESSION_MAX_ACTIVE_SUBSCRIPTIONS = 64;
export declare const SESSION_MAX_ACTIVE_SUBSCRIPTION_BYTES: number;
export declare const SUBSCRIPTION_CAPACITY_ERROR = "SUBSCRIPTION_CAPACITY_ERROR";
export declare const SUBSCRIPTION_QUEUE_FULL_ERROR = "SUBSCRIPTION_QUEUE_FULL_ERROR";
export declare const SUBSCRIPTION_LINEAGE_MISMATCH_ERROR = "SUBSCRIPTION_LINEAGE_MISMATCH_ERROR";
export declare const SUBSCRIPTION_REVOKED_ERROR = "SUBSCRIPTION_REVOKED_ERROR";
export declare const SUBSCRIPTION_DEADLINE_EXPIRED = "SUBSCRIPTION_DEADLINE_EXPIRED";
export declare const SUBSCRIPTION_INVALID_REQUEST = "SUBSCRIPTION_INVALID_REQUEST";
export declare const SUBSCRIPTION_REGISTRATION_REJECTED = "SUBSCRIPTION_REGISTRATION_REJECTED";
export declare class SubscriptionCapacityError extends Error {
    readonly name = "SubscriptionCapacityError";
    readonly code = "SUBSCRIPTION_CAPACITY_ERROR";
    readonly retryable = true;
}
export declare class SubscriptionRevokedError extends Error {
    readonly name = "SubscriptionRevokedError";
    readonly code = "SUBSCRIPTION_REVOKED_ERROR";
}
export declare class SessionLineageMismatchError extends Error {
    readonly name = "SessionLineageMismatchError";
    readonly code = "SUBSCRIPTION_LINEAGE_MISMATCH_ERROR";
}
export interface SubscriptionRoute {
    readonly agent: string;
    readonly channelName: string;
    readonly event: string;
    readonly input: JsonObject;
}
export interface SubscriptionRouteInput extends SubscriptionRoute {
    readonly carry?: SubscriptionRouteCarry;
}
export interface SubscriptionBindingRecord {
    readonly bindingId: string;
    readonly generation: string;
    readonly operationId: string;
    readonly watchId: string;
    readonly sessionId: string;
    readonly firstExecutionRunId: string;
    readonly ownerScope: string;
    readonly anonymous: boolean;
    readonly auth: SessionAuthContext | null;
    readonly expiresAt: number;
    readonly registerDeadlineAt: number;
}
export interface RegisterSubscriptionRequest {
    readonly bindingId: string;
    readonly generation: string;
    readonly operationId: string;
    readonly watchId: string;
    readonly sessionId: string;
    readonly firstExecutionRunId: string;
    readonly auth: SessionAuthContext | null;
    readonly ttlMs: number;
    readonly deadlineAt: number;
    readonly expectedGeneration?: string;
}
export type RegisterSubscriptionResult = {
    readonly status: "active";
    readonly id: string;
    readonly expiresAt: number;
} | {
    readonly status: "stopped";
    readonly id: string;
};
export type StopSubscriptionRequest = {
    readonly bindingId: string;
    readonly generation?: string;
} & ({
    readonly reason: "session_end";
    readonly sessionId: string;
    readonly firstExecutionRunId: string;
    readonly pendingCreate?: {
        readonly watchId: string;
        readonly deadlineAt: number;
    };
} | {
    readonly reason: "caller";
    readonly sessionId: string;
    readonly firstExecutionRunId: string;
    readonly auth: SessionAuthContext | null;
});
export interface StopSubscriptionResult {
    readonly stopped: boolean;
    readonly found: boolean;
    readonly authorized: boolean;
}
export interface EmitEventRequest {
    readonly occurrence: ChannelOccurrence;
    readonly deadlineAt: number;
}
export interface EmitEventResult {
    readonly matched: boolean;
    readonly deduplicated: boolean;
}
export interface DeliverSubscriptionEventInput {
    readonly route: SubscriptionRoute;
    readonly binding: SubscriptionBindingRecord;
    readonly occurrence: ChannelOccurrence;
    readonly deadlineAt: number;
}
export interface PendingSubscriptionDelivery extends Omit<DeliverSubscriptionEventInput, "route"> {
    readonly attempts: number;
    readonly nextAttemptAt: number;
    readonly bytes: number;
}
export type DeliverSubscriptionEventResult = "delivered" | "duplicate" | "filtered" | "retire" | "retryable";
export interface SessionSubscriptionDelivery {
    readonly watchId: string;
    readonly firstExecutionRunId: string;
    readonly idempotencyKey: string;
    readonly deadlineAt: number;
    readonly channelName: string;
    readonly eventName: string;
    readonly occurrenceId: string;
    readonly text: string;
    readonly auth: SessionAuthContext | null;
}
export type SessionSubscriptionAdmissionResult = "delivered" | "duplicate";
export interface ActiveSessionSubscription {
    readonly id: string;
    readonly routeWorkflowId: string;
    readonly bindingId: string;
    readonly generation: string;
    readonly expiresAt: number;
}
export interface PendingSessionSubscription extends ActiveSessionSubscription {
    readonly deadlineAt: number;
    readonly previousExpiresAt?: number;
    /** A create may reach the route after cleanup, even if the route has yet to start. */
    readonly createRoute?: SubscriptionRoute;
}
export interface PreparedSubscription extends SubscriptionRoute {
    readonly routeWorkflowId: string;
    readonly bindingId: string;
    readonly watchId: string;
    readonly ttlMs: number;
}
export interface PrepareSubscriptionInput {
    readonly agent: string;
    readonly value: unknown;
    readonly sessionId: string;
    readonly firstExecutionRunId: string;
    readonly auth: SessionAuthContext | null;
    readonly operationId: string;
}
export interface CommitSubscriptionInput {
    readonly prepared: PreparedSubscription;
    readonly sessionId: string;
    readonly firstExecutionRunId: string;
    readonly auth: SessionAuthContext | null;
    readonly operationId: string;
    readonly generation: string;
    readonly expectedGeneration?: string;
    readonly deadlineAt: number;
    readonly taskQueue: string;
}
export interface CarriedSessionSubscriptions {
    readonly active: readonly ActiveSessionSubscription[];
    readonly pending: readonly PendingSessionSubscription[];
    readonly queue: readonly SessionSubscriptionDelivery[];
    readonly receipts: readonly (readonly [idempotencyKey: string, expiresAt: number])[];
}
export interface RegisterReceipt {
    readonly bindingId: string;
    readonly generation: string;
    readonly result: RegisterSubscriptionResult;
    readonly expiresAt: number;
}
export interface SubscriptionTombstone {
    readonly bindingId: string;
    readonly generation: string;
    readonly operationId: string;
    readonly watchId: string;
    readonly expiresAt: number;
}
interface SubscriptionRouteCarry {
    readonly bindings: readonly SubscriptionBindingRecord[];
    readonly pendingDeliveries: readonly PendingSubscriptionDelivery[];
    readonly emitReceipts: readonly (readonly [id: string, receipt: {
        matched: boolean;
        expiresAt: number;
    }])[];
    readonly registerReceipts: readonly (readonly [operationId: string, receipt: RegisterReceipt])[];
    readonly tombstones: readonly SubscriptionTombstone[];
    readonly closedSessions?: readonly (readonly [lineageKey: string, expiresAt: number])[];
    readonly untrackedClosureUntil?: number;
}
export {};
