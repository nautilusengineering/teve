import type { ChannelEventCatalog, SessionAuthContext } from "../../channels/shims/channel.js";
import type { Approval } from "../../approval/definition.js";
import type { ParentSession } from "../../execution/tasks/types.js";
import type { RuntimeSandboxSession } from "../../vendor/eve/shared/sandbox-session.js";
import { type ConnectionAuthorizationChallenge } from "../../vendor/eve/connections/errors.js";
import { ContextKey, type ContextReader } from "../../vendor/eve/context/key.js";
import { type AuthorizationCallback, type AuthorizationDefinition, type ConnectionAuthResolver, type ConnectionAuthorizationContext, type ConnectionCallbackContext, type ConnectionClient, type ConnectionPrincipal, type ConnectionToolMetadata, type HeadersDefinition, type TokenResult, type ToolFilterDefinition } from "../../vendor/eve/shared/connection-types.js";
import type { JsonValue } from "../../vendor/eve/shared/json.js";
export declare const SUBSCRIBE_TOOL = "teve__subscribe";
export { readEventCatalog } from "../../subscriptions/events.js";
export declare const SIGN_IN_DECLINED = "access_denied";
export declare const ConnectionSessionKey: ContextKey<{
    readonly id: string;
    readonly turnId: string;
}>;
export interface SessionAuth {
    readonly current: SessionAuthContext | null;
    readonly initiator: SessionAuthContext | null;
}
export type SessionParent = ParentSession;
export interface SessionPredecessor {
    readonly sessionId: string;
}
export interface SessionTurn {
    readonly id: string;
    readonly sequence: number;
}
export interface SessionContext {
    readonly session: {
        readonly id: string;
        readonly auth: SessionAuth;
        readonly turn: SessionTurn;
    };
    getSandbox(): Promise<RuntimeSandboxSession>;
}
export declare function buildConnectionCallbackContext(): ConnectionCallbackContext;
export declare const ConnectionApprovalActiveKey: ContextKey<boolean>;
export declare const hasConnectionApproval: () => boolean;
export declare const readTurnPrincipals: () => undefined;
export declare const FORWARDED_PRINCIPAL_HEADER = "eve-forwarded-principal";
export declare function encodeForwardedPrincipalHeader(..._arguments: unknown[]): string;
export type ConnectionEventsBackend = unknown;
export declare const readConnectionEventsBackend: (_value: unknown) => undefined;
export interface ResolvedConnectionDefinition {
    readonly approval?: Approval<Record<string, unknown>>;
    readonly connectionName: string;
    readonly description: string;
    readonly url: string;
    readonly protocol: "mcp";
    readonly authorization?: Readonly<AuthorizationDefinition> | ConnectionAuthResolver;
    readonly headers?: Readonly<HeadersDefinition>;
    readonly tools?: Readonly<ToolFilterDefinition>;
    readonly listingTimeoutMs?: number;
    readonly protocolVersionDiscovery?: boolean;
    readonly experimental_events?: undefined;
    readonly forwardPrincipal?: boolean;
    readonly toolCall?: {
        readonly providedArguments?: undefined;
    };
    readonly instanceId?: undefined;
}
export interface SubscriptionSource {
    readonly channelName: string;
    readonly catalog: ChannelEventCatalog;
}
export interface SubscriptionSources {
    readonly channels: readonly SubscriptionSource[];
    readonly connections: readonly ResolvedConnectionDefinition[];
}
export interface McpToolCatalogCache {
    invalidate(connection: ResolvedConnectionDefinition): Promise<void>;
    read(connection: ResolvedConnectionDefinition): Promise<readonly ConnectionToolMetadata[] | undefined>;
    write(connection: ResolvedConnectionDefinition, metadata: readonly ConnectionToolMetadata[]): Promise<void>;
}
export interface ConnectionRegistry {
    dispose(): Promise<void>;
    getClient(connectionName: string): ConnectionClient;
    getConnectionNames(): readonly string[];
    getConnections(): readonly ResolvedConnectionDefinition[];
}
export declare class ConnectionEventActions {
    constructor(..._arguments: unknown[]);
    getEvents(): Promise<never>;
    metadata(): Promise<never>;
    recoveryMetadata(): never;
    execute(..._arguments: unknown[]): Promise<never>;
}
export declare const isEventAction: (_name: string) => boolean;
export declare const omitProvidedArgumentsFromSchema: <T>(schema: T, _names: readonly string[]) => T;
export declare const resolveProvidedArguments: (input: {
    readonly args: unknown;
    readonly [field: string]: unknown;
}) => Promise<unknown>;
type Traced<T> = {
    readonly [field: string]: unknown;
} & T;
export declare const createMcpTraceFetch: (input: Traced<{
    readonly fetcher: typeof fetch;
}>) => typeof fetch;
export declare const withMcpToolCallSpan: <T>(input: Traced<{
    readonly execute: () => Promise<T>;
}>) => Promise<T>;
export declare const withMcpToolsListSpan: <T>(input: Traced<{
    readonly execute: () => Promise<T>;
}>) => Promise<T>;
export interface HarnessToolDefinition {
    readonly name: string;
    readonly description: string;
    readonly inputSchema: Record<string, unknown>;
    readonly outputSchema?: undefined;
    readonly deferred?: boolean;
    readonly frameworkTool?: boolean;
    readonly label?: unknown;
    readonly execute?: (input: any, options?: {
        readonly ctx?: ContextReader;
    }) => unknown;
}
export interface CatalogSkill {
    readonly deferred: boolean;
    readonly description: string;
    readonly name: string;
    readonly path?: string;
}
export declare function connectionSignInEntry(_registry: ConnectionRegistry, connection: ResolvedConnectionDefinition): HarnessToolDefinition;
export declare function resolveConnectionAuthorization(connection: ResolvedConnectionDefinition, ctx?: SessionContext): Promise<Readonly<AuthorizationDefinition> | undefined>;
export interface AuthorizationResult {
    readonly name: string;
    readonly attemptId: string;
    readonly instanceId?: undefined;
    readonly hookUrl: string;
    readonly resume?: JsonValue;
    readonly callback: AuthorizationCallback;
    readonly principal?: ConnectionPrincipal;
}
export declare const PendingAuthorizationResultKey: ContextKey<readonly AuthorizationResult[]>;
export declare const getAuthorizationResults: (ctx?: ContextReader) => readonly AuthorizationResult[];
export interface SignInOutcome {
    readonly name: string;
    readonly attemptId: string;
    readonly ok: boolean;
    readonly message?: string;
    readonly reason?: string;
}
export declare const SignInOutcomesKey: ContextKey<SignInOutcome[]>;
export interface ScopedAuthorization {
    readonly instanceId?: undefined;
    readonly scope: string;
    readonly authorization: Readonly<AuthorizationDefinition>;
    readonly connection: ConnectionAuthorizationContext;
}
export declare class SignInRequiredError extends Error {
    readonly connection: string;
    readonly name = "SignInRequiredError";
    constructor(connection: string);
}
export declare function createAuthorizationExecution(): {
    complete(scoped: ScopedAuthorization, completeOptions?: {
        readonly afterComplete?: () => Promise<void>;
    }): Promise<void>;
    isJustAuthorized: (scoped: ScopedAuthorization) => boolean;
    handleError(error: unknown, scoped?: ScopedAuthorization): never;
};
export declare function resolveScopedToken(input: ScopedAuthorization): Promise<TokenResult>;
export declare function evictScopedToken(input: ScopedAuthorization): Promise<void>;
/** Vercel Connect accepts a local callback URL only on `localhost`. */
export declare function resolveAuthorizationCallbackUrl(input: {
    readonly authorization: Readonly<AuthorizationDefinition>;
    readonly callbackUrl: string;
}): string;
export declare function stampChallengeDisplayName(challenge: ConnectionAuthorizationChallenge, authorization: Readonly<AuthorizationDefinition>): ConnectionAuthorizationChallenge;
