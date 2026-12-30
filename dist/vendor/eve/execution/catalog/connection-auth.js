// Copied from vercel/eve@c01bd20f4cd7, packages/eve/src/execution/catalog/connection-auth.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import { isConnectionAuthorizationFailedError, isConnectionAuthorizationRequiredError, } from "../../connections/errors.js";
import { getAuthorizationResults } from "../../../../connections/shims/eve.js";
import { createLogger } from "../../../../sandbox/shims/logging.js";
import { passesToolFilter } from "../../connections/runtime/tool-filter.js";
import { resolveConnectionAuthorization } from "../../../../connections/shims/eve.js";
import { createAuthorizationExecution, } from "../../../../connections/shims/eve.js";
import { supportsInteractiveAuthorization, } from "../../shared/connection-types.js";
import { toErrorMessage } from "../../shared/errors.js";
import { CALL_TOOL_NAME } from "../../../../connections/catalog-tools.js";
const log = createLogger("framework.catalog-connections");
export async function completeConnectionSignIn(registry, connection, ctx) {
    assertPendingSignInInstance(connection, ctx);
    const scoped = await interactiveAuthorization(connection);
    const auth = createAuthorizationExecution();
    if (scoped !== undefined) {
        await auth.complete(scoped, {
            afterComplete: async () => {
                const client = registry.getClient(connection.connectionName);
                await client.invalidateToolMetadata?.();
                await client.close();
            },
        });
    }
    return { auth, client: registry.getClient(connection.connectionName), scoped };
}
export async function listConnectionTools(connection, session, options) {
    const name = connection.connectionName;
    try {
        return { tools: await listToolMetadata(connection, session.client, options) };
    }
    catch (error) {
        if (!isConnectionAuthorizationRequiredError(error)) {
            log.warn("failed to load connection tools", { connection: name, error });
            return {
                ...(isConnectionAuthorizationFailedError(error) && { error }),
                failure: listingFailureMessage(name, error),
            };
        }
        return authorizationRequired(name, session, error);
    }
}
export function authorizationRequired(name, { auth, scoped }, error) {
    if (scoped === undefined) {
        return { failure: `"${name}" requires authorization and cannot start interactive sign-in.` };
    }
    if (auth.isJustAuthorized(scoped)) {
        return {
            failure: `Authorization failed for "${name}": the service rejected the token immediately after authorization.`,
        };
    }
    return { authorization: scoped, error };
}
const LISTING_TIMEOUT_MS = 10_000;
export class ListingTimeoutError extends Error {
}
export async function withListingDeadline(connectionName, subject, list, timeoutMs = LISTING_TIMEOUT_MS) {
    let timer;
    const deadline = new Promise((_, reject) => {
        timer = setTimeout(() => {
            reject(new ListingTimeoutError(`"${connectionName}" did not list its ${subject} within ${timeoutMs / 1000}s. Try again later.`));
        }, timeoutMs);
    });
    try {
        return await Promise.race([list(), deadline]);
    }
    finally {
        clearTimeout(timer);
    }
}
export async function listToolMetadata(connection, client, options) {
    const tools = await withListingDeadline(connection.connectionName, "tools", () => client.getToolMetadata(options), connection.listingTimeoutMs);
    return tools.filter((tool) => passesToolFilter(tool.operationId === undefined ? [tool.name] : [tool.name, tool.operationId], connection.tools));
}
export function listingFailureMessage(connectionName, error) {
    if (error instanceof ListingTimeoutError)
        return error.message;
    return isConnectionAuthorizationFailedError(error)
        ? `Authorization failed for "${connectionName}": ${error.message}`
        : `Failed to load tools for "${connectionName}": ${toErrorMessage(error)}`;
}
async function interactiveAuthorization(connection) {
    const authorization = await resolveConnectionAuthorization(connection);
    if (authorization === undefined || !supportsInteractiveAuthorization(authorization)) {
        return undefined;
    }
    return {
        scope: connection.connectionName,
        instanceId: connection.instanceId,
        connection: { url: connection.url ?? "" },
        authorization,
    };
}
function assertPendingSignInInstance(connection, ctx) {
    for (const result of getAuthorizationResults(ctx)) {
        if (result.name !== connection.connectionName || result.instanceId === undefined)
            continue;
        if (result.instanceId === connection.instanceId)
            continue;
        throw new Error(`Authorization for "${result.name}" cannot complete because its resolved connection changed while sign-in was pending. Sign in again with ${CALL_TOOL_NAME}({ name: "${result.name}" }).`);
    }
}
