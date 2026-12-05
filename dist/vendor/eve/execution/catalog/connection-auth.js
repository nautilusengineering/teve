// Copied from vercel/eve@53cecd7e58f1, packages/eve/src/execution/catalog/connection-auth.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import { isConnectionAuthorizationFailedError, isConnectionAuthorizationRequiredError, } from "../../connections/errors.js";
import { getAuthorizationResults } from "../../../../connections/shims/eve.js";
import { createLogger } from "../../../../sandbox/shims/logging.js";
import { passesToolFilter } from "../../runtime/connections/mcp-client.js";
import { resolveConnectionAuthorization } from "../../../../connections/shims/eve.js";
import { createAuthorizationExecution, } from "../../../../connections/shims/eve.js";
import { supportsInteractiveAuthorization, } from "../../shared/connection-types.js";
import { toErrorMessage } from "../../shared/errors.js";
import { CALL_TOOL_NAME } from "../../../../connections/catalog-tools.js";
const log = createLogger("framework.catalog-connections");
export async function completeConnectionSignIn(registry, connection) {
    assertPendingSignInInstance(connection);
    const scoped = await interactiveAuthorization(connection);
    const auth = createAuthorizationExecution();
    if (scoped !== undefined)
        await auth.complete(scoped);
    const client = registry.getClient(connection.connectionName);
    if (scoped !== undefined && auth.isJustAuthorized(scoped))
        await client.close();
    return { auth, client, scoped };
}
export async function listConnectionTools(connection, { auth, client, scoped }) {
    const name = connection.connectionName;
    try {
        return { tools: await listToolMetadata(connection, client) };
    }
    catch (error) {
        if (!isConnectionAuthorizationRequiredError(error)) {
            log.warn("failed to load connection tools", { connection: name, error });
            return {
                ...(isConnectionAuthorizationFailedError(error) && { error }),
                failure: listingFailureMessage(name, error),
            };
        }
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
}
const LISTING_TIMEOUT_MS = 10_000;
class ListingTimeoutError extends Error {
}
export async function listToolMetadata(connection, client) {
    const { connectionName } = connection;
    let timer;
    const deadline = new Promise((_, reject) => {
        timer = setTimeout(() => {
            reject(new ListingTimeoutError(`"${connectionName}" did not list its tools within ${LISTING_TIMEOUT_MS / 1000}s. Try again later.`));
        }, LISTING_TIMEOUT_MS);
    });
    try {
        const tools = await listConnectionMetadata(connectionName, client, deadline);
        return tools.filter((tool) => passesToolFilter(tool.operationId === undefined ? [tool.name] : [tool.name, tool.operationId], connection.tools));
    }
    finally {
        clearTimeout(timer);
    }
}
async function listConnectionMetadata(connectionName, client, deadline) {
    const remoteListing = Promise.race([client.getToolMetadata(), deadline]);
    const actions = client.eventActions;
    if (actions === undefined)
        return remoteListing;
    const [remoteResult, actionResult] = await Promise.allSettled([
        remoteListing,
        listEventActions(connectionName, actions, deadline),
    ]);
    for (const result of [remoteResult, actionResult]) {
        if (result.status === "rejected" && isConnectionAuthorizationRequiredError(result.reason))
            throw result.reason;
    }
    const generated = actionResult.status === "fulfilled" ? actionResult.value : [];
    if (remoteResult.status === "rejected") {
        if (generated.length > 0)
            return generated;
        throw remoteResult.reason;
    }
    const remote = remoteResult.value;
    if (remote.some((tool) => actions.ownsName(tool.name)))
        throw new Error("Remote tool names conflict with eve's event action namespace.");
    return [...remote, ...generated];
}
async function listEventActions(connectionName, actions, deadline) {
    try {
        return await Promise.race([actions.metadata(), deadline]);
    }
    catch (error) {
        if (isConnectionAuthorizationRequiredError(error))
            throw error;
        log.warn("failed to discover connection events", { connection: connectionName, error });
        return actions.recoveryMetadata();
    }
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
function assertPendingSignInInstance(connection) {
    for (const result of getAuthorizationResults()) {
        if (result.name !== connection.connectionName || result.instanceId === undefined)
            continue;
        if (result.instanceId === connection.instanceId)
            continue;
        throw new Error(`Authorization for "${result.name}" cannot complete because its resolved connection changed while sign-in was pending. Sign in again with ${CALL_TOOL_NAME}({ name: "${result.name}" }).`);
    }
}
