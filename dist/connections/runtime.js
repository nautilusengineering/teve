import { userInfo } from "node:os";
import { ApplicationFailure } from "@temporalio/activity";
import { AuthKey, ContextContainer, contextStorage, setSteeredBy } from "../sandbox/shims/context.js";
import { withModelCall } from "../vendor/eve/runtime/connections/identity-hold.js";
import { isEveDevEnvironment } from "../sandbox/shims/environment.js";
import { ConnectionAuthorizationFailedError, } from "../vendor/eve/connections/errors.js";
import { createEveConnectionCallbackRoutePath } from "../vendor/eve/protocol/routes.js";
import { McpConnectionClient } from "../vendor/eve/runtime/connections/mcp-client.js";
import { resolveConnectionPrincipal } from "../vendor/eve/runtime/connections/principal.js";
import { supportsInteractiveAuthorization, } from "../vendor/eve/shared/connection-types.js";
import { runCatalogTool } from "./catalog.js";
import { ConnectionSessionKey, PendingAuthorizationResultKey, resolveAuthorizationCallbackUrl, resolveConnectionAuthorization, SignInOutcomesKey, SignInRequiredError, stampChallengeDisplayName, } from "./shims/eve.js";
export const PUBLIC_URL_ENV = "TEVE_PUBLIC_URL";
class Connections {
    connections;
    clients = new Map();
    constructor(connections) {
        this.connections = connections;
    }
    getConnections = () => this.connections;
    getConnectionNames = () => this.connections.map((connection) => connection.connectionName);
    getClient(connectionName) {
        const existing = this.clients.get(connectionName);
        if (existing !== undefined)
            return existing;
        const connection = this.connections.find((candidate) => candidate.connectionName === connectionName);
        if (connection === undefined)
            throw new Error(`No connection is named "${connectionName}".`);
        const client = new McpConnectionClient(connection);
        this.clients.set(connectionName, client);
        return client;
    }
    async dispose() {
        await Promise.allSettled([...this.clients.values()].map((client) => client.close()));
        this.clients.clear();
    }
}
export function callerAuth(auth) {
    if (!isEveDevEnvironment() || (auth !== null && auth.principalType !== "local-dev"))
        return auth;
    return { attributes: {}, authenticator: "local-dev", principalId: userInfo().username, principalType: "user" };
}
async function withCaller(caller, completed, work) {
    const context = new ContextContainer();
    context.set(AuthKey, callerAuth(caller.auth));
    setSteeredBy(context, caller.steeredBy, caller.steeredByUnidentified);
    context.set(ConnectionSessionKey, { id: caller.sessionId, turnId: caller.turnId });
    if (completed.length > 0)
        context.set(PendingAuthorizationResultKey, completed);
    return await contextStorage.run(context, () => work(context));
}
export async function callConnection(connections, caller, request, call, own) {
    const registry = new Connections(connections);
    const completed = (request.completed ?? []).map(({ callbackUrl, ...rest }) => ({ ...rest, hookUrl: callbackUrl }));
    return await withCaller(caller, completed, async (context) => {
        own?.prepare(context);
        const signedIn = () => {
            const outcomes = context.get(SignInOutcomesKey);
            return outcomes === undefined ? {} : { signedIn: outcomes };
        };
        try {
            const output = await withModelCall(() => runCatalogTool(registry, request.tool, request.input, call, own?.deferred, own?.subscriptions));
            return { output: output ?? null, ...signedIn() };
        }
        catch (error) {
            if (call.abortSignal.aborted)
                throw error;
            if (error instanceof SignInRequiredError)
                return { signIn: error.connection, ...signedIn() };
            return { error: error instanceof Error ? error.message : String(error), ...signedIn() };
        }
        finally {
            await registry.dispose();
        }
    });
}
/** The last path segment of a callback URL. It names the session, and `nonce` proves that the session made the URL. */
export const callbackToken = (sessionId, nonce) => `${Buffer.from(sessionId).toString("base64url")}.${nonce}`;
export function parseCallbackToken(token) {
    const [encoded, nonce, ...rest] = token.split(".");
    if (!encoded || !nonce || rest.length > 0)
        return undefined;
    return { sessionId: Buffer.from(encoded, "base64url").toString("utf8"), nonce };
}
/**
 * Adapted from startScopedAuthorization in runtime/connections/scoped-authorization.ts,
 * vercel/eve@08034cde67d2.
 * Copyright 2026 Vercel, Inc., Apache-2.0; see src/vendor/eve/LICENSE.
 */
export async function startConnectionSignIn(connection, caller, attempt, connectionContext = { url: connection.url }) {
    const name = connection.connectionName;
    return await withCaller(caller, [], async (context) => {
        try {
            const authorization = await resolveConnectionAuthorization(connection);
            if (authorization === undefined || !supportsInteractiveAuthorization(authorization)) {
                throw new ConnectionAuthorizationFailedError(name, {
                    message: `"${name}" requires authorization and cannot start interactive sign-in.`,
                    retryable: false,
                });
            }
            if (attempt.publicUrl === undefined) {
                throw new ConnectionAuthorizationFailedError(name, {
                    message: `Authorization for "${name}" requires sign-in, but no authorization callback URL could be minted for this run. Set ${PUBLIC_URL_ENV} to the address that a browser reaches this project's routes at.`,
                    reason: "authorization_callback_unavailable",
                    retryable: false,
                });
            }
            const principal = resolveConnectionPrincipal(name, authorization, context);
            const path = createEveConnectionCallbackRoutePath(name, attempt.attemptId, callbackToken(caller.sessionId, attempt.nonce));
            const callbackUrl = resolveAuthorizationCallbackUrl({
                authorization,
                callbackUrl: new URL(path, attempt.publicUrl).toString(),
            });
            const interactive = authorization;
            const { challenge, resume } = await interactive.startAuthorization({
                callbackUrl,
                connection: connectionContext,
                principal,
            });
            const grant = authorization.vercelConnect?.connector;
            const principalId = context.get(AuthKey)?.principalId;
            return {
                callbackUrl,
                challenge: stampChallengeDisplayName(challenge, authorization),
                principal,
                ...(resume !== undefined && { resume }),
                ...(grant !== undefined && { grant }),
                ...(principalId !== undefined && { principalId }),
            };
        }
        catch (error) {
            // The model reads the message. A second attempt would ask the provider for a second challenge.
            throw ApplicationFailure.nonRetryable(error instanceof Error ? error.message : String(error));
        }
    });
}
