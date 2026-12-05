// dispatchOccurrence adapts ScheduleDispatcher.triggerCollection in channel/schedule.ts
// and runtime/schedules/dispatch-occurrence.ts from vercel/eve@08034cde67d2.
// Copyright 2026 Vercel, Inc., Apache-2.0; see src/vendor/eve/LICENSE.
import { createHash, randomUUID } from "node:crypto";
import { type Client, WithStartWorkflowOperation } from "@temporalio/client";
import type { Workflow } from "@temporalio/common";
import { channelFrom } from "../channels/host.js";
import {
  type ChannelDefinition,
  type ChannelFrom,
  channelDefinition,
  type Delivery,
  type SessionAuthContext,
  type SessionSendOptions,
} from "../channels/shims/channel.js";
import { callerAuth } from "../connections/runtime.js";
import { sessionWorkflowId } from "../client.js";
import type { AgentRegistry, LoadedAgent } from "../loader.js";
import {
  AuthKey,
  ChannelInstrumentationKey,
  ContextContainer,
  ContinuationTokenKey,
  contextStorage,
  InitiatorAuthKey,
  OccurrenceIdKey,
  ScheduleIdKey,
  ScheduleInstanceKey,
  SessionIdKey,
  setSteeredBy,
} from "../sandbox/shims/context.js";
import {
  MESSAGE_UPDATE,
  type MessageInput,
  type ScheduleOccurrenceRef,
  SESSION_WORKFLOW,
  type SessionInput,
  type SessionSchedule,
  type TurnOutcome,
  type TurnRef,
} from "../types.js";
import { SCHEDULE_APP_AUTH } from "../vendor/eve/channel/schedule-auth.js";
import type {
  DynamicSchedulesDefinition,
  ScheduleEnvelope,
  ScheduleHandle,
  ScheduleOccurrenceIdentity,
  SchedulePrincipalReference,
} from "../vendor/eve/public/schedules/subscription.js";
import { parseSchedulePayload, validateSchedulePayload } from "../vendor/eve/runtime/schedules/payload.js";
import { scheduleDisplayName } from "../vendor/eve/runtime/schedules/record.js";
import { readScheduleCollectionSource } from "../vendor/eve/shared/schedule-collection-definition.js";
import type { MessageContent } from "../vendor/eve/shared/message-content.js";
import { createScheduleProviderContext, type ScheduleHost, ScheduleHostKey } from "./shims/eve.js";

export class PermanentScheduleError extends Error {
  override readonly name = "PermanentScheduleError";
}

export function setScheduleCaller(
  container: ContextContainer,
  call: {
    host: ScheduleHost;
    sessionId: string;
    turn: TurnRef | undefined;
    auth: SessionAuthContext | null;
    initiator: SessionAuthContext | null;
    steeredBy?: readonly SessionAuthContext[];
    steeredByUnidentified?: true;
  }
): void {
  const { host, sessionId, turn } = call;
  const auth = callerAuth(call.auth);
  container.set(ScheduleHostKey, host);
  container.set(AuthKey, auth);
  container.set(InitiatorAuthKey, call.initiator ?? auth);
  setSteeredBy(container, call.steeredBy, call.steeredByUnidentified);
  container.set(SessionIdKey, sessionId);
  if (turn?.channel !== undefined) {
    container.set(ChannelInstrumentationKey, { kind: `channel:${turn.channel}`, metadata: {} });
    // A channel's session is named after the channel and the conversation's address, such as the ID of a chat thread.
    // A session that a schedule started for itself is named after a hash, which is the address of no conversation.
    const prefix = `teve:${host.agent}:${turn.channel}:`;
    if (turn.schedule === undefined && sessionId.startsWith(prefix)) {
      container.set(ContinuationTokenKey, sessionId.slice(prefix.length));
    }
  }
  if (turn?.schedule !== undefined) {
    container.set(ScheduleIdKey, turn.schedule.definition);
    if (turn.schedule.instance !== undefined) container.set(ScheduleInstanceKey, turn.schedule.instance);
    if (turn.schedule.occurrenceId !== undefined) container.set(OccurrenceIdKey, turn.schedule.occurrenceId);
  }
}

export interface OccurrenceInput {
  collection: string;
  namespace: string;
  payload: unknown;
  occurrence: ScheduleOccurrenceRef;
}

export interface OccurrenceHost {
  host: ScheduleHost;
  agent: LoadedAgent;
  from(channel: string, schedule?: SessionSchedule): ChannelFrom<any>;
}

export function occurrenceHost(
  worker: { registry: AgentRegistry; client: Client; taskQueue: string },
  agent: string
): OccurrenceHost {
  const at: OccurrenceHost = {
    host: {
      client: worker.client,
      taskQueue: worker.taskQueue,
      agent,
      async deliver({ collection, namespace, delivery }) {
        const occurrence = { ...delivery.occurrence, collection };
        await dispatchOccurrence(at, { collection, namespace, payload: delivery.payload, occurrence });
      },
    },
    get agent() {
      return worker.registry.get(agent);
    },
    from: (channel, schedule) => channelFrom(worker, agent, channel, schedule),
  };
  return at;
}

async function scheduledSend(
  at: OccurrenceHost,
  send: {
    channel: unknown;
    target: unknown;
    message: MessageContent;
    auth: SessionAuthContext | null;
    options: SessionSendOptions | undefined;
    session: "new" | "thread";
    key: string | undefined;
    scheduleId: string;
    origin: SessionSchedule;
  }
): Promise<Delivery> {
  const { options, session } = send;
  if (session !== "new" && session !== "thread") {
    throw new Error(`send(): \`session\` must be "new" or "thread", not ${JSON.stringify(session)}.`);
  }
  const [name, receiver] = receivingChannel(at.agent, send.channel);
  const sent = {
    message: send.message,
    target: send.target as Readonly<Record<string, unknown>>,
    auth: send.auth,
    ...(send.key !== undefined && { idempotencyKey: send.key }),
    ...(options?.context !== undefined && { context: options.context }),
    ...(options?.history !== undefined && { history: options.history }),
    ...(options?.outputSchema !== undefined && { outputSchema: options.outputSchema }),
    ...(options?.title !== undefined && { title: options.title }),
  };
  if (session === "thread") {
    return await receiver.receive(
      { ...sent, ...(options?.turnPolicy !== undefined && { turnPolicy: options.turnPolicy }) },
      { from: at.from(name) }
    );
  }
  const key = send.key ?? randomUUID();
  const address = (own: string) =>
    `eve-scheduled-send:${createHash("sha256").update(JSON.stringify([send.scheduleId, own, key])).digest("hex")}`;
  return await receiver.receive(sent, { from: (own) => at.from(name, send.origin)(address(own)) });
}

export async function dispatchOccurrence(at: OccurrenceHost, input: OccurrenceInput): Promise<string[]> {
  const { host, agent } = at;
  const definition = agent.schedules.get(input.collection)?.definition;
  if (definition === undefined) {
    throw new PermanentScheduleError(`Schedule collection "${input.collection}" is not deployed by this agent.`);
  }
  // A payload names the folder that defines its schedules. A registry can serve that folder under another
  // name, and `host.agent` is then that name.
  const application = readScheduleCollectionSource(definition)?.application ?? host.agent;
  const envelope = storedEnvelope(input.payload, { application, collection: input.collection });
  const occurrence: ScheduleOccurrenceIdentity = {
    ...input.occurrence,
    displayName: scheduleDisplayName(input.occurrence.name),
  };

  const container = new ContextContainer();
  container.set(ScheduleHostKey, host);
  container.set(ScheduleIdKey, input.collection);
  container.set(OccurrenceIdKey, occurrence.executionId);
  container.set(ScheduleInstanceKey, occurrence.name);
  return await contextStorage.run(container, async () => {
    const providerContext = () =>
      createScheduleProviderContext({
        abortSignal: new AbortController().signal,
        application: host.agent,
        collection: input.collection,
        namespace: input.namespace,
        operationId: randomUUID(),
        scope: envelope.scope,
      });
    const schedule: ScheduleHandle = {
      async disable() {
        await definition.provider.disable(providerContext(), occurrence.name);
      },
      async delete() {
        await definition.provider.delete(providerContext(), occurrence.name);
      },
    };
    const payload =
      definition.preparePayload === undefined
        ? await validateSchedulePayload(definition.inputSchema, envelope.payload).catch((error: unknown) => {
            throw new PermanentScheduleError(error instanceof Error ? error.message : String(error));
          })
        : envelope.payload;
    const auth = resolveCreatorAuth(
      await definition.auth({ principal: envelope.principal, payload, occurrence, schedule }),
      envelope.principal
    );
    container.set(AuthKey, auth);
    container.set(InitiatorAuthKey, auth);

    const origin: SessionSchedule = {
      definition: input.collection,
      instance: occurrence.name,
      occurrenceId: occurrence.executionId,
    };
    // Without a key from `run`, the occurrence, the message, and how often `run` sent it to the target are the key.
    // A second attempt of the occurrence then sends each message with the key of the first.
    const repeats = new Map<unknown, Map<string, number>>();
    const occurrenceKey = (channel: unknown, target: unknown, message: MessageContent): string => {
      const digest = messageDigest(message);
      const sent = repeats.get(channel) ?? new Map<string, number>();
      repeats.set(channel, sent);
      const slot = JSON.stringify([target, digest]);
      const repeat = sent.get(slot) ?? 0;
      sent.set(slot, repeat + 1);
      return `eve-occurrence:${createHash("sha256").update(JSON.stringify([occurrence.executionId, digest, repeat])).digest("hex")}`;
    };

    const sessions: Delivery[] = [];
    const waitUntilTasks: Promise<unknown>[] = [];
    await definition.run({
      payload,
      occurrence,
      auth,
      schedule,
      to: (channel, target) => ({
        async send(message, options) {
          const session = options?.session ?? "new";
          const delivery = await scheduledSend(at, {
            channel,
            target,
            message,
            auth,
            options: session === "thread" ? { ...options, turnPolicy: "queue" } : options,
            session,
            key: options?.idempotencyKey ?? occurrenceKey(channel, target, message),
            scheduleId: occurrence.scheduleId,
            origin,
          });
          sessions.push(delivery);
          return delivery;
        },
      }),
      waitUntil(task) {
        waitUntilTasks.push(task);
      },
    });
    await Promise.all(waitUntilTasks);

    const sessionIds = sessions.map((session) => session.sessionId);
    await definition.events?.["occurrence.dispatched"]?.({
      ...eventOf(input.collection, occurrence),
      sessionIds,
      schedule: envelope,
      type: "occurrence.dispatched",
    });
    return sessionIds;
  });
}

export interface FixedScheduleRun {
  schedule: string;
  executionId: string;
  scheduledAt: string;
}

/**
 * Adapted from ScheduleDispatcher.trigger in channel/schedule.ts in vercel/eve@08034cde67d2.
 * Copyright 2026 Vercel, Inc., Apache-2.0; see src/vendor/eve/LICENSE.
 */
export async function dispatchFixedSchedule(at: OccurrenceHost, run: FixedScheduleRun): Promise<string[]> {
  const { host } = at;
  const definition = at.agent.fixedSchedules.get(run.schedule);
  if (definition === undefined) {
    throw new PermanentScheduleError(`Agent "${host.agent}" has no schedule "${run.schedule}".`);
  }
  const origin: SessionSchedule = { definition: run.schedule, occurrenceId: run.executionId };

  if (definition.content !== undefined) {
    const workflowId = sessionWorkflowId({ agent: host.agent, session: `schedule:${run.schedule}:${run.scheduledAt}` });
    const message: MessageInput = { id: run.executionId, text: definition.content, auth: SCHEDULE_APP_AUTH, schedule: origin };
    await host.client.workflow.startUpdateWithStart<Workflow, TurnOutcome, [MessageInput]>(MESSAGE_UPDATE, {
      args: [message],
      updateId: message.id,
      waitForStage: "ACCEPTED",
      startWorkflowOperation: new WithStartWorkflowOperation(SESSION_WORKFLOW, {
        workflowId,
        taskQueue: host.taskQueue,
        args: [{ agent: host.agent } satisfies SessionInput],
        workflowIdConflictPolicy: "USE_EXISTING",
        staticSummary: `Schedule ${run.schedule}`,
      }),
    });
    return [workflowId];
  }

  const container = new ContextContainer();
  container.set(ScheduleHostKey, host);
  container.set(ScheduleIdKey, run.schedule);
  container.set(OccurrenceIdKey, run.executionId);
  container.set(AuthKey, SCHEDULE_APP_AUTH);
  container.set(InitiatorAuthKey, SCHEDULE_APP_AUTH);
  return await contextStorage.run(container, async () => {
    const sessions: Delivery[] = [];
    const waitUntilTasks: Promise<unknown>[] = [];
    await definition.run?.({
      appAuth: SCHEDULE_APP_AUTH,
      to: (channel, target) => ({
        async send(message, options) {
          const delivery = await scheduledSend(at, {
            channel,
            target,
            message,
            auth: options.auth,
            options,
            session: options.session ?? "thread",
            key: options.idempotencyKey,
            scheduleId: `${host.agent}:${run.schedule}`,
            origin,
          });
          sessions.push(delivery);
          return delivery;
        },
      }),
      waitUntil(task) {
        waitUntilTasks.push(task);
      },
    });
    await Promise.all(waitUntilTasks);
    return sessions.map((session) => session.sessionId);
  });
}

export async function reportOccurrenceFailure(
  agent: LoadedAgent,
  input: Pick<OccurrenceInput, "collection" | "occurrence" | "payload"> & { reason: string }
): Promise<void> {
  const handler = agent.schedules.get(input.collection)?.definition.events?.["occurrence.failed"];
  if (handler === undefined) return;
  let envelope: ScheduleEnvelope | undefined;
  try {
    envelope = parseSchedulePayload<unknown>(input.payload).envelope;
  } catch {
  }
  const occurrence = { ...input.occurrence, displayName: scheduleDisplayName(input.occurrence.name) };
  await handler({
    ...eventOf(input.collection, occurrence),
    reason: input.reason,
    ...(envelope !== undefined && { schedule: envelope }),
    type: "occurrence.failed",
  });
}

const eventOf = (collection: string, occurrence: ScheduleOccurrenceIdentity) => ({
  collection,
  executionId: occurrence.executionId,
  name: occurrence.name,
  occurrence,
  scheduledAt: occurrence.scheduledAt,
  scheduleId: occurrence.scheduleId,
});

function storedEnvelope(payload: unknown, expected: { application: string; collection: string }): ScheduleEnvelope {
  try {
    return parseSchedulePayload<unknown>(payload, expected).envelope;
  } catch (error) {
    throw new PermanentScheduleError(error instanceof Error ? error.message : String(error));
  }
}

function receivingChannel(
  agent: LoadedAgent,
  reference: unknown
): [name: string, channel: ChannelDefinition<any, any> & { receive: NonNullable<ChannelDefinition<any, any>["receive"]> }] {
  const definition = channelDefinition(reference);
  const found = definition === undefined ? undefined : [...agent.channels].find(([, candidate]) => candidate === definition);
  if (found === undefined) {
    throw new Error(
      "to(): the channel passed as the first argument is not one of this agent's channels. Import the default export of channels/<name>.ts and pass that value."
    );
  }
  const [name, channel] = found;
  if (channel.receive === undefined) {
    throw new Error(`to(): channel "${name}" does not implement receive(), so a schedule cannot start a session on it.`);
  }
  return [name, channel as ReturnType<typeof receivingChannel>[1]];
}

// The two functions below are copied from channel/schedule.ts in vercel/eve@08034cde67d2, with teve's error class.

function messageDigest(message: MessageContent): string {
  const hash = createHash("sha256");
  const field = (value: string | Uint8Array) => {
    hash.update(`${typeof value === "string" ? Buffer.byteLength(value) : value.byteLength}:`);
    hash.update(value);
  };
  for (const part of typeof message === "string" ? [{ type: "text", text: message } as const] : message) {
    field(part.type);
    if (part.type === "text") {
      field(part.text);
      continue;
    }
    field(part.mediaType);
    field(part.filename ?? "");
    const { data } = part;
    if (typeof data === "string") {
      field("encoded");
      field(data);
    } else if (data instanceof URL) {
      field("url");
      field(data.href);
    } else {
      field("bytes");
      field(data instanceof ArrayBuffer ? new Uint8Array(data) : data);
    }
  }
  return hash.digest("hex");
}

function resolveCreatorAuth(
  resolved: Awaited<ReturnType<DynamicSchedulesDefinition["auth"]>>,
  principal: SchedulePrincipalReference
): SessionAuthContext {
  if (resolved === null) {
    throw new PermanentScheduleError(
      'Scheduled execution is no longer authorized: "auth" returned null for the schedule creator.'
    );
  }
  if (typeof resolved === "object" && "principalId" in resolved) {
    if (
      resolved.principalId !== principal.principalId ||
      resolved.principalType !== principal.type ||
      resolved.authenticator !== principal.authenticator ||
      resolved.issuer !== principal.issuer ||
      resolved.subject !== principal.subject
    ) {
      throw new PermanentScheduleError("Scheduled execution auth must resolve the schedule creator.");
    }
    return resolved;
  }
  const attributes = (resolved as { readonly attributes?: unknown } | undefined)?.attributes;
  if (typeof attributes !== "object" || attributes === null) {
    throw new PermanentScheduleError(
      'Scheduled execution "auth" must return { attributes }, a SessionAuthContext for the schedule creator, or null.'
    );
  }
  return {
    attributes: attributes as SessionAuthContext["attributes"],
    authenticator: principal.authenticator,
    principalId: principal.principalId,
    principalType: principal.type,
    ...(principal.issuer !== undefined && { issuer: principal.issuer }),
    ...(principal.subject !== undefined && { subject: principal.subject }),
  };
}
