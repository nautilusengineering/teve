// Authorization is adapted from runtime/connections/scoped-authorization.ts and
// runtime/connections/resolve-authorization.ts in vercel/eve@08034cde67d2.
// Copyright 2026 Vercel, Inc., Apache-2.0; see src/vendor/eve/LICENSE.
import { type AlsContext, AuthKey, contextStorage, loadContext } from "../../sandbox/shims/context.js";
import type { ChannelEventCatalog, SessionAuthContext } from "../../channels/shims/channel.js";
import type { Approval } from "../../approval/definition.js";
import type { ParentSession } from "../../execution/tasks/types.js";
import { SUBSCRIBE_TOOL_NAME } from "../catalog-tools.js";
import type { RuntimeSandboxSession } from "../../vendor/eve/shared/sandbox-session.js";
import {
  type ConnectionAuthorizationChallenge,
  ConnectionAuthorizationFailedError,
  isConnectionAuthorizationFailedError,
  isConnectionAuthorizationRequiredError,
} from "../../vendor/eve/connections/errors.js";
import { ContextKey, type ContextReader } from "../../vendor/eve/context/key.js";
import { displayProperName } from "../../vendor/eve/protocol/session-projection/display-name.js";
import {
  evictCachedToken,
  readCachedToken,
  writeCachedToken,
} from "../../vendor/eve/connections/runtime/authorization-tokens.js";
import { principalKey, resolveConnectionPrincipal } from "../../vendor/eve/connections/runtime/principal.js";
import {
  type AuthorizationCallback,
  type AuthorizationDefinition,
  type ConnectionAuthResolver,
  type ConnectionAuthorizationContext,
  type ConnectionCallbackContext,
  type ConnectionClient,
  type ConnectionPrincipal,
  type ConnectionToolMetadata,
  type HeadersDefinition,
  type InteractiveAuthorizationDefinition,
  supportsInteractiveAuthorization,
  type TokenResult,
  type ToolFilterDefinition,
} from "../../vendor/eve/shared/connection-types.js";
import type { JsonValue } from "../../vendor/eve/shared/json.js";
import { normalizeAuthorizationSpec } from "../../vendor/eve/shared/validate-authorization.js";

export const SUBSCRIBE_TOOL = SUBSCRIBE_TOOL_NAME;
export { readEventCatalog } from "../../subscriptions/events.js";

export const SIGN_IN_DECLINED = "access_denied";

export const ConnectionSessionKey = new ContextKey<{ readonly id: string; readonly turnId: string }>(
  "teve.connectionSession"
);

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

export function buildConnectionCallbackContext(): ConnectionCallbackContext {
  const context = loadContext();
  const session = context.get(ConnectionSessionKey);
  const auth = context.get(AuthKey) ?? null;
  const callback: SessionContext = {
    session: {
      id: session?.id ?? "",
      auth: { current: auth, initiator: auth },
      turn: { id: session?.turnId ?? "", sequence: 0 },
    },
    getSandbox: () => Promise.reject(new Error("A connection callback has no sandbox.")),
  };
  return callback as unknown as ConnectionCallbackContext;
}

export const ConnectionApprovalActiveKey = new ContextKey<boolean>("teve.connectionApprovalActive");

export const hasConnectionApproval = (): boolean =>
  contextStorage.getStore()?.get(ConnectionApprovalActiveKey) === true;

export const readTurnPrincipals = (): undefined => undefined;
export const FORWARDED_PRINCIPAL_HEADER = "eve-forwarded-principal";
export function encodeForwardedPrincipalHeader(..._arguments: unknown[]): string {
  throw new Error("teve does not forward a caller to an MCP server.");
}

export type ConnectionEventsBackend = unknown;
export const readConnectionEventsBackend = (_value: unknown): undefined => undefined;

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
  readonly toolCall?: { readonly providedArguments?: undefined };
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

export class ConnectionEventActions {
  constructor(..._arguments: unknown[]) {
    throw new Error("teve has no connection events.");
  }
  getEvents(): Promise<never> {
    throw new Error("teve has no connection events.");
  }
  metadata(): Promise<never> {
    throw new Error("teve has no connection events.");
  }
  recoveryMetadata(): never {
    throw new Error("teve has no connection events.");
  }
  execute(..._arguments: unknown[]): Promise<never> {
    throw new Error("teve has no connection events.");
  }
}
export const isEventAction = (_name: string): boolean => false;

export const omitProvidedArgumentsFromSchema = <T>(schema: T, _names: readonly string[]): T => schema;
export const resolveProvidedArguments = async (input: {
  readonly args: unknown;
  readonly [field: string]: unknown;
}): Promise<unknown> => input.args;

type Traced<T> = { readonly [field: string]: unknown } & T;
export const createMcpTraceFetch = (input: Traced<{ readonly fetcher: typeof fetch }>): typeof fetch => input.fetcher;
export const withMcpToolCallSpan = <T>(input: Traced<{ readonly execute: () => Promise<T> }>): Promise<T> =>
  input.execute();
export const withMcpToolsListSpan = <T>(input: Traced<{ readonly execute: () => Promise<T> }>): Promise<T> =>
  input.execute();

export interface HarnessToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
  readonly outputSchema?: undefined;
  readonly deferred?: boolean;
  readonly frameworkTool?: boolean;
  readonly label?: unknown;
  readonly execute?: (input: any, options?: { readonly ctx?: ContextReader }) => unknown;
}

export interface CatalogSkill {
  readonly deferred: boolean;
  readonly description: string;
  readonly name: string;
  readonly path?: string;
}

export function connectionSignInEntry(
  _registry: ConnectionRegistry,
  connection: ResolvedConnectionDefinition
): HarnessToolDefinition {
  const signIn = `Sign in to use the ${displayProperName(connection.connectionName)} tools`;
  return {
    deferred: true,
    description: connection.description === "" ? `${signIn}.` : `${signIn}: ${connection.description}`,
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    name: connection.connectionName,
  };
}

export async function resolveConnectionAuthorization(
  connection: ResolvedConnectionDefinition,
  ctx?: SessionContext
): Promise<Readonly<AuthorizationDefinition> | undefined> {
  const { authorization } = connection;
  if (typeof authorization !== "function") return authorization;
  const provider = await authorization((ctx ?? buildConnectionCallbackContext()) as never);
  return normalizeAuthorizationSpec(provider, `Connection "${connection.connectionName}" auth resolver:`);
}

export interface AuthorizationResult {
  readonly name: string;
  readonly attemptId: string;
  readonly instanceId?: undefined;
  readonly hookUrl: string;
  readonly resume?: JsonValue;
  readonly callback: AuthorizationCallback;
  readonly principal?: ConnectionPrincipal;
}

export const PendingAuthorizationResultKey = new ContextKey<readonly AuthorizationResult[]>(
  "eve.pendingAuthorizationResult"
);

export const getAuthorizationResults = (ctx?: ContextReader): readonly AuthorizationResult[] =>
  (ctx ?? contextStorage.getStore())?.get(PendingAuthorizationResultKey) ?? [];

export interface SignInOutcome {
  readonly name: string;
  readonly attemptId: string;
  readonly ok: boolean;
  readonly message?: string;
  readonly reason?: string;
}

export const SignInOutcomesKey = new ContextKey<SignInOutcome[]>("teve.signInOutcomes");

export interface ScopedAuthorization {
  readonly instanceId?: undefined;
  readonly scope: string;
  readonly authorization: Readonly<AuthorizationDefinition>;
  readonly connection: ConnectionAuthorizationContext;
}

export class SignInRequiredError extends Error {
  override readonly name = "SignInRequiredError";
  constructor(readonly connection: string) {
    super(`Connection "${connection}" requires a sign-in.`);
  }
}

export function createAuthorizationExecution() {
  const justAuthorized = new Set<string>();

  return {
    async complete(
      scoped: ScopedAuthorization,
      completeOptions?: { readonly afterComplete?: () => Promise<void> }
    ): Promise<void> {
      if (!justAuthorized.has(scoped.scope) && (await completeScopedAuthorization(scoped, completeOptions))) {
        justAuthorized.add(scoped.scope);
      }
    },
    isJustAuthorized: (scoped: ScopedAuthorization): boolean => justAuthorized.has(scoped.scope),
    handleError(error: unknown, scoped?: ScopedAuthorization): never {
      if (scoped === undefined || !isConnectionAuthorizationRequiredError(error)) throw error;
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

export async function resolveScopedToken(input: ScopedAuthorization): Promise<TokenResult> {
  const { scope, authorization, connection } = input;
  const ctx = contextStorage.getStore();
  const principal = resolveConnectionPrincipal(scope, authorization, ctx);
  if (ctx === undefined) return await authorization.getToken({ connection, principal });

  const key = principalKey(principal);
  const cached = readCachedToken(ctx, scope, key);
  if (cached !== undefined) return cached;

  const result = await authorization.getToken({ connection, principal });
  writeCachedToken(ctx, scope, key, result);
  return result;
}

export async function evictScopedToken(input: ScopedAuthorization): Promise<void> {
  const { scope, authorization, connection } = input;
  const ctx = contextStorage.getStore();
  if (ctx === undefined) return;
  let principal: ConnectionPrincipal;
  try {
    principal = resolveConnectionPrincipal(scope, authorization, ctx);
    evictCachedToken(ctx, scope, principalKey(principal));
  } catch {
    return;
  }
  try {
    await authorization.evict?.({ connection, principal });
  } catch {
  }
}

async function completeScopedAuthorization(
  input: ScopedAuthorization,
  options?: { readonly afterComplete?: () => Promise<void> }
): Promise<boolean> {
  const { scope, authorization, connection } = input;
  if (!supportsInteractiveAuthorization(authorization)) return false;

  const ctx: AlsContext = loadContext();
  const results = ctx.get(PendingAuthorizationResultKey) ?? [];
  const result = results.find((candidate) => candidate.name === scope);
  if (result === undefined) return false;
  ctx.set(
    PendingAuthorizationResultKey,
    results.filter((candidate) => candidate !== result)
  );

  const report = (outcome: Omit<SignInOutcome, "name" | "attemptId">) =>
    ctx.set(SignInOutcomesKey, (outcomes = []) => [...outcomes, { name: scope, attemptId: result.attemptId, ...outcome }]);
  try {
    if (result.callback.params.error === SIGN_IN_DECLINED) {
      throw new ConnectionAuthorizationFailedError(scope, {
        message: `Sign-in to "${scope}" was declined.`,
        reason: SIGN_IN_DECLINED,
        retryable: false,
      });
    }
    const interactive = authorization as InteractiveAuthorizationDefinition<JsonValue>;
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
  } catch (error) {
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

const LOCAL_HTTP_VERCEL_CONNECT_HOSTNAMES: ReadonlySet<string> = new Set(["127.0.0.1", "[::1]"]);

/** Vercel Connect accepts a local callback URL only on `localhost`. */
export function resolveAuthorizationCallbackUrl(input: {
  readonly authorization: Readonly<AuthorizationDefinition>;
  readonly callbackUrl: string;
}): string {
  if (input.authorization.vercelConnect === undefined || !URL.canParse(input.callbackUrl)) return input.callbackUrl;
  const url = new URL(input.callbackUrl);
  if (url.protocol !== "http:" || !LOCAL_HTTP_VERCEL_CONNECT_HOSTNAMES.has(url.hostname)) return input.callbackUrl;
  url.hostname = "localhost";
  return url.toString();
}

export function stampChallengeDisplayName(
  challenge: ConnectionAuthorizationChallenge,
  authorization: Readonly<AuthorizationDefinition>
): ConnectionAuthorizationChallenge {
  const displayName = authorization.displayName ?? challenge.displayName;
  return displayName === challenge.displayName ? challenge : { ...challenge, displayName };
}
