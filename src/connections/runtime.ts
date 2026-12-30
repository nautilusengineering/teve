import { createHash } from "node:crypto";
import { userInfo } from "node:os";
import { ApplicationFailure } from "@temporalio/activity";
import type { SessionAuthContext } from "../channels/shims/channel.js";
import { AuthKey, ContextContainer, contextStorage, setSteeredBy } from "../sandbox/shims/context.js";
import { withModelCall } from "../vendor/eve/connections/runtime/identity-hold.js";
import { isEveDevEnvironment } from "../sandbox/shims/environment.js";
import {
  type ConnectionAuthorizationChallenge,
  ConnectionAuthorizationFailedError,
} from "../vendor/eve/connections/errors.js";
import { ContextKey } from "../vendor/eve/context/key.js";
import { createEveConnectionCallbackRoutePath } from "../vendor/eve/protocol/routes.js";
import { McpConnectionClient } from "../vendor/eve/connections/runtime/mcp-client.js";
import { type McpClientPool, mcpClientPool } from "../vendor/eve/connections/runtime/mcp-client-pool.js";
import { principalKey, resolveConnectionPrincipal } from "../vendor/eve/connections/runtime/principal.js";
import {
  type AuthorizationCallback,
  type ConnectionClient,
  type ConnectionAuthorizationContext,
  type ConnectionPrincipal,
  type ConnectionToolMetadata,
  type HeadersDefinition,
  type InteractiveAuthorizationDefinition,
  supportsInteractiveAuthorization,
} from "../vendor/eve/shared/connection-types.js";
import type { JsonValue } from "../vendor/eve/shared/json.js";
import { type CatalogCall, type DeferredTools, runCatalogTool } from "./catalog.js";
import type { McpToolCatalogCache, SubscriptionSource } from "./shims/eve.js";
import {
  type AuthorizationResult,
  type ConnectionRegistry,
  ConnectionSessionKey,
  hasConnectionApproval,
  PendingAuthorizationResultKey,
  type ResolvedConnectionDefinition,
  resolveAuthorizationCallbackUrl,
  resolveConnectionAuthorization,
  type SignInOutcome,
  SignInOutcomesKey,
  SignInRequiredError,
  stampChallengeDisplayName,
} from "./shims/eve.js";

export type { SignInOutcome };

export const PUBLIC_URL_ENV = "TEVE_PUBLIC_URL";

const DEFAULT_CATALOG_TTL_MS = 5 * 60_000;
const DEV_CATALOG_TTL_MS = 10_000;
const DEFAULT_CATALOG_MAX_ENTRIES = 256;

interface CatalogRecord {
  readonly at: number;
  readonly tools?: readonly ConnectionToolMetadata[];
}

const CatalogScopeKey = new ContextKey<{ readonly agentRevision: string; readonly sessionId: string }>(
  "teve.mcpCatalogScope"
);

function staticHeadersSummary(headers: Readonly<HeadersDefinition> | undefined): {
  readonly dynamic: "fn" | readonly string[];
  readonly static: readonly (readonly [string, string])[];
} | null {
  if (headers === undefined) return null;
  if (typeof headers === "function") return { dynamic: "fn", static: [] };
  const staticEntries: [string, string][] = [];
  const dynamicNames: string[] = [];
  for (const [name, value] of Object.entries(headers)) {
    const lower = name.toLowerCase();
    if (typeof value === "string") staticEntries.push([lower, value]);
    else dynamicNames.push(lower);
  }
  staticEntries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  dynamicNames.sort();
  return { dynamic: dynamicNames, static: staticEntries };
}

export function connectionConfigFingerprint(connection: ResolvedConnectionDefinition): string {
  const authorization = connection.authorization;
  const authSummary =
    authorization === undefined
      ? null
      : typeof authorization === "function"
        ? "resolver"
        : {
            connector: authorization.vercelConnect?.connector ?? null,
            principalType: authorization.principalType,
          };
  const providedArgs = Object.keys(connection.toolCall?.providedArguments ?? {}).sort();
  return createHash("sha256")
    .update(
      JSON.stringify([
        connection.connectionName,
        connection.url,
        connection.instanceId ?? null,
        authSummary,
        staticHeadersSummary(connection.headers),
        connection.forwardPrincipal === true,
        connection.protocolVersionDiscovery ?? null,
        providedArgs,
      ])
    )
    .digest("base64url")
    .slice(0, 22);
}

function staticHeadersFingerprint(headers: Readonly<HeadersDefinition> | undefined): string | undefined {
  if (headers === undefined || typeof headers === "function") return undefined;
  const entries: [string, string][] = [];
  for (const [name, value] of Object.entries(headers)) {
    if (typeof value !== "string") return undefined;
    entries.push([name.toLowerCase(), value]);
  }
  entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return createHash("sha256")
    .update("teve.mcpToolCatalog.staticHeaders\0")
    .update(JSON.stringify(entries))
    .digest("base64url");
}

async function resolveCatalogKey(
  connection: ResolvedConnectionDefinition,
  ctx: ContextContainer
): Promise<string | undefined> {
  const scope = ctx.get(CatalogScopeKey);
  if (scope === undefined) return undefined;
  try {
    const authorization = await resolveConnectionAuthorization(connection);
    const principal =
      authorization === undefined
        ? undefined
        : resolveConnectionPrincipal(connection.connectionName, authorization, ctx);
    const staticHeadersDigest = staticHeadersFingerprint(connection.headers);
    const dynamicHeaders = connection.headers !== undefined && staticHeadersDigest === undefined;
    const authKind =
      authorization === undefined ? "none" : authorization.principalType === "app" ? "app" : "user";
    const connector = authorization?.vercelConnect?.connector ?? null;
    const principalId = principal === undefined ? null : principalKey(principal);
    const callerScope =
      dynamicHeaders || typeof connection.authorization === "function"
        ? ["session", authKind, scope.sessionId, ctx.get(AuthKey) ?? null, principalId, connector]
        : connection.forwardPrincipal === true
          ? ["forwarded", authKind, ctx.get(AuthKey) ?? null, principalId, connector]
          : authKind === "none"
            ? ["anonymous"]
            : authKind === "app"
              ? ["app", connector]
              : ["user", principalId, connector];
    const providedArgs = Object.keys(connection.toolCall?.providedArguments ?? {}).sort();
    return createHash("sha256")
      .update(
        JSON.stringify([
          scope.agentRevision,
          connection.connectionName,
          connection.url,
          providedArgs,
          staticHeadersDigest ?? null,
          callerScope,
        ])
      )
      .digest("base64url");
  } catch {
    return undefined;
  }
}

export class TeveMcpToolCatalogCache implements McpToolCatalogCache {
  readonly #records = new Map<string, CatalogRecord>();
  readonly #explicitTtlMs: number | undefined;
  readonly #maxEntries: number;
  readonly #now: () => number;

  constructor(options: { readonly maxEntries?: number; readonly now?: () => number; readonly ttlMs?: number } = {}) {
    this.#explicitTtlMs = options.ttlMs;
    this.#maxEntries = options.maxEntries ?? DEFAULT_CATALOG_MAX_ENTRIES;
    this.#now = options.now ?? (() => Date.now());
  }

  async read(connection: ResolvedConnectionDefinition): Promise<readonly ConnectionToolMetadata[] | undefined> {
    const ctx = contextStorage.getStore();
    if (ctx === undefined) return undefined;
    const key = await resolveCatalogKey(connection, ctx);
    if (key === undefined) return undefined;
    const record = this.#records.get(key);
    if (record === undefined) return undefined;
    if (record.at + this.#ttlMs() <= this.#now()) {
      this.#records.delete(key);
      return undefined;
    }
    this.#records.delete(key);
    this.#records.set(key, record);
    return record.tools;
  }

  async write(connection: ResolvedConnectionDefinition, metadata: readonly ConnectionToolMetadata[]): Promise<void> {
    if (hasConnectionApproval()) return;
    const ctx = contextStorage.getStore();
    if (ctx === undefined) return;
    const key = await resolveCatalogKey(connection, ctx);
    if (key === undefined) return;
    this.#putRecord(key, { at: this.#now(), tools: metadata });
  }

  async invalidate(connection: ResolvedConnectionDefinition): Promise<void> {
    const ctx = contextStorage.getStore();
    if (ctx === undefined) return;
    const key = await resolveCatalogKey(connection, ctx);
    if (key === undefined) return;
    this.#records.delete(key);
  }

  clear(): void {
    this.#records.clear();
  }

  #ttlMs(): number {
    return this.#explicitTtlMs ?? (isEveDevEnvironment() ? DEV_CATALOG_TTL_MS : DEFAULT_CATALOG_TTL_MS);
  }

  #putRecord(key: string, record: CatalogRecord): void {
    this.#records.delete(key);
    this.#records.set(key, record);
    while (this.#records.size > this.#maxEntries) {
      const oldest = this.#records.keys().next().value;
      if (oldest === undefined) break;
      this.#records.delete(oldest);
    }
  }
}

const mcpToolCatalogCache = new TeveMcpToolCatalogCache();

export async function closeIdleMcpClients(): Promise<void> {
  await mcpClientPool.closeIdle();
}

export async function clearConnectionRuntimeCaches(): Promise<void> {
  mcpToolCatalogCache.clear();
  await mcpClientPool.closeIdle();
}

interface ConnectionClientSharing {
  readonly catalogCache: McpToolCatalogCache;
  readonly pool: McpClientPool;
  readonly scope: string;
}

class Connections implements ConnectionRegistry {
  private readonly clients = new Map<string, ConnectionClient>();
  private readonly pooled = new Set<McpConnectionClient>();

  constructor(
    private readonly connections: readonly ResolvedConnectionDefinition[],
    private readonly sharing?: ConnectionClientSharing
  ) {}

  getConnections = () => this.connections;
  getConnectionNames = () => this.connections.map((connection) => connection.connectionName);

  getClient(connectionName: string): ConnectionClient {
    const existing = this.clients.get(connectionName);
    if (existing !== undefined) return existing;
    const connection = this.connections.find((candidate) => candidate.connectionName === connectionName);
    if (connection === undefined) throw new Error(`No connection is named "${connectionName}".`);
    if (this.sharing !== undefined) {
      const client = this.sharing.pool.acquire(this.sharing.scope, connection, {
        catalogCache: this.sharing.catalogCache,
        key: connectionConfigFingerprint(connection),
      });
      this.pooled.add(client);
      this.clients.set(connectionName, client);
      return client;
    }
    const client = new McpConnectionClient(connection);
    this.clients.set(connectionName, client);
    return client;
  }

  async dispose(discard = false): Promise<void> {
    const clients = [...this.clients.values()];
    this.clients.clear();
    await Promise.allSettled(
      clients.map((client) => {
        if (this.sharing !== undefined && client instanceof McpConnectionClient && this.pooled.has(client)) {
          this.pooled.delete(client);
          return this.sharing.pool.release(client, { discard });
        }
        return client.close();
      })
    );
    this.pooled.clear();
  }
}

export interface ConnectionCaller {
  readonly agentRevision?: string;
  readonly sessionId: string;
  readonly turnId: string;
  readonly auth: SessionAuthContext | null;
  readonly steeredBy?: readonly SessionAuthContext[];
  readonly steeredByUnidentified?: true;
}

export function callerAuth(auth: SessionAuthContext | null): SessionAuthContext | null {
  if (!isEveDevEnvironment() || (auth !== null && auth.principalType !== "local-dev")) return auth;
  return { attributes: {}, authenticator: "local-dev", principalId: userInfo().username, principalType: "user" };
}

async function withCaller<T>(caller: ConnectionCaller, completed: readonly AuthorizationResult[], work: (context: ContextContainer) => Promise<T>): Promise<T> {
  const context = new ContextContainer();
  context.set(AuthKey, callerAuth(caller.auth));
  setSteeredBy(context, caller.steeredBy, caller.steeredByUnidentified);
  context.set(ConnectionSessionKey, { id: caller.sessionId, turnId: caller.turnId });
  context.set(CatalogScopeKey, { agentRevision: caller.agentRevision ?? "", sessionId: caller.sessionId });
  if (completed.length > 0) context.set(PendingAuthorizationResultKey, completed);
  return await contextStorage.run(context, () => work(context));
}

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

export async function callConnection(
  connections: readonly ResolvedConnectionDefinition[],
  caller: ConnectionCaller,
  request: { tool: string; input: unknown; completed?: readonly CompletedSignIn[] },
  call: CatalogCall,
  own?: { deferred: DeferredTools; subscriptions?: readonly SubscriptionSource[]; prepare(context: ContextContainer): void }
): Promise<ConnectionToolResult> {
  const scope = JSON.stringify([caller.agentRevision ?? "", caller.sessionId, callerAuth(caller.auth)]);
  const registry = new Connections(connections, { catalogCache: mcpToolCatalogCache, pool: mcpClientPool, scope });
  const completed = (request.completed ?? []).map(
    ({ callbackUrl, ...rest }): AuthorizationResult => ({ ...rest, hookUrl: callbackUrl })
  );
  return await withCaller(caller, completed, async (context) => {
    own?.prepare(context);
    const signedIn = () => {
      const outcomes = context.get(SignInOutcomesKey);
      return outcomes === undefined ? {} : { signedIn: outcomes };
    };
    let discard = false;
    try {
      const output = await withModelCall(() =>
        runCatalogTool(registry, request.tool, request.input, call, own?.deferred, own?.subscriptions)
      );
      return { output: output ?? null, ...signedIn() };
    } catch (error) {
      if (call.abortSignal.aborted) {
        discard = true;
        throw error;
      }
      if (error instanceof SignInRequiredError) return { signIn: error.connection, ...signedIn() };
      return { error: error instanceof Error ? error.message : String(error), ...signedIn() };
    } finally {
      await registry.dispose(discard);
    }
  });
}

export interface StartedSignIn {
  callbackUrl: string;
  challenge: ConnectionAuthorizationChallenge;
  resume?: JsonValue;
  grant?: string;
  principal: ConnectionPrincipal;
  principalId?: string;
}

/** The last path segment of a callback URL. It names the session, and `nonce` proves that the session made the URL. */
export const callbackToken = (sessionId: string, nonce: string): string =>
  `${Buffer.from(sessionId).toString("base64url")}.${nonce}`;

export function parseCallbackToken(token: string): { sessionId: string; nonce: string } | undefined {
  const [encoded, nonce, ...rest] = token.split(".");
  if (!encoded || !nonce || rest.length > 0) return undefined;
  return { sessionId: Buffer.from(encoded, "base64url").toString("utf8"), nonce };
}

/**
 * Adapted from startScopedAuthorization in runtime/connections/scoped-authorization.ts,
 * vercel/eve@08034cde67d2.
 * Copyright 2026 Vercel, Inc., Apache-2.0; see src/vendor/eve/LICENSE.
 */
export async function startConnectionSignIn(
  connection: ResolvedConnectionDefinition,
  caller: ConnectionCaller,
  attempt: { attemptId: string; nonce: string; publicUrl: string | undefined },
  connectionContext: ConnectionAuthorizationContext = { url: connection.url },
): Promise<StartedSignIn> {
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
      const path = createEveConnectionCallbackRoutePath(
        name,
        attempt.attemptId,
        callbackToken(caller.sessionId, attempt.nonce)
      );
      const callbackUrl = resolveAuthorizationCallbackUrl({
        authorization,
        callbackUrl: new URL(path, attempt.publicUrl).toString(),
      });
      const interactive = authorization as InteractiveAuthorizationDefinition<JsonValue>;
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
    } catch (error) {
      // The model reads the message. A second attempt would ask the provider for a second challenge.
      throw ApplicationFailure.nonRetryable(error instanceof Error ? error.message : String(error));
    }
  });
}
