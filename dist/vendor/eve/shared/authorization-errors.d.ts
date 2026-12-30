import type { SessionAuthContext } from "./session-types.js";
import type { ConnectionAuthorizationFailedError } from "./connection-errors.js";
import type { AuthorizationDefinition, ConnectionAuthorizationContext } from "./connection-types.js";
export interface ScopedAuthorization {
    readonly boundResponder?: SessionAuthContext;
    readonly instanceId?: string;
    readonly scope: string;
    readonly authorization: Readonly<AuthorizationDefinition>;
    readonly connection: ConnectionAuthorizationContext;
    readonly providerIdentity?: object;
}
export declare class ScopedAuthorizationRequiredError extends Error {
    readonly scoped: ScopedAuthorization;
    readonly justAuthorized: boolean;
    constructor(scoped: ScopedAuthorization, justAuthorized: boolean, cause?: unknown);
}
export declare function isScopedAuthorizationRequiredError(error: unknown): error is ScopedAuthorizationRequiredError;
/**
 * Type guard for {@link ConnectionAuthorizationFailedError}.
 *
 * Uses `err.name` rather than `instanceof` because user code and
 * framework internals can end up with different class identities
 * after bundling (dual-instance hazard in Nitro output).
 */
export declare function isConnectionAuthorizationFailedError(err: unknown): err is ConnectionAuthorizationFailedError;
