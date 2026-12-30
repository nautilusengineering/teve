// Catalog dispatch is adapted from execution/catalog/catalog-tools.ts and
// execution/catalog/connection-entry.ts in vercel/eve@08034cde67d2.
// Copyright 2026 Vercel, Inc., Apache-2.0; see src/vendor/eve/LICENSE.
import { type JsonSchema, schemaProblem } from "../json-schema.js";
import { flattenToolModelOutput } from "../sandbox/builtin-tools.js";
import type { ChannelDefinition } from "../channels/shims/channel.js";
import { isConnectionAuthorizationRequiredError } from "../vendor/eve/connections/errors.js";
import { connectionToolName } from "../vendor/eve/shared/connection-ownership.js";
import {
  completeConnectionSignIn,
  listConnectionTools,
} from "../vendor/eve/execution/catalog/connection-auth.js";
import { closestNames } from "../vendor/eve/execution/catalog/rank.js";
import { createSearchTool } from "../vendor/eve/execution/catalog/search.js";
import { connectionToolSignature } from "../vendor/eve/execution/catalog/signatures.js";
import { CALL_TOOL_NAME, SEARCH_TOOL_NAME, SUBSCRIBE_TOOL_NAME, STOP_SUBSCRIPTION_TOOL_NAME } from "./catalog-tools.js";
import { displayProperName } from "../vendor/eve/protocol/session-projection/display-name.js";
import { connectionToolModelOutput, toConnectionToolResult } from "../vendor/eve/connections/runtime/tool-result.js";
import type { ConnectionClient, ConnectionToolMetadata } from "../vendor/eve/shared/connection-types.js";
import type {
  ConnectionRegistry,
  HarnessToolDefinition,
  ResolvedConnectionDefinition,
  SubscriptionSource,
} from "./shims/eve.js";

export { CALL_TOOL_NAME, SEARCH_TOOL_NAME };

export const CALL_TIMEOUT_MS = 5 * 60_000;

const CALL_TOOL_DESCRIPTION = `Call a tool that isn't in your tool list by its exact name from ${SEARCH_TOOL_NAME}, with \`input\` matching its signature. Prefer connected services over web search or general knowledge when a request relates to them.`;

const CALL_TOOL_INPUT_SCHEMA: JsonSchema = {
  type: "object",
  properties: {
    name: { type: "string", description: `The tool's exact name, as ${SEARCH_TOOL_NAME} returns it.` },
    input: { type: "object", description: "Arguments matching the tool's signature. Defaults to {}." },
  },
  required: ["name"],
  additionalProperties: false,
};

export interface DeferredTools {
  readonly tools: readonly Pick<HarnessToolDefinition, "name" | "description" | "inputSchema">[];
  call(name: string, input: unknown): Promise<unknown>;
}

const searchTool = (
  registry: ConnectionRegistry | undefined,
  deferred: DeferredTools["tools"],
  connections: boolean,
  tools: boolean,
  subscriptions: readonly SubscriptionSource[],
) =>
  createSearchTool({
    connections: registry?.getConnections() ?? [],
    deferred,
    describe: (definition) => definition.description,
    reach: { connections, skills: false, tools, subscriptions: subscriptions.length > 0 },
    registry,
    skills: [],
    subscriptions: { channels: subscriptions, connections: [] },
  });

export function catalogToolManifests(
  reach: { connections: boolean; deferred?: boolean; subscriptions?: readonly SubscriptionSource[] } = { connections: true }
): { name: string; description: string; inputSchema: JsonSchema; readOnly?: true }[] {
  const hasCalls = reach.connections || reach.deferred === true;
  const subscriptions = reach.subscriptions ?? [];
  if (!hasCalls && subscriptions.length === 0) return [];
  const search = searchTool(undefined, [], reach.connections, hasCalls, subscriptions);
  return [
    { name: SEARCH_TOOL_NAME, description: search.description, inputSchema: search.inputSchema, readOnly: true as const },
    ...(hasCalls ? [{ name: CALL_TOOL_NAME, description: CALL_TOOL_DESCRIPTION, inputSchema: CALL_TOOL_INPUT_SCHEMA }] : []),
  ];
}

export function subscriptionSources(channels: ReadonlyMap<string, ChannelDefinition<any, any>>): SubscriptionSource[] {
  return [...channels].flatMap(([channelName, channel]) => {
    const subscriptions = channel.experimental?.subscriptions;
    return subscriptions === undefined ? [] : [{ channelName, catalog: subscriptions.catalog }];
  });
}

export function subscriptionIndex(sources: readonly SubscriptionSource[]): string {
  if (sources.length === 0) return "";
  return [
    "\n\n## Event subscriptions\n",
    `Use ${SEARCH_TOOL_NAME} to find events by keyword or with a source prefix below. Call ${SUBSCRIBE_TOOL_NAME} with the returned event signature and a finite duration in milliseconds. Keep its ID to stop it with ${STOP_SUBSCRIPTION_TOOL_NAME}({ id }).`,
    ...sources.map(({ channelName }) => `subscriptions__${channelName}__`).toSorted().map((prefix) => `- ${prefix}`),
  ].join("\n");
}

/** Builds the system-prompt index of discoverable connection tools. */
export function connectionIndex(connections: readonly ResolvedConnectionDefinition[]): string {
  if (connections.length === 0) return "";
  return [
    "\n\n## Connections\n",
    `Your connections have more tools than are loaded here. Before saying you have no tool for a task, look for one with ${SEARCH_TOOL_NAME}, which searches your own catalog, not the web. Call them with ${CALL_TOOL_NAME}({ name, input }).`,
    'Connections, whose tools are named <connection>__<tool>; search one connection\'s tools with "<connection>__":',
    ...connections
      .toSorted((a, b) => a.connectionName.localeCompare(b.connectionName))
      .map(({ connectionName, description }) =>
        description === "" ? `- ${connectionName}` : `- ${connectionName}: ${description}`
      ),
  ].join("\n");
}

export interface CatalogCall {
  readonly callId: string;
  readonly abortSignal: AbortSignal;
  readonly refreshMetadata?: boolean;
  readonly checkOperation?: (connection: ResolvedConnectionDefinition, tool: ConnectionToolMetadata) => unknown;
}

export function deferredToolIndex(
  groups: readonly { prefix: string; description?: string }[],
  unprefixedCount = 0
): string {
  if (groups.length === 0 && unprefixedCount === 0) return "";
  const lines = [
    "\n\n## More tools\n",
    `You have more tools than are loaded here. Before saying you have no tool for a task, look for one with ${SEARCH_TOOL_NAME}, which searches your own catalog, not the web. Call them with ${CALL_TOOL_NAME}({ name, input }).`,
  ];
  if (groups.length > 0) {
    lines.push(
      'Tools, by the start of their names; search one set with "<start>":',
      ...groups
        .toSorted((a, b) => a.prefix.localeCompare(b.prefix))
        .map(({ prefix, description }) => (description === undefined ? `- ${prefix}` : `- ${prefix}: ${description}`))
    );
  }
  if (unprefixedCount > 0 && groups.length > 0) {
    lines.push(`Additional tools are also available; search for them by keyword with ${SEARCH_TOOL_NAME}.`);
  }
  return lines.join("\n");
}

export async function runCatalogTool(
  registry: ConnectionRegistry,
  tool: string,
  input: unknown,
  call: CatalogCall,
  deferred?: DeferredTools,
  subscriptions: readonly SubscriptionSource[] = [],
): Promise<unknown> {
  if (tool === SEARCH_TOOL_NAME) {
    const hasConnections = registry.getConnections().length > 0;
    const search = searchTool(registry, deferred?.tools ?? [], hasConnections,
      hasConnections || (deferred?.tools.length ?? 0) > 0, subscriptions);
    const problem = schemaProblem(search.inputSchema, input, "input");
    if (problem !== undefined) throw new Error(`Invalid input: ${problem}.`);
    return await search.execute?.(input);
  }
  if (tool !== CALL_TOOL_NAME) throw new Error(`No catalog tool is named "${tool}".`);

  const problem = schemaProblem(CALL_TOOL_INPUT_SCHEMA, input, "input");
  if (problem !== undefined) throw new Error(`Invalid input: ${problem}.`);
  const { name, input: args = {} } = input as { name: string; input?: Record<string, unknown> };
  const connections = registry.getConnections();

  if (deferred?.tools.some((own) => own.name === name)) return await deferred.call(name, args);

  const named = connections.find((connection) => connection.connectionName === name);
  if (named !== undefined) return await connect(registry, named);

  const owner = connections.find((connection) => name.startsWith(connectionToolName(connection.connectionName, "")));
  if (owner === undefined) {
    const suggestions = closestNames(name, [
      ...connections.map(({ connectionName, description }) => ({ description, name: connectionName })),
      ...(deferred?.tools ?? []).map((own) => ({ description: own.description, name: own.name })),
    ]);
    const hint = suggestions.length > 0 ? ` Closest tools: ${suggestions.join(", ")}.` : ` Find tools with ${SEARCH_TOOL_NAME}.`;
    throw new Error(`No tool named "${name}".${hint}`);
  }
  const toolName = name.slice(connectionToolName(owner.connectionName, "").length);
  return await callConnectionTool(registry, owner, toolName, args, call);
}

async function connect(registry: ConnectionRegistry, connection: ResolvedConnectionDefinition): Promise<string> {
  const session = await completeConnectionSignIn(registry, connection);
  const listing = await listConnectionTools(connection, session, { refresh: true });
  if ("failure" in listing) throw new Error(listing.failure);
  if ("authorization" in listing) return session.auth.handleError(listing.error, listing.authorization);
  const displayName = displayProperName(connection.connectionName);
  const search = `${SEARCH_TOOL_NAME}({ query: "${connection.connectionName}__" })`;
  return session.scoped !== undefined && session.auth.isJustAuthorized(session.scoped)
    ? `Signed in to ${displayName}. Find the ${displayName} tools with ${search}.`
    : `The ${displayName} tools are available. Find them with ${search}.`;
}

async function callConnectionTool(
  registry: ConnectionRegistry,
  connection: ResolvedConnectionDefinition,
  toolName: string,
  input: Record<string, unknown>,
  call: CatalogCall
): Promise<unknown> {
  const session = await completeConnectionSignIn(registry, connection);
  const { auth, client, scoped } = session;
  let tool: ConnectionToolMetadata | undefined;
  for (let attempt = 0; ; attempt += 1) {
    const listing = await listConnectionTools(connection, session, {
      refresh: call.refreshMetadata === true || (attempt > 0 && client.toolMetadataFromCache === true),
    });
    const fromCache = client.toolMetadataFromCache === true;
    if ("failure" in listing) throw new Error(listing.failure);
    if ("authorization" in listing) return auth.handleError(listing.error, listing.authorization);

    tool = listing.tools.find((entry) => entry.name === toolName);
    if (tool === undefined) {
      if (attempt === 0 && fromCache) continue;
      throw new Error(unknownToolMessage(connection, toolName, listing.tools));
    }
    const problem = schemaProblem(tool.inputSchema, input, "input");
    if (problem === undefined) break;
    if (attempt === 0 && fromCache) continue;
    throw new Error(`Invalid input: ${problem}. Signature: ${connectionToolSignature(connection, tool)}`);
  }
  if (connection.approval && !call.checkOperation) throw new Error("Connection approval is required.");
  const inspection = call.checkOperation?.(connection, tool);
  if (inspection !== undefined) return inspection;

  let raw: unknown;
  try {
    raw = await executeWithDeadline(connection.connectionName, client, tool.name, input, call);
  } catch (error) {
    if (isConnectionAuthorizationRequiredError(error)) return auth.handleError(error, scoped);
    throw error;
  }
  const result = toConnectionToolResult("mcp", tool, raw);
  if (!result.ok) throw new Error(result.error);
  return flattenToolModelOutput(connectionToolModelOutput(result.value));
}

async function executeWithDeadline(
  connectionName: string,
  client: ConnectionClient,
  toolName: string,
  input: unknown,
  call: CatalogCall
): Promise<unknown> {
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(), CALL_TIMEOUT_MS);
  try {
    return await client.executeTool(toolName, input, {
      abortSignal: AbortSignal.any([call.abortSignal, deadline.signal]),
      callId: call.callId,
    });
  } catch (error) {
    if (!deadline.signal.aborted || call.abortSignal.aborted) throw error;
    throw new Error(
      `"${connectionName}" did not answer ${toolName} within ${CALL_TIMEOUT_MS / 60_000} minutes. It may still have run, so check before you retry.`,
      { cause: error }
    );
  } finally {
    clearTimeout(timer);
  }
}

function unknownToolMessage(
  connection: ResolvedConnectionDefinition,
  toolName: string,
  tools: readonly ConnectionToolMetadata[]
): string {
  const { connectionName } = connection;
  const suggestions = closestNames(toolName, tools).map((name) => connectionToolName(connectionName, name));
  const hint =
    suggestions.length > 0
      ? ` Closest tools: ${suggestions.join(", ")}.`
      : ` Find its tools with ${SEARCH_TOOL_NAME}({ query: "${connectionName}__" }).`;
  return `Connection "${connectionName}" has no tool named "${toolName}".${hint}`;
}
