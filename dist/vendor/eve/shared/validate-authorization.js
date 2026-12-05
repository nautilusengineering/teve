// Copied from vercel/eve@53cecd7e58f1, packages/eve/src/shared/validate-authorization.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import { readConnectionEventsBackend } from "../../../connections/shims/eve.js";
import { extractVercelConnectMetadata } from "./vercel-connect-metadata.js";
export function validateAuthorizationSpec(authorization, fieldName = "auth") {
    if (authorization === null || typeof authorization !== "object") {
        return `The "${fieldName}" field must be an object with a "getToken" method.`;
    }
    const auth = authorization;
    if (typeof auth.getToken !== "function") {
        return `The "${fieldName}.getToken" field must be a function returning Promise<{ token }>.`;
    }
    const hasStart = auth.startAuthorization !== undefined;
    const hasComplete = auth.completeAuthorization !== undefined;
    if ("credentialOwner" in auth) {
        return `The "${fieldName}.credentialOwner" field is no longer supported. Use "principalType": "app" or "user".`;
    }
    if (auth.principalType !== undefined &&
        auth.principalType !== "app" &&
        auth.principalType !== "user") {
        return `The "${fieldName}.principalType" field must be "app" or "user".`;
    }
    if (hasStart !== hasComplete) {
        return `The "${fieldName}" field must provide either both "startAuthorization" and "completeAuthorization" (interactive OAuth) or neither (getToken-only). Got only "${hasStart ? "startAuthorization" : "completeAuthorization"}".`;
    }
    if (hasStart && typeof auth.startAuthorization !== "function") {
        return `The "${fieldName}.startAuthorization" field must be a function when provided.`;
    }
    if (hasComplete && typeof auth.completeAuthorization !== "function") {
        return `The "${fieldName}.completeAuthorization" field must be a function when provided.`;
    }
    if (hasStart && auth.principalType !== "user") {
        return `Interactive authorization (startAuthorization + completeAuthorization) is restricted to "principalType": "user" in v1. App-level credentials must use a getToken-only definition.`;
    }
    if (auth.displayName !== undefined &&
        (typeof auth.displayName !== "string" || auth.displayName.length === 0)) {
        return `The "${fieldName}.displayName" field must be a non-empty string when provided.`;
    }
    return undefined;
}
export function normalizeAuthorizationSpec(authorization, prefix, fieldName = "auth") {
    const message = validateAuthorizationSpec(authorization, fieldName);
    if (message !== undefined) {
        throw new Error(`${prefix} ${message}`);
    }
    const auth = authorization;
    const vercelConnect = extractVercelConnectMetadata(auth.vercelConnect);
    const backend = readConnectionEventsBackend(auth.vercelConnect?.experimental_events);
    let runtimeConnect = vercelConnect;
    if (backend !== undefined && vercelConnect !== undefined) {
        runtimeConnect = { ...vercelConnect, experimental_events: backend };
    }
    const displayName = auth.displayName;
    const evict = typeof auth.evict === "function" ? auth.evict : undefined;
    if (auth.startAuthorization !== undefined && auth.completeAuthorization !== undefined) {
        let interactive = {
            completeAuthorization: auth.completeAuthorization,
            getToken: auth.getToken,
            principalType: "user",
            startAuthorization: auth.startAuthorization,
        };
        if (runtimeConnect !== undefined)
            interactive = { ...interactive, vercelConnect: runtimeConnect };
        if (displayName !== undefined)
            interactive = { ...interactive, displayName };
        if (evict !== undefined)
            interactive = { ...interactive, evict };
        return interactive;
    }
    let nonInteractive = {
        getToken: auth.getToken,
        principalType: (auth.principalType ??
            "app"),
    };
    if (runtimeConnect !== undefined)
        nonInteractive = { ...nonInteractive, vercelConnect: runtimeConnect };
    if (displayName !== undefined)
        nonInteractive = { ...nonInteractive, displayName };
    if (evict !== undefined)
        nonInteractive = { ...nonInteractive, evict };
    return nonInteractive;
}
export function assertAuthKey(authKey, label) {
    if (!/^[A-Za-z0-9_.:-]+$/u.test(authKey)) {
        throw new Error(`${label} must contain only letters, digits, "_", "-", ".", or ":".`);
    }
    return authKey;
}
export function sanitizeScopeSegment(value) {
    const sanitized = value.replace(/[^A-Za-z0-9_.:-]+/gu, "_").replace(/^_+|_+$/gu, "");
    return sanitized.length > 0 ? sanitized : "provider";
}
