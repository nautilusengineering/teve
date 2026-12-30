import type { SessionAuthContext } from "../channels/shims/channel.js";
import { ContextContainer } from "../sandbox/shims/context.js";
import { type ConnectionAuthorizationChallenge } from "../vendor/eve/connections/errors.js";
import { type AuthorizationCallback, type ConnectionAuthorizationContext, type ConnectionPrincipal, type ConnectionToolMetadata } from "../vendor/eve/shared/connection-types.js";
import type { JsonValue } from "../vendor/eve/shared/json.js";
import { type CatalogCall, type DeferredTools } from "./catalog.js";
import type { McpToolCatalogCache, SubscriptionSource } from "./shims/eve.js";
import { type ResolvedConnectionDefinition, type SignInOutcome } from "./shims/eve.js";
export type { SignInOutcome };
export declare const PUBLIC_URL_ENV = "TEVE_PUBLIC_URL";
export declare function connectionConfigFingerprint(connection: ResolvedConnectionDefinition): string;
export declare class TeveMcpToolCatalogCache implements McpToolCatalogCache {
    #private;
    constructor(options?: {
        readonly maxEntries?: number;
        readonly now?: () => number;
        readonly ttlMs?: number;
    });
    read(connection: ResolvedConnectionDefinition): Promise<readonly ConnectionToolMetadata[] | undefined>;
    write(connection: ResolvedConnectionDefinition, metadata: readonly ConnectionToolMetadata[]): Promise<void>;
    invalidate(connection: ResolvedConnectionDefinition): Promise<void>;
    clear(): void;
}
export declare function closeIdleMcpClients(): Promise<void>;
export declare function clearConnectionRuntimeCaches(): Promise<void>;
export interface ConnectionCaller {
    readonly agentRevision?: string;
    readonly sessionId: string;
    readonly turnId: string;
    readonly auth: SessionAuthContext | null;
    readonly steeredBy?: readonly SessionAuthContext[];
    readonly steeredByUnidentified?: true;
}
export declare function callerAuth(auth: SessionAuthContext | null): SessionAuthContext | null;
export interface CompletedSignIn {
    readonly name: string;
    readonly attemptId: string;
    readonly callbackUrl: string;
    readonly resume?: JsonValue;
    readonly callback: AuthorizationCallback;
    readonly principal?: ConnectionPrincipal;
}
export interface ConnectionToolResult {
    output?: unknown;
    error?: string;
    signIn?: string;
    signedIn?: SignInOutcome[];
}
export declare function callConnection(connections: readonly ResolvedConnectionDefinition[], caller: ConnectionCaller, request: {
    tool: string;
    input: unknown;
    completed?: readonly CompletedSignIn[];
}, call: CatalogCall, own?: {
    deferred: DeferredTools;
    subscriptions?: readonly SubscriptionSource[];
    prepare(context: ContextContainer): void;
}): Promise<ConnectionToolResult>;
export interface StartedSignIn {
    callbackUrl: string;
    challenge: ConnectionAuthorizationChallenge;
    resume?: JsonValue;
    grant?: string;
    principal: ConnectionPrincipal;
    principalId?: string;
}
/** The last path segment of a callback URL. It names the session, and `nonce` proves that the session made the URL. */
export declare const callbackToken: (sessionId: string, nonce: string) => string;
export declare function parseCallbackToken(token: string): {
    sessionId: string;
    nonce: string;
} | undefined;
/**
 * Adapted from startScopedAuthorization in runtime/connections/scoped-authorization.ts,
 * vercel/eve@08034cde67d2.
 * Copyright 2026 Vercel, Inc., Apache-2.0; see src/vendor/eve/LICENSE.
 */
export declare function startConnectionSignIn(connection: ResolvedConnectionDefinition, caller: ConnectionCaller, attempt: {
    attemptId: string;
    nonce: string;
    publicUrl: string | undefined;
}, connectionContext?: ConnectionAuthorizationContext): Promise<StartedSignIn>;
