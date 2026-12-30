import { randomUUID } from "node:crypto";
import {
  type Client,
  WithStartWorkflowOperation,
  WorkflowNotFoundError,
  type WorkflowUpdateHandle,
} from "@temporalio/client";
import type { Workflow } from "@temporalio/common";
import { WorkflowStreamClient } from "@temporalio/workflow-streams/client";
import { assertJsonBudget } from "../dynamic-step.js";
import { isBudgetInteraction } from "../interactions.js";
import { sessionWorkflowId } from "../client.js";
import { readSessionStream } from "../session-stream.js";
import type { AgentRegistry, LoadedAgent } from "../loader.js";
import { createLogger } from "../sandbox/shims/logging.js";
import { emitToSubscriptionRoute } from "../subscriptions/client.js";
import { checkEventInput, closestEventsHint, readEventCatalog } from "../subscriptions/events.js";
import {
  ANSWER_UPDATE,
  type AnswerInput,
  DEFAULT_TASK_QUEUE,
  EVENTS_TOPIC,
  MODEL_TOPIC,
  MESSAGE_UPDATE,
  type MessageInput,
  OPEN_QUESTION_QUERY,
  SESSION_WORKFLOW,
  type SessionInput,
  type SessionSchedule,
  type TurnOutcome,
} from "../types.js";
import { EVE_SESSION_ROUTE_PATH } from "../vendor/eve/protocol/routes.js";
import { localDev, placeholderAuth, vercelOidc } from "../vendor/eve/public/channels/auth.js";
import type { Delivery } from "../vendor/eve/shared/delivery.js";
import type { Answer } from "../vendor/eve/shared/input.js";
import type { JsonObject } from "../vendor/eve/shared/json.js";
import { MAX_MESSAGE_PARTS, type MessageContent } from "../vendor/eve/shared/message-content.js";
import { InvalidSessionHistoryError } from "../vendor/eve/shared/session-history.js";
import { validateSessionHistory } from "../vendor/eve/internal/session-history.js";
import { sessionEvents } from "./deliver.js";
import { matchPath, scoped } from "./routing.js";
import { eveChannel } from "./eve.js";
import { messageParts, type SessionHost, sessionOperations, withSessionHost } from "./session.js";
import {
  type AgentDescription,
  attachRouteSessionCreator,
  type ChannelDefinition,
  type ChannelFrom,
  type ChannelOccurrence,
  type ChannelSendOptions,
  type ChannelHandoffOptions,
  type ChannelTo,
  channelDefinition,
  type RouteDefinition,
  type RouteHandlerArgs,
  SessionNotActiveError,
} from "./shims/channel.js";

const log = createLogger("channels");

export const EVE_CHANNEL = "eve";

const DEFAULT_EVE_CHANNEL = channelDefinition(
  eveChannel({ auth: [vercelOidc(), localDev(), placeholderAuth()] })
) as ChannelDefinition<any, any>;

export interface ChannelHandlerOptions {
  registry: AgentRegistry;
  client: Client;
  taskQueue?: string;
  /** Only this agent receives the default HTTP channel in development because its routes have fixed paths. */
  devAgent?: string;
}

const servesSessions = (definition: ChannelDefinition<any, any>): boolean =>
  definition.routes.some((route) => route.method === "POST" && route.path === EVE_SESSION_ROUTE_PATH);

export interface ChannelHandler {
  (request: Request, info?: { ip?: string | null }): Promise<Response | undefined>;
  /** Resolves when the work that the routes started in the background has ended. */
  settled(): Promise<void>;
  routes(): string[];
  emit(input: {
    agent: string;
    channel: string;
    event: string;
    input: JsonObject;
    occurrence: ChannelOccurrence;
  }): Promise<boolean>;
  /**
   * Starts or continues a conversation from your side, through the channel's
   * `receive`. For a Chat SDK channel, `target` names the thread: `{ thread }`,
   * or `{ threadId, adapterName }`.
   */
  receive(
    input: ChannelSendOptions & {
      agent: string;
      channel: string;
      message: MessageContent;
      target: Readonly<Record<string, unknown>>;
    }
  ): Promise<Delivery>;
}

function delivery(
  client: Client,
  sessionId: string,
  deliveryId: string,
  update: WorkflowUpdateHandle<TurnOutcome>,
  turn: { offset: number; begins?: string[] }
): Delivery {
  return {
    sessionId,
    deliveryId,
    stream() {
      const items = readSessionStream(client, sessionId, [EVENTS_TOPIC, MODEL_TOPIC], turn.offset, undefined, update.workflowRunId);
      const events = sessionEvents(
        { sessionId, turnId: deliveryId, channel: { name: "", offset: turn.offset }, ...(turn.begins && { begins: turn.begins }) },
        items
      );
      return events as never;
    },
    async result() {
      const outcome = await update.result();
      return {
        deliveryId,
        sessionId,
        sessionEnded: outcome.type === "error" && outcome.error !== undefined,
        reply: outcome.type === "reply" ? outcome.text : undefined,
        data: outcome.type === "reply" ? outcome.data : undefined,
        interactions: [],
        ...(outcome.type === "error"
          ? { outcome: "failed", status: "failed", error: outcome.error ?? { code: outcome.code ?? "TURN_FAILED", message: outcome.message } }
          : outcome.type === "cancelled"
            ? { outcome: "cancelled", status: "cancelled" }
            : { outcome: "completed", status: outcome.type === "reply" ? "completed" : "waiting" }),
      } as never;
    },
  };
}

function registeredChannel(
  agent: LoadedAgent,
  reference: unknown
): [name: string, channel: ChannelDefinition<any, any>] {
  const definition = channelDefinition(reference);
  const channels = [...agent.channels];
  let found = definition === undefined ? undefined : channels.find(([, candidate]) => candidate === definition);
  if (found === undefined && definition?.routes.length) {
    const fingerprint = (channel: ChannelDefinition<any, any>) =>
      channel.routes.map(({ method, path }) => `${method.toUpperCase()} ${path}`).sort().join("\n");
    const key = fingerprint(definition);
    const matches = channels.filter(([, candidate]) => fingerprint(candidate) === key);
    if (matches.length > 1) throw new Error("ctx.to(): the channel matches multiple registered channels by route shape.");
    found = matches[0];
  }
  if (found === undefined) {
    throw new Error(
      "ctx.to(): the channel passed as the first argument is not registered in this agent's channels/. Import the default export of channels/<name>.ts and pass that value."
    );
  }
  return found;
}

export function receivingChannel(
  agent: LoadedAgent,
  reference: unknown,
): [name: string, channel: ChannelDefinition<any, any> & { receive: NonNullable<ChannelDefinition<any, any>["receive"]> }] {
  const [name, channel] = registeredChannel(agent, reference);
  requireReceive(name, channel);
  return [name, channel];
}

function requireReceive(
  name: string,
  channel: ChannelDefinition<any, any>,
): asserts channel is ReturnType<typeof receivingChannel>[1] {
  if (channel.receive === undefined) {
    throw new Error(`ctx.to(): channel "${name}" does not implement receive(). Declare a receive hook to accept cross-channel sessions.`);
  }
}

type ChannelHost = { registry: AgentRegistry; client: Client; taskQueue: string };

export function channelTo(host: ChannelHost, agent: LoadedAgent): ChannelTo {
  return (channel, target) => {
    const [name, receiver] = registeredChannel(agent, channel);
    return {
      async send(message, { auth, context, history, idempotencyKey, metadata, outputSchema, title, turnPolicy }) {
        if (idempotencyKey !== undefined && (typeof idempotencyKey !== "string" || !idempotencyKey || idempotencyKey.length > 256)) {
          throw new Error("idempotencyKey must be a nonempty string of at most 256 characters.");
        }
        if (typeof message !== "string" && (!Array.isArray(message) || message.length > MAX_MESSAGE_PARTS)) {
          throw new Error(`Channel messages must be text or up to ${MAX_MESSAGE_PARTS} parts.`);
        }
        requireReceive(name, receiver);
        const from = channelFrom(host, agent.manifest.name, name, undefined, { turnPolicy });
        const delivery = await receiver.receive({
          message, target: target as Readonly<Record<string, unknown>>, auth,
          ...(context !== undefined && { context }),
          ...(history !== undefined && { history }),
          ...(idempotencyKey !== undefined && { idempotencyKey }),
          ...(metadata !== undefined && { metadata }),
          ...(outputSchema !== undefined && { outputSchema }),
          ...(title !== undefined && { title }),
          ...(turnPolicy !== undefined && { turnPolicy }),
        }, { from });
        return delivery as never;
      },
    };
  };
}

export function channelFrom(
  host: ChannelHost,
  agent: string,
  channel: string,
  schedule?: SessionSchedule,
  handoff?: Pick<ChannelHandoffOptions, "turnPolicy">,
): ChannelFrom<any> {
  const { registry, client, taskQueue } = host;
  return (address) => {
    const sessionId = `${channel}:${address}`;
    const workflowId = sessionWorkflowId({ agent, session: sessionId });
    return {
      async activeTurn() {
        const session = sessionOperations({ client, taskQueue, agent, channel }).attachSession(sessionId);
        return (await session.active()) ? session.getTurnState() : undefined;
      },
      async send(message, sent = {}) {
        const policy = sent.turnPolicy ?? handoff?.turnPolicy ?? registry.get(agent).channels.get(channel)?.turnPolicy;
        const mode = typeof policy === "object" ? policy.mode : policy;
        const matchCaller = handoff !== undefined && mode !== "queue" &&
          !(typeof policy === "object" && policy.mode === "steer" && policy.principal === "retain");
        const history = validateSessionHistory(sent.history);
        if (history?.some((entry) => entry.text === undefined)) {
          throw new InvalidSessionHistoryError("teve session history supports plain text entries only.");
        }
        const input: MessageInput = {
          id: sent.idempotencyKey ?? randomUUID(),
          ...messageParts(message, { agent, channel }),
          channel: { name: channel, state: sent.state, auth: sent.auth ?? null },
          ...(sent.context !== undefined && { context: sent.context }),
          ...(sent.ephemeralContext !== undefined && { ephemeralContext: sent.ephemeralContext }),
          ...(mode !== undefined && { turnPolicy: mode }),
          ...(matchCaller && { matchSteeringCaller: true }),
          ...(sent.metadata !== undefined && { metadata: sent.metadata }),
          ...(schedule !== undefined && { schedule }),
          ...(history !== undefined && history.length > 0 && { history }),
          ...(sent.outputSchema !== undefined && { outputSchema: sent.outputSchema }),
        };
        if (handoff !== undefined) assertJsonBudget(input, 1024 * 1024, "Channel handoff payload");
        const update = await client.workflow.startUpdateWithStart<Workflow, TurnOutcome, [MessageInput]>(
          MESSAGE_UPDATE,
          {
            args: [input],
            updateId: input.id,
            waitForStage: "ACCEPTED",
            startWorkflowOperation: new WithStartWorkflowOperation(SESSION_WORKFLOW, {
              workflowId,
              taskQueue,
              args: [{ agent } satisfies SessionInput],
              workflowIdConflictPolicy: "USE_EXISTING",
              ...(sent.title !== undefined && { staticSummary: sent.title }),
            }),
          }
        );
        return delivery(client, workflowId, input.id, update, { offset: 0, begins: [input.id] });
      },
      async respond(answers, responded) {
        const [answer] = answers as readonly Answer[];
        if (answer === undefined) throw new Error("respond() requires at least one answer.");
        const handle = client.workflow.getHandle(workflowId);
        const budget = isBudgetInteraction(answer.interactionId);
        if (!budget) {
          const open = await handle.query<string | null>(OPEN_QUESTION_QUERY).catch((error: unknown) => {
            if (error instanceof WorkflowNotFoundError) return null;
            throw error;
          });
          if (open !== answer.interactionId) {
            throw new SessionNotActiveError("The session does not wait for an answer to this question.");
          }
        }
        const input: AnswerInput = {
          callId: answer.interactionId,
          answer: budget && answer.text !== undefined ? "" : (answer.optionId ?? answer.text ?? ""),
          channel: { name: channel, state: responded.state, auth: responded.auth },
        };
        const offset = await WorkflowStreamClient.create(client, workflowId).getOffset();
        const update = await handle.startUpdate<TurnOutcome, [AnswerInput]>(ANSWER_UPDATE, {
          args: [input],
          waitForStage: "ACCEPTED",
        });
        return delivery(client, workflowId, answer.interactionId, update, { offset });
      },
    };
  };
}

/** Returns an HTTP request handler for the project's channels and their outbound delivery API. */
export function createChannelHandler(options: ChannelHandlerOptions): ChannelHandler {
  const { registry, client } = options;
  const taskQueue = options.taskQueue ?? DEFAULT_TASK_QUEUE;
  const pending = new Set<Promise<unknown>>();

  const channelsOf = (agent: string): Map<string, ChannelDefinition<any, any>> => {
    const channels = registry.channelsFor(agent);
    if (options.devAgent === undefined) return channels;
    if (agent !== options.devAgent) return new Map([...channels].filter(([, definition]) => !servesSessions(definition)));
    if ([...channels.values()].some(servesSessions)) return channels;
    return new Map([[EVE_CHANNEL, DEFAULT_EVE_CHANNEL], ...channels]);
  };

  const describe = async (agent: string): Promise<AgentDescription> => {
    const { manifest, skills } = registry.get(agent);
    return {
      name: manifest.name,
      tools: manifest.tools.map((tool) => ({
        name: tool.name,
        description: tool.description,
        inputSchema: tool.inputSchema as AgentDescription["tools"][number]["inputSchema"],
        approval: false,
      })),
      skills: skills
        .map(({ name, description }) => ({ name, description }))
        .toSorted((a, b) => a.name.localeCompare(b.name)),
    };
  };

  const from = (agent: string, channel: string) => channelFrom({ registry, client, taskQueue }, agent, channel);

  const emit: ChannelHandler["emit"] = async ({ agent, channel, event, input, occurrence }) => {
    const subscriptions = channelsOf(agent).get(channel)?.experimental?.subscriptions;
    if (subscriptions === undefined) throw new Error(`Channel "${channel}" of agent "${agent}" does not declare subscriptions.`);
    const catalog = await readEventCatalog(subscriptions.catalog);
    const definition = catalog.find(({ name }) => name === event);
    if (definition === undefined) {
      throw new Error(`Channel "${channel}" does not declare event "${event}".${closestEventsHint(event, catalog)}`);
    }
    return emitToSubscriptionRoute(client, {
      agent, channelName: channel, event, input: await checkEventInput(definition, input), occurrence,
    });
  };

  const find = (method: string, pathname: string) => {
    for (const agent of registry.names()) {
      for (const [channel, definition] of channelsOf(agent)) {
        for (const route of definition.routes as readonly RouteDefinition<any>[]) {
          const params = route.method === method ? matchPath(route.path, pathname) : undefined;
          if (params !== undefined) return { agent, channel, route, params };
        }
      }
    }
    return undefined;
  };

  const handler = async (request: Request, info?: { ip?: string | null }) => {
    const found = find(request.method, new URL(request.url).pathname);
    if (found === undefined) return undefined;
    let checkedAgent: ReturnType<AgentRegistry["get"]> | undefined;
    const loaded = () => checkedAgent ??= registry.get(found.agent);
    const host: SessionHost = {
      client, agent: found.agent, channel: found.channel, taskQueue,
      get allowClientTools() { return loaded().manifest.allowClientTools; },
      get claudeCode() { return loaded().manifest.harness === "claude-code"; },
      get runtimeInteractions() {
        const { manifest, hasDynamicTools } = loaded();
        return !!manifest.sessionUsage || hasDynamicTools === true || manifest.tasks !== undefined || manifest.dynamicDefinitions !== undefined;
      },
      get protectedInteractions() {
        const agent = loaded().manifest;
        return agent.approval === true || agent.tools.some((tool) => tool.approval || tool.clientOutputSchema !== undefined);
      },
    };
    const sessions = sessionOperations(host);
    const args: RouteHandlerArgs<any> = attachRouteSessionCreator(
      {
        from: from(found.agent, found.channel),
        to: (channel, target) => channelTo({ registry, client, taskQueue }, loaded())(channel, target),
        attachSession: sessions.attachSession,
        resolveSession: sessions.resolveSession,
        describe: () => describe(found.agent),
        params: found.params,
        requestIp: info?.ip ?? null,
        experimental: {
          subscriptions: {
            emit: (event, input, occurrence) => emit({ agent: found.agent, channel: found.channel, event, input, occurrence }),
          },
        },
        waitUntil(task) {
          const settled = task
            .catch((error: unknown) => log.error("work that a channel route started failed", { error }))
            .finally(() => pending.delete(settled));
          pending.add(settled);
        },
      },
      sessions.createSession
    );
    return scoped(host, await withSessionHost(host, () => found.route.handler(request, args)));
  };

  return Object.assign(handler, {
    emit,
    async settled() {
      while (pending.size > 0) await Promise.all([...pending]);
    },
    async receive({ agent, channel, message, target, ...sent }: Parameters<ChannelHandler["receive"]>[0]) {
      const definition = registry.get(agent).channels.get(channel);
      if (definition?.receive === undefined) {
        throw new Error(`Agent "${agent}" has no channel "${channel}" that can start a conversation.`);
      }
      return await definition.receive({ message, target, ...sent }, { from: from(agent, channel) });
    },
    routes: () =>
      registry.names().flatMap((agent) =>
        [...channelsOf(agent).values()].flatMap((definition) =>
          (definition.routes as readonly RouteDefinition<any>[]).map((route) => `${route.method} ${route.path}`)
        )
      ),
  });
}
