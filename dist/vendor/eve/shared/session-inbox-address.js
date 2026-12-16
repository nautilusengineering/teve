// Copied from vercel/eve@c01bd20f4cd7, packages/eve/src/shared/session-inbox-address.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
export const SESSION_INBOX_CONTEXT_KEY = "eve.sessionInbox";
export const SESSION_INBOX_SESSION_ID_METADATA_KEY = "sessionId";
export function isSessionInboxAddress(value) {
    return (value !== null &&
        typeof value === "object" &&
        "sessionId" in value &&
        typeof value.sessionId === "string" &&
        value.sessionId.length > 0 &&
        !value.sessionId.includes(":"));
}
export function isReservedSessionCommandToken(token) {
    return token.startsWith("eve:session:") || token.startsWith("eve:inbox:");
}
export function sessionCommandHookToken(sessionId) {
    return `eve:session:${sessionId}:inbox`;
}
export function isSessionCommandHookToken(token) {
    return /^eve:session:[^:]+:inbox$/.test(token);
}
const SESSION_INBOX_HOOK_TOKEN_PREFIX = "eve:inbox:v1:";
export function sessionInboxHookToken(token) {
    return `${SESSION_INBOX_HOOK_TOKEN_PREFIX}${token}`;
}
export function isSessionInboxHookToken(token) {
    return token.startsWith(SESSION_INBOX_HOOK_TOKEN_PREFIX);
}
export function logicalSessionInboxToken(token) {
    return isSessionInboxHookToken(token)
        ? token.slice(SESSION_INBOX_HOOK_TOKEN_PREFIX.length)
        : undefined;
}
export function logicalSessionToken(address) {
    if (typeof address === "string")
        return address;
    if (!isSessionInboxAddress(address)) {
        throw new Error("Session inbox target has an invalid address.");
    }
    return sessionCommandHookToken(address.sessionId);
}
