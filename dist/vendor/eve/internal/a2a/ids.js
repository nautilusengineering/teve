// Copied from vercel/eve@53cecd7e58f1, packages/eve/src/internal/a2a/ids.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import { createHash } from "node:crypto";
const SEPARATOR = "\n";
export function encodeTaskId(ref) {
    return Buffer.from(`${ref.sessionId}${SEPARATOR}${ref.deliveryId}`, "utf8").toString("base64url");
}
export function decodeTaskId(taskId) {
    let decoded;
    try {
        decoded = Buffer.from(taskId, "base64url").toString("utf8");
    }
    catch {
        return undefined;
    }
    const [sessionId, deliveryId, ...rest] = decoded.split(SEPARATOR);
    if (rest.length > 0 || !sessionId || !deliveryId)
        return undefined;
    return encodeTaskId({ deliveryId, sessionId }) === taskId ? { deliveryId, sessionId } : undefined;
}
const DELIVERY_PREFIX = "a2a_";
export function deliveryIdForMessage(messageId) {
    return `${DELIVERY_PREFIX}${Buffer.from(messageId, "utf8").toString("base64url")}`;
}
export function messageIdOfDelivery(deliveryId) {
    if (!deliveryId.startsWith(DELIVERY_PREFIX))
        return undefined;
    const encoded = deliveryId.slice(DELIVERY_PREFIX.length);
    const messageId = Buffer.from(encoded, "base64url").toString("utf8");
    return deliveryIdForMessage(messageId) === deliveryId ? messageId : undefined;
}
export function messageIdempotencyKey(ownerKey, messageId) {
    const digest = createHash("sha256")
        .update(JSON.stringify([ownerKey, messageId]), "utf8")
        .digest("base64url");
    return `a2a:${digest}`;
}
export function encodePageToken(contextId, at, seq) {
    return Buffer.from(JSON.stringify([contextId, at, seq]), "utf8").toString("base64url");
}
export function decodePageToken(token, contextId) {
    try {
        const value = JSON.parse(Buffer.from(token, "base64url").toString("utf8"));
        if (Array.isArray(value) &&
            value.length === 3 &&
            value[0] === contextId &&
            Number.isSafeInteger(value[1]) &&
            Number.isSafeInteger(value[2])) {
            return { at: value[1], seq: value[2] };
        }
    }
    catch { }
    return null;
}
