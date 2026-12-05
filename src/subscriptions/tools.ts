import { ApplicationFailure } from "@temporalio/activity";
import type { ChannelDefinition } from "../channels/shims/channel.js";
import type { ToolDefinition } from "../define.js";
import { schemaProblem } from "../json-schema.js";
import { subscriptionRouteIdentity } from "./client.js";
import { checkEventInput, closestEventsHint, readEventCatalog } from "./events.js";
import { encodeWatchId } from "./keys.js";
import {
  MAX_TTL_MS, MIN_TTL_MS, type PreparedSubscription, type PrepareSubscriptionInput,
  STOP_SUBSCRIPTION_TOOL_NAME, SUBSCRIBE_TOOL_NAME,
} from "./types.js";

export const subscriptionToolSource = (name: string) => `subscription:${name}`;

const subscribeSchema = {
  type: "object",
  properties: {
    source: { type: "string", minLength: 1 },
    event: { type: "string", minLength: 1 },
    input: { type: "object" },
    ttlMs: { type: "integer", minimum: MIN_TTL_MS, maximum: MAX_TTL_MS },
  },
  required: ["source", "event", "input", "ttlMs"],
  additionalProperties: false,
};

const stopSchema = {
  type: "object",
  properties: { id: { type: "string", minLength: 1 } },
  required: ["id"],
  additionalProperties: false,
};

function validate(value: unknown, schema: typeof subscribeSchema | typeof stopSchema): void {
  const problem = schemaProblem(schema, value, "input");
  if (problem !== undefined) throw ApplicationFailure.nonRetryable(`Invalid input: ${problem}.`);
}

function workflowOnly(): never {
  throw ApplicationFailure.nonRetryable("Subscription tools require a running session.");
}

export const subscriptionTools: readonly (readonly [string, ToolDefinition<unknown>])[] = [
  [SUBSCRIBE_TOOL_NAME, {
    description: "Subscribe to an event from a channel for a finite duration in milliseconds. Find the event and its input schema with teve__search.",
    inputSchema: subscribeSchema,
    execute: workflowOnly,
  }],
  [STOP_SUBSCRIPTION_TOOL_NAME, {
    description: "Stop a subscription using the ID returned by teve__subscribe.",
    inputSchema: stopSchema,
    execute: workflowOnly,
  }],
];

export async function prepareChannelSubscription(
  channels: ReadonlyMap<string, ChannelDefinition<any, any>>,
  { value, agent, sessionId, firstExecutionRunId, auth, operationId }: PrepareSubscriptionInput,
): Promise<PreparedSubscription> {
  if (typeof value === "object" && value !== null && "ttlMs" in value && value.ttlMs === null) {
    throw ApplicationFailure.nonRetryable("Indefinite subscriptions are not yet supported. Supply a finite ttlMs.");
  }
  validate(value, subscribeSchema);
  const { source, event, input, ttlMs } = value as { source: string; event: string; input: unknown; ttlMs: number };
  const subscriptions = channels.get(source)?.experimental?.subscriptions;
  if (subscriptions === undefined) {
    throw ApplicationFailure.nonRetryable(`Channel "${source}" does not offer subscriptions.`);
  }
  const catalog = await readEventCatalog(subscriptions.catalog);
  const definition = catalog.find(({ name }) => name === event);
  if (definition === undefined) {
    throw ApplicationFailure.nonRetryable(`Channel "${source}" has no event named "${event}".${closestEventsHint(event, catalog)}`);
  }

  let subscriptionInput = await checkEventInput(definition, input);
  const grant = await subscriptions.onSubscribe?.({
    auth, sessionId, subscription: { channelName: source, event, input: structuredClone(subscriptionInput) },
  });
  if (grant !== undefined) subscriptionInput = await checkEventInput(definition, grant.input);

  const route = { agent, channelName: source, event, input: subscriptionInput };
  const identity = subscriptionRouteIdentity(route, sessionId, firstExecutionRunId, auth);
  return { ...route, ...identity, ttlMs, watchId: encodeWatchId({ ...identity, generation: operationId }) };
}

export function parseSubscriptionStop(value: unknown): string {
  validate(value, stopSchema);
  return (value as { id: string }).id;
}
