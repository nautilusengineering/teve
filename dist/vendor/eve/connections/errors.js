// Copied from vercel/eve@53cecd7e58f1, packages/eve/src/connections/errors.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
/**
 * Typed error classes for the connection authorization lifecycle.
 */
/**
 * Thrown from a connection's `getToken` when no valid credential is
 * available and authorization must be completed before the connection
 * can be used. Covers both interactive OAuth (the runtime emits
 * sign-in `interaction.opened` and suspends the turn on a webhook) and
 * non-interactive / out-of-band flows such as static API keys (the
 * runtime emits sign-in `interaction.opened` without suspending).
 */
export class ConnectionAuthorizationRequiredError extends Error {
    connectionName;
    constructor(connectionName, options) {
        super(options?.message ?? `Connection "${connectionName}" requires authorization.`);
        this.name = "ConnectionAuthorizationRequiredError";
        this.connectionName = connectionName;
    }
}
/**
 * Thrown when a connection's authorization fails.
 *
 * Retryable by default; pass `retryable: false` for terminal failures
 * where starting a fresh authorization flow would be wrong.
 */
export class ConnectionAuthorizationFailedError extends Error {
    connectionName;
    reason;
    retryable;
    constructor(connectionName, options) {
        super(options?.message ?? `Connection "${connectionName}" authorization failed.`);
        this.name = "ConnectionAuthorizationFailedError";
        this.connectionName = connectionName;
        this.reason = options?.reason;
        this.retryable = options?.retryable ?? true;
    }
}
/**
 * Type guard for {@link ConnectionAuthorizationRequiredError}.
 *
 * Uses `err.name` rather than `instanceof` because user code and
 * framework internals can end up with different class identities
 * after bundling (dual-instance hazard in Nitro output).
 */
export function isConnectionAuthorizationRequiredError(err) {
    return err instanceof Error && err.name === "ConnectionAuthorizationRequiredError";
}
/**
 * Type guard for {@link ConnectionAuthorizationFailedError}.
 *
 * Uses `err.name` rather than `instanceof` because user code and
 * framework internals can end up with different class identities
 * after bundling (dual-instance hazard in Nitro output).
 */
export function isConnectionAuthorizationFailedError(err) {
    return err instanceof Error && err.name === "ConnectionAuthorizationFailedError";
}
