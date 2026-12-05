import { createHash } from "node:crypto";
import { canonicalJson } from "./identity.js";
import { MAX_WATCH_ID_LENGTH } from "./types.js";
export { canonicalJson, heldByCaller, ownerScopeKey } from "./identity.js";
export { MAX_WATCH_ID_LENGTH } from "./types.js";
const sha256 = (value) => createHash("sha256").update(canonicalJson(value)).digest("base64url");
export function channelEventKey(event, input) {
    return sha256([event, input]);
}
const ROUTE_PREFIX = "subscription-route-";
const ROUTE_ID = /^subscription-route-[A-Za-z0-9_-]{43}$/;
export function subscriptionRouteWorkflowId(input) {
    return ROUTE_PREFIX + sha256([input.agent, input.channelName, input.key]);
}
export function subscriptionBindingId(sessionId, firstExecutionRunId, ownerScope) {
    return sha256([sessionId, firstExecutionRunId, ownerScope]);
}
const WATCH_PART = /^[A-Za-z0-9_-]{1,96}$/;
function validWatchIdParts(parts) {
    return ROUTE_ID.test(parts.routeWorkflowId) && WATCH_PART.test(parts.bindingId) && WATCH_PART.test(parts.generation);
}
export function encodeWatchId(parts) {
    if (!validWatchIdParts(parts))
        throw new TypeError("Invalid subscription watch ID fields.");
    return Buffer.from(JSON.stringify([1, parts.routeWorkflowId, parts.bindingId, parts.generation])).toString("base64url");
}
export function decodeWatchId(id) {
    if (typeof id !== "string" || id.length > MAX_WATCH_ID_LENGTH || !/^[A-Za-z0-9_-]+$/.test(id))
        return undefined;
    try {
        const parsed = JSON.parse(Buffer.from(id, "base64url").toString("utf8"));
        if (!Array.isArray(parsed) || parsed.length !== 4 || parsed[0] !== 1)
            return undefined;
        const [, routeWorkflowId, bindingId, generation] = parsed;
        if (typeof routeWorkflowId !== "string" || typeof bindingId !== "string" || typeof generation !== "string")
            return undefined;
        const parts = { routeWorkflowId, bindingId, generation };
        if (!validWatchIdParts(parts) || encodeWatchId(parts) !== id)
            return undefined;
        return parts;
    }
    catch {
        return undefined;
    }
}
export function deliveryIdempotencyKey(watchId, occurrenceId) {
    return sha256([watchId, occurrenceId]);
}
