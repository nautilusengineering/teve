export const SUBSCRIPTION_ROUTE_WORKFLOW = "subscriptionRoute";
export const REGISTER_SUBSCRIPTION_UPDATE = "registerSubscription";
export const STOP_SUBSCRIPTION_UPDATE = "stopSubscription";
export const EMIT_EVENT_UPDATE = "emitEvent";
export const DELIVER_EVENT_UPDATE = "deliverSubscriptionEvent";
export const SUBSCRIBE_TOOL_NAME = "teve__subscribe";
export const STOP_SUBSCRIPTION_TOOL_NAME = "teve__subscription_stop";
export const MIN_TTL_MS = 120_000;
export const MAX_TTL_MS = 31_536_000_000;
export const DEFAULT_DELIVERY_DEADLINE_MS = 15 * 60_000;
export const MAX_BINDINGS_PER_ROUTE = 64;
export const MAX_PENDING_DELIVERIES = 128;
export const MAX_PENDING_DELIVERY_BYTES = 768 * 1024;
export const MAX_CONCURRENT_DELIVERIES = 8;
export const MAX_OCCURRENCE_DATA_BYTES = 64 * 1024;
export const MAX_OCCURRENCE_ID_BYTES = 256;
export const MAX_WATCH_ID_LENGTH = 360;
export const ROUTE_CAN_UPDATE_THRESHOLD = 256;
export const MAX_EMIT_RECEIPTS = 512;
export const MAX_REGISTER_RECEIPTS = 512;
export const MAX_TOMBSTONES = 512;
export const MAX_CLOSED_SESSIONS = 1024;
export const MAX_CONCURRENT_SUBSCRIPTION_STOPS = 8;
export const EMIT_RECEIPT_TTL_MS = 2 * DEFAULT_DELIVERY_DEADLINE_MS;
export const REGISTER_RECEIPT_TTL_MS = 2 * DEFAULT_DELIVERY_DEADLINE_MS;
export const TOMBSTONE_TTL_MS = 2 * DEFAULT_DELIVERY_DEADLINE_MS;
export const SESSION_QUEUE_MAX_COUNT = 64;
export const SESSION_QUEUE_MAX_BYTES = 256 * 1024;
export const SESSION_RECEIPT_MAX_COUNT = 512;
export const SESSION_RECEIPT_MIN_TTL_MS = 2 * DEFAULT_DELIVERY_DEADLINE_MS;
export const SESSION_MAX_ACTIVE_SUBSCRIPTIONS = 64;
export const SESSION_MAX_ACTIVE_SUBSCRIPTION_BYTES = 64 * 1024;
export const SUBSCRIPTION_CAPACITY_ERROR = "SUBSCRIPTION_CAPACITY_ERROR";
export const SUBSCRIPTION_QUEUE_FULL_ERROR = "SUBSCRIPTION_QUEUE_FULL_ERROR";
export const SUBSCRIPTION_LINEAGE_MISMATCH_ERROR = "SUBSCRIPTION_LINEAGE_MISMATCH_ERROR";
export const SUBSCRIPTION_REVOKED_ERROR = "SUBSCRIPTION_REVOKED_ERROR";
export const SUBSCRIPTION_DEADLINE_EXPIRED = "SUBSCRIPTION_DEADLINE_EXPIRED";
export const SUBSCRIPTION_INVALID_REQUEST = "SUBSCRIPTION_INVALID_REQUEST";
export const SUBSCRIPTION_REGISTRATION_REJECTED = "SUBSCRIPTION_REGISTRATION_REJECTED";
export class SubscriptionCapacityError extends Error {
    name = "SubscriptionCapacityError";
    code = SUBSCRIPTION_CAPACITY_ERROR;
    retryable = true;
}
export class SubscriptionRevokedError extends Error {
    name = "SubscriptionRevokedError";
    code = SUBSCRIPTION_REVOKED_ERROR;
}
export class SessionLineageMismatchError extends Error {
    name = "SessionLineageMismatchError";
    code = SUBSCRIPTION_LINEAGE_MISMATCH_ERROR;
}
