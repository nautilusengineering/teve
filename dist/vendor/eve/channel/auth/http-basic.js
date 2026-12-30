// Copied from vercel/eve@c01bd20f4cd7, packages/eve/src/channel/auth/http-basic.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import { createHash, timingSafeEqual } from "node:crypto";
export function authenticateHttpBasicStrategy(input) {
    if (!isHttpBasicStrategyConfigured(input.strategy)) {
        return { kind: "not-authenticated" };
    }
    const credentials = parseBasicAuthorizationHeader(input.authorization);
    if (credentials === null) {
        return {
            kind: "not-authenticated",
        };
    }
    const usernameMatches = timingSafeStringEquals(normalizeCredential(credentials.username), normalizeCredential(input.strategy.username));
    const passwordMatches = timingSafeStringEquals(normalizeCredential(credentials.password), normalizeCredential(input.strategy.password));
    if (!usernameMatches || !passwordMatches) {
        return {
            kind: "not-authenticated",
        };
    }
    return {
        kind: "authenticated",
        principal: {
            attributes: Object.freeze({}),
            authenticator: "http-basic",
            claims: Object.freeze({}),
            principalId: input.strategy.username,
            principalType: "user",
        },
    };
}
export function isHttpBasicStrategyConfigured(strategy) {
    return (typeof strategy?.username === "string" &&
        strategy.username.trim().length > 0 &&
        typeof strategy.password === "string" &&
        strategy.password.trim().length > 0);
}
function parseBasicAuthorizationHeader(value) {
    const match = /^Basic\s+(.+)$/i.exec(value);
    if (match === null) {
        return null;
    }
    const encodedCredentials = match[1];
    if (encodedCredentials === undefined) {
        return null;
    }
    let decoded;
    try {
        decoded = Buffer.from(encodedCredentials, "base64").toString("utf8");
    }
    catch {
        return null;
    }
    const separatorIndex = decoded.indexOf(":");
    if (separatorIndex === -1) {
        return null;
    }
    return {
        password: decoded.slice(separatorIndex + 1),
        username: decoded.slice(0, separatorIndex),
    };
}
function normalizeCredential(value) {
    return value.normalize("NFC");
}
function timingSafeStringEquals(left, right) {
    return timingSafeEqual(hashString(left), hashString(right));
}
function hashString(value) {
    return createHash("sha256").update(value, "utf8").digest();
}
