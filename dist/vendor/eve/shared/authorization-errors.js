export class ScopedAuthorizationRequiredError extends Error {
    scoped;
    justAuthorized;
    constructor(scoped, justAuthorized, cause) {
        super("Authorization required.", { cause });
        this.name = "ScopedAuthorizationRequiredError";
        this.scoped = scoped;
        this.justAuthorized = justAuthorized;
    }
}
export function isScopedAuthorizationRequiredError(error) {
    return error instanceof Error && error.name === "ScopedAuthorizationRequiredError";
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
