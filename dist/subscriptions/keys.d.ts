import type { JsonObject } from "../vendor/eve/shared/json.js";
export { canonicalJson, heldByCaller, ownerScopeKey } from "./identity.js";
export { MAX_WATCH_ID_LENGTH } from "./types.js";
export declare function channelEventKey(event: string, input: JsonObject): string;
export declare function subscriptionRouteWorkflowId(input: {
    agent: string;
    channelName: string;
    key: string;
}): string;
export declare function subscriptionBindingId(sessionId: string, firstExecutionRunId: string, ownerScope: string): string;
interface WatchIdParts {
    readonly routeWorkflowId: string;
    readonly bindingId: string;
    readonly generation: string;
}
export declare function encodeWatchId(parts: WatchIdParts): string;
export declare function decodeWatchId(id: string): WatchIdParts | undefined;
export declare function deliveryIdempotencyKey(watchId: string, occurrenceId: string): string;
