// Authorization is adapted from runtime/connections/scoped-authorization.ts and
// runtime/connections/resolve-authorization.ts in vercel/eve@08034cde67d2.
// Copyright 2026 Vercel, Inc., Apache-2.0; see src/vendor/eve/LICENSE.
import { AuthKey, contextStorage, loadContext } from "../../sandbox/shims/context.js";
import { SUBSCRIBE_TOOL_NAME } from "../catalog-tools.js";
import { ConnectionAuthorizationFailedError, isConnectionAuthorizationFailedError, isConnectionAuthorizationRequiredError, } from "../../vendor/eve/connections/errors.js";
import { ContextKey } from "../../vendor/eve/context/key.js";
import { displayProperName } from "../../vendor/eve/protocol/session-projection/display-name.js";
import { evictCachedToken, readCachedToken, writeCachedToken, } from "../../vendor/eve/connections/runtime/authorization-tokens.js";
import { principalKey, resolveConnectionPrincipal } from "../../vendor/eve/connections/runtime/principal.js";
import { supportsInteractiveAuthorization, } from "../../vendor/eve/shared/connection-types.js";
import { normalizeAuthorizationSpec } from "../../vendor/eve/shared/validate-authorization.js";
export const SUBSCRIBE_TOOL = SUBSCRIBE_TOOL_NAME;
export { readEventCatalog } from "../../subscriptions/events.js";
export const SIGN_IN_DECLINED = "access_denied";
export const ConnectionSessionKey = new ContextKey("teve.connectionSession");
export function buildConnectionCallbackContext() {
    const context = loadContext();
    const session = context.get(ConnectionSessionKey);
    const auth = context.get(AuthKey) ?? null;
    const callback = {
        session: {
            id: session?.id ?? "",
            auth: { current: auth, initiator: auth },
            turn: { id: session?.turnId ?? "", sequence: 0 },
        },
        getSandbox: () => Promise.reject(new Error("A connection callback has no sandbox.")),
    };
    return callback;
}
export const ConnectionApprovalActiveKey = new ContextKey("teve.connectionApprovalActive");
export const hasConnectionApproval = () => contextStorage.getStore()?.get(ConnectionApprovalActiveKey) === true;
export const readTurnPrincipals = () => undefined;
export const FORWARDED_PRINCIPAL_HEADER = "eve-forwarded-principal";
export function encodeForwardedPrincipalHeader(..._arguments) {
    throw new Error("teve does not forward a caller to an MCP server.");
}
export const readConnectionEventsBackend = (_value) => undefined;
export class ConnectionEventActions {
    constructor(..._arguments) {
        throw new Error("teve has no connection events.");
    }
    getEvents() {
        throw new Error("teve has no connection events.");
    }
    metadata() {
        throw new Error("teve has no connection events.");
    }
    recoveryMetadata() {
        throw new Error("teve has no connection events.");
    }
    execute(..._arguments) {
        throw new Error("teve has no connection events.");
    }
}
export const isEventAction = (_name) => false;
export const omitProvidedArgumentsFromSchema = (schema, _names) => schema;
export const resolveProvidedArguments = async (input) => input.args;
export const createMcpTraceFetch = (input) => input.fetcher;
export const withMcpToolCallSpan = (input) => input.execute();
export const withMcpToolsListSpan = (input) => input.execute();
export function connectionSignInEntry(_registry, connection) {
    const signIn = `Sign in to use the ${displayProperName(connection.connectionName)} tools`;
    return {
        deferred: true,
        description: connection.description === "" ? `${signIn}.` : `${signIn}: ${connection.description}`,
        inputSchema: { type: "object", properties: {}, additionalProperties: false },
        name: connection.connectionName,
    };
}
export async function resolveConnectionAuthorization(connection, ctx) {
    const { authorization } = connection;
    if (typeof authorization !== "function")
        return authorization;
    const provider = await authorization((ctx ?? buildConnectionCallbackContext()));
    return normalizeAuthorizationSpec(provider, `Connection "${connection.connectionName}" auth resolver:`);
}
export const PendingAuthorizationResultKey = new ContextKey("eve.pendingAuthorizationResult");
export const getAuthorizationResults = (ctx) => (ctx ?? contextStorage.getStore())?.get(PendingAuthorizationResultKey) ?? [];
export const SignInOutcomesKey = new ContextKey("teve.signInOutcomes");
export class SignInRequiredError extends Error {
    connection;
    name = "SignInRequiredError";
    constructor(connection) {
        super(`Connection "${connection}" requires a sign-in.`);
        this.connection = connection;
    }
}
export function createAuthorizationExecution() {
    const justAuthorized = new Set();
    return {
        async complete(scoped, completeOptions) {
            if (!justAuthorized.has(scoped.scope) && (await completeScopedAuthorization(scoped, completeOptions))) {
                justAuthorized.add(scoped.scope);
            }
        },
        isJustAuthorized: (scoped) => justAuthorized.has(scoped.scope),
        handleError(error, scoped) {
            if (scoped === undefined || !isConnectionAuthorizationRequiredError(error))
                throw error;
            if (justAuthorized.has(scoped.scope)) {
                throw new ConnectionAuthorizationFailedError(scoped.scope, {
                    message: `Authorization for "${scoped.scope}" failed: the service rejected the token immediately after authorization.`,
                    reason: "token_rejected_after_authorization",
                    retryable: false,
                });
            }
            throw new SignInRequiredError(scoped.scope);
        },
    };
}
export async function resolveScopedToken(input) {
    const { scope, authorization, connection } = input;
    const ctx = contextStorage.getStore();
    const principal = resolveConnectionPrincipal(scope, authorization, ctx);
    if (ctx === undefined)
        return await authorization.getToken({ connection, principal });
    const key = principalKey(principal);
    const cached = readCachedToken(ctx, scope, key);
    if (cached !== undefined)
        return cached;
    const result = await authorization.getToken({ connection, principal });
    writeCachedToken(ctx, scope, key, result);
    return result;
}
export async function evictScopedToken(input) {
    const { scope, authorization, connection } = input;
    const ctx = contextStorage.getStore();
    if (ctx === undefined)
        return;
    let principal;
    try {
        principal = resolveConnectionPrincipal(scope, authorization, ctx);
        evictCachedToken(ctx, scope, principalKey(principal));
    }
    catch {
        return;
    }
    try {
        await authorization.evict?.({ connection, principal });
    }
    catch {
    }
}
async function completeScopedAuthorization(input, options) {
    const { scope, authorization, connection } = input;
    if (!supportsInteractiveAuthorization(authorization))
        return false;
    const ctx = loadContext();
    const results = ctx.get(PendingAuthorizationResultKey) ?? [];
    const result = results.find((candidate) => candidate.name === scope);
    if (result === undefined)
        return false;
    ctx.set(PendingAuthorizationResultKey, results.filter((candidate) => candidate !== result));
    const report = (outcome) => ctx.set(SignInOutcomesKey, (outcomes = []) => [...outcomes, { name: scope, attemptId: result.attemptId, ...outcome }]);
    try {
        if (result.callback.params.error === SIGN_IN_DECLINED) {
            throw new ConnectionAuthorizationFailedError(scope, {
                message: `Sign-in to "${scope}" was declined.`,
                reason: SIGN_IN_DECLINED,
                retryable: false,
            });
        }
        const interactive = authorization;
        const principal = result.principal ?? resolveConnectionPrincipal(scope, authorization, ctx);
        const token = await interactive.completeAuthorization({
            callbackUrl: result.hookUrl,
            connection,
            principal,
            resume: result.resume,
            callback: result.callback,
        });
        // The token stays in this activity's memory. Nothing returns it to the workflow.
        writeCachedToken(ctx, scope, principalKey(principal), token);
        await options?.afterComplete?.();
    }
    catch (error) {
        report({
            ok: false,
            message: error instanceof Error ? error.message : String(error),
            ...(isConnectionAuthorizationFailedError(error) && error.reason !== undefined && { reason: error.reason }),
        });
        throw error;
    }
    report({ ok: true });
    return true;
}
const LOCAL_HTTP_VERCEL_CONNECT_HOSTNAMES = new Set(["127.0.0.1", "[::1]"]);
/** Vercel Connect accepts a local callback URL only on `localhost`. */
export function resolveAuthorizationCallbackUrl(input) {
    if (input.authorization.vercelConnect === undefined || !URL.canParse(input.callbackUrl))
        return input.callbackUrl;
    const url = new URL(input.callbackUrl);
    if (url.protocol !== "http:" || !LOCAL_HTTP_VERCEL_CONNECT_HOSTNAMES.has(url.hostname))
        return input.callbackUrl;
    url.hostname = "localhost";
    return url.toString();
}
export function stampChallengeDisplayName(challenge, authorization) {
    const displayName = authorization.displayName ?? challenge.displayName;
    return displayName === challenge.displayName ? challenge : { ...challenge, displayName };
}
