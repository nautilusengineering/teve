import { createHash, randomUUID } from "node:crypto";
import { type Client, WithStartWorkflowOperation, WorkflowExecutionAlreadyStartedError, WorkflowNotFoundError, WorkflowUpdateFailedError } from "@temporalio/client";
import { ApplicationFailure, type Workflow } from "@temporalio/common";
import { emitData, endSession, getTurnState, respond, sessionWorkflowId } from "../client.js";
import { identified, usesRespondUpdate } from "../interactions.js";
import { channelFileUrl } from "../file-ref.js";
import { ownerScopeKey } from "../subscriptions/identity.js";
import {
  ANSWER_UPDATE,
  type AnswerInput,
  CANCEL_UPDATE,
  type CancelInput,
  type CancelResult,
  CLEAR_UPDATE,
  type ClearInput,
  COMPACT_UPDATE,
  type CompactInput,
  type FileRef,
  MESSAGE_UPDATE,
  type MessageInput,
  OPEN_QUESTION_QUERY,
  REPLY_UPDATE,
  type ReplyInput,
  SESSION_WORKFLOW,
  type SessionInput,
  type TurnOutcome,
} from "../types.js";
import { contextScopeValue, withContextScopeValue } from "../sandbox/shims/context.js";
import { buildInvocationAttributes } from "../vendor/eve/execution/invocation/metadata.js";
import type { MessageContent } from "../vendor/eve/shared/message-content.js";
import { textOf } from "./deliver.js";
import type { ForwardedSessionPrincipal } from "./forwarded-principal.js";
import { answerDeliveryId } from "./session-lines.js";
import {
  type AttachSessionFn,
  type ChannelResolveSession,
  type RouteSessionCreator,
  type Session,
  type SessionAuthContext,
  SessionNotActiveError,
} from "./shims/channel.js";

export interface SessionHost {
  client: Client;
  agent: string;
  channel: string;
  taskQueue: string;
  allowClientTools?: boolean;
  claudeCode?: boolean;
  protectedInteractions?: boolean;
  runtimeInteractions?: boolean;
  beforeSessionStart?: (sessionId: string, forwardedPrincipal?: ForwardedSessionPrincipal) => Promise<void>;
  canAccessSession?: (sessionId: string, caller: SessionAuthContext) => Promise<boolean>;
  canReuseSession?: (sessionId: string) => Promise<boolean>;
}

// Share the route's async context between the compiled package and modules loaded directly from source.
const SESSION_HOST = Symbol.for("teve.session-host-storage");

export const withSessionHost = <T>(host: SessionHost, route: () => T): T =>
  withContextScopeValue(SESSION_HOST, host, route);

export function currentSessionHost(): SessionHost {
  const host = contextScopeValue<SessionHost>(SESSION_HOST);
  if (host === undefined) throw new Error("This function works only inside a route that teve's channel handler runs.");
  return host;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const OPERATION_TOKEN = /^eve:create:v[12]:([A-Za-z0-9_-]{32}):/;
const OPERATION_SESSION = /^op-([A-Za-z0-9_-]{32})\.[A-Za-z0-9_-]{32}$/;
const nameDigest = (token: string) => createHash("sha256").update(token, "utf8").digest("base64url").slice(0, 32);
const operationOwner = (caller: SessionAuthContext) => nameDigest(ownerScopeKey(caller));

export const operationSessionToken = (
  caller: SessionAuthContext, operationId: string, forwarded?: readonly SessionAuthContext[], durable = false,
): string => {
  const owner = operationOwner(caller);
  if (forwarded === undefined && !durable) return `eve:create:v1:${owner}:${operationId}`;
  return `eve:create:v2:${owner}:${JSON.stringify([durable, forwarded?.map(ownerScopeKey), operationId])}`;
};

export const operationDeliveryId = (sessionId: string): string => `delivery_${sessionId}`;

export function isChannelSessionId(host: Pick<SessionHost, "channel">, sessionId: string): boolean {
  if (!sessionId.startsWith(`${host.channel}-`)) return false;
  const id = sessionId.slice(host.channel.length + 1);
  return UUID.test(id) || OPERATION_SESSION.test(id);
}

/** Restrict a caller-supplied session ID to this channel before attaching a workflow handle. */
export function isOwnSession(host: Pick<SessionHost, "channel">, sessionId: string, caller: SessionAuthContext): boolean {
  if (!isChannelSessionId(host, sessionId)) return false;
  const owner = OPERATION_SESSION.exec(sessionId.slice(host.channel.length + 1))?.[1];
  return owner === undefined || (identified(caller) && owner === operationOwner(caller));
}

const FORWARDED_SESSION_MEMBERS = "teve.forwarded-session-members";

type ForwardedSessionMembers = { transport: string; users: string[] };

export function forwardedMemberKey(auth: SessionAuthContext): string {
  const { "eve:forwarded-by": _provenance, ...attributes } = auth.attributes;
  return operationOwner({ ...auth, attributes });
}

const fileUrl = (data: unknown): URL | undefined =>
  data instanceof URL
    ? data
    : typeof data === "string" && /^https:\/\//i.test(data) && URL.canParse(data)
      ? new URL(data)
      : undefined;

export function messageParts(
  message: MessageContent,
  host: Pick<SessionHost, "agent" | "channel">
): Pick<MessageInput, "text" | "files"> {
  if (typeof message === "string") return { text: message };
  const files: FileRef[] = [];
  const notes: string[] = [];
  for (const part of message) {
    if (part.type !== "file") continue;
    const url = fileUrl(part.data);
    if (url === undefined) {
      notes.push(`The file ${part.filename ?? "without a name"} was not passed on. teve takes a file by reference only.`);
      continue;
    }
    files.push({
      url: url.protocol === "https:" ? url.href : channelFileUrl({ agent: host.agent, channel: host.channel, url: url.href }),
      mediaType: part.mediaType,
      ...(part.filename !== undefined && { filename: part.filename }),
    });
  }
  return {
    text: [textOf(message), ...notes].filter((text) => text !== "").join("\n"),
    ...(files.length > 0 && { files }),
  };
}

export interface SessionOperations {
  attachSession: AttachSessionFn;
  resolveSession: ChannelResolveSession;
  resolveOperationSession(token: string, includeClosed: boolean): Promise<Session | undefined>;
  forwardedMembers(sessionId: string): Promise<ForwardedSessionMembers | undefined>;
  createSession: RouteSessionCreator;
  workflowIdOf(sessionId: string): string;
}

export function sessionOperations(host: SessionHost): SessionOperations {
  const { client } = host;
  const workflowIdOf = (sessionId: string) => sessionWorkflowId({ agent: host.agent, session: sessionId });
  const named = (token: string) => {
    const owner = OPERATION_TOKEN.exec(token)?.[1];
    return `${host.channel}-${owner === undefined ? "" : `op-${owner}.`}${nameDigest(token)}`;
  };
  const assertCanReuse = async (sessionId: string) => {
    if (host.canReuseSession !== undefined && !await host.canReuseSession(sessionId)) throw new SessionNotActiveError();
  };

  const active = async <T>(command: () => Promise<T>): Promise<T> => {
    try {
      return await command();
    } catch (error) {
      if (error instanceof WorkflowNotFoundError ||
          (error instanceof WorkflowUpdateFailedError && error.cause instanceof ApplicationFailure && error.cause.type === "SessionNotActive")) {
        throw new SessionNotActiveError();
      }
      throw error;
    }
  };

  const attachSession: AttachSessionFn = (sessionId): Session => {
    const handle = client.workflow.getHandle(workflowIdOf(sessionId));
    return {
      id: sessionId,
      send: (message, options = {}) =>
        active(async () => {
          const input: MessageInput = {
            id: options.deliveryId ?? options.idempotencyKey ?? `delivery_${randomUUID()}`,
            ...messageParts(message, host),
            ...(options.outputSchema !== undefined && { outputSchema: options.outputSchema }),
            // The caller that the route's policy accepted is the sender. A user-scoped connection gets a token for them.
            ...(options.auth != null && { auth: options.auth }),
            ...(options.clientTools !== undefined && { clientTools: options.clientTools }),
            ...(options.clientToolsAllowedByChannel && { clientToolsAllowedByChannel: true as const }),
            ...(options.context !== undefined && { context: options.context }),
            ...(options.ephemeralContext !== undefined && { ephemeralContext: options.ephemeralContext }),
            ...(options.turnPolicy !== undefined && { turnPolicy: options.turnPolicy }),
            ...(options.capabilities?.requestInput === true && { capabilities: options.capabilities }),
            ...(options.interactionTransport === "http" && {
              interactionTransport: "http" as const,
              ...(options.admissionOnly !== false && { admissionOnly: true as const }),
            }),
          };
          const update = await handle.startUpdate<TurnOutcome, [MessageInput]>(MESSAGE_UPDATE, {
            args: [input],
            updateId: input.id,
            waitForStage: "ACCEPTED",
          });
          if (input.admissionOnly) await update.result();
          return { sessionId, deliveryId: input.id };
        }),
      reply: (text, { auth, idempotencyKey } = {}) =>
        active(async () => {
          if (idempotencyKey !== undefined &&
              (typeof idempotencyKey !== "string" || !idempotencyKey || idempotencyKey.length > 256)) {
            throw new Error("idempotencyKey must be a nonempty string of at most 256 characters.");
          }
          if (typeof text !== "string" || !text.trim()) throw new Error("reply() requires nonempty text.");
          const id = idempotencyKey ?? `delivery_${randomUUID()}`;
          await handle.executeUpdate<TurnOutcome, [ReplyInput]>(REPLY_UPDATE, {
            args: [{ id, text, auth }],
            updateId: id,
          });
          return { sessionId, deliveryId: id };
        }),
      respond: (answers, options = {}) =>
        active(async () => {
          const [answer] = answers;
          if (answer === undefined) throw new Error("respond() requires at least one answer.");
          if (options.interactionTransport === "http" && answers.some(({ interactionId }) => usesRespondUpdate(interactionId))) {
            if (!answers.every(({ interactionId }) => usesRespondUpdate(interactionId))) {
              throw ApplicationFailure.nonRetryable("Submit protected and legacy question answers separately.", "InteractionInvalid");
            }
            if (!identified(options.auth)) {
              throw ApplicationFailure.nonRetryable("An identified responder is required.", "InteractionForbidden");
            }
            const receipt = await respond(client, {
              agent: host.agent, session: sessionId, auth: options.auth, answers,
              ephemeralContext: options.ephemeralContext,
              deliveryId: options.deliveryId ?? options.idempotencyKey ?? `delivery_${randomUUID()}`,
            });
            return { sessionId, deliveryId: receipt.deliveryId };
          }
          if ((await handle.query<string | null>(OPEN_QUESTION_QUERY)) !== answer.interactionId) {
            throw new SessionNotActiveError("The session does not wait for an answer to this question.");
          }
          const input: AnswerInput = {
            callId: answer.interactionId,
            answer: answer.optionId ?? answer.text ?? "",
            ...(options.ephemeralContext !== undefined && { ephemeralContext: options.ephemeralContext }),
            ...(options.auth !== undefined && { auth: options.auth }),
            ...(options.deliveryId !== undefined && { id: options.deliveryId }),
            admissionOnly: true,
          };
          await handle.executeUpdate<TurnOutcome, [AnswerInput]>(ANSWER_UPDATE, {
            args: [input],
            ...(options.deliveryId !== undefined && { updateId: options.deliveryId }),
          });
          return { sessionId, deliveryId: options.deliveryId ?? answerDeliveryId(input.callId) };
        }),
      cancel: (options = {}) =>
        active(async () => {
          const deliveryId = `cancel_${randomUUID()}`;
          await handle.executeUpdate<CancelResult, [CancelInput]>(CANCEL_UPDATE, {
            args: [{
              ...(options.turnId !== undefined && { turnId: options.turnId }),
              ...(options.auth !== undefined && { auth: options.auth }),
            }],
            updateId: deliveryId,
          });
          return { sessionId, deliveryId };
        }),
      clear: (options = {}) =>
        active(async () => {
          const deliveryId = `clear_${randomUUID()}`;
          const update = { updateId: deliveryId, waitForStage: "ACCEPTED" as const };
          if (options.interactionTransport === "http") {
            await handle.executeUpdate<void, [ClearInput]>(CLEAR_UPDATE, {
              updateId: deliveryId, args: [{ auth: options.auth, admissionOnly: true }],
            });
          } else if (options.auth === undefined) {
            await handle.startUpdate<void, []>(CLEAR_UPDATE, update);
          } else {
            await handle.startUpdate<void, [ClearInput]>(CLEAR_UPDATE, { ...update, args: [{ auth: options.auth }] });
          }
          return { sessionId, deliveryId };
        }),
      async emitData(kind, value, options) {
        const addressed = sessionId.startsWith(`${host.channel}:`);
        if (!addressed && !sessionId.startsWith(`${host.channel}-`)) throw new SessionNotActiveError();
        const localId = sessionId.slice(host.channel.length + 1);
        if (!addressed && OPERATION_SESSION.test(localId)) {
          const auth = options?.auth;
          if (auth !== undefined && (!identified(auth) || !isOwnSession(host, sessionId, auth))) {
            throw new SessionNotActiveError();
          }
          await assertCanReuse(sessionId);
        } else if (!addressed && !UUID.test(localId) && !/^[A-Za-z0-9_-]{32}$/.test(localId)) {
          throw new SessionNotActiveError();
        }
        await emitData(client, { agent: host.agent, session: sessionId, kind, value, id: options?.id, auth: options?.auth });
      },
      compact: (options = {}) =>
        active(async () => {
          const deliveryId = `compact_${randomUUID()}`;
          await handle.executeUpdate<void, [CompactInput]>(COMPACT_UPDATE, {
            updateId: deliveryId, args: [{ auth: options.auth, admissionOnly: true }],
          });
          return { sessionId, deliveryId };
        }),
      end: () => endSession(client, { agent: host.agent, session: sessionId }),
      getTurnState: () => getTurnState(client, { agent: host.agent, session: sessionId }),
      async active() {
        try {
          return (await handle.describe()).status.name === "RUNNING";
        } catch (error) {
          if (error instanceof WorkflowNotFoundError) return false;
          throw error;
        }
      },
    };
  };

  return {
    workflowIdOf,
    attachSession,
    async resolveSession(token) {
      const session = attachSession(named(token));
      if (!await session.active()) return undefined;
      if (OPERATION_TOKEN.test(token)) await assertCanReuse(session.id);
      return session;
    },
    async resolveOperationSession(token, includeClosed) {
      const session = attachSession(named(token));
      try {
        const { status } = await client.workflow.getHandle(workflowIdOf(session.id)).describe();
        if (!includeClosed && status.name !== "RUNNING") return undefined;
      } catch (error) {
        if (error instanceof WorkflowNotFoundError) return undefined;
        throw error;
      }
      await assertCanReuse(session.id);
      return session;
    },
    async forwardedMembers(sessionId) {
      try {
        const { memo } = await client.workflow.getHandle(workflowIdOf(sessionId)).describe();
        return memo?.[FORWARDED_SESSION_MEMBERS] as ForwardedSessionMembers | undefined;
      } catch (error) {
        if (error instanceof WorkflowNotFoundError) return undefined;
        throw error;
      }
    },
    async createSession(input) {
      const token = input.continuationToken;
      const operation = token !== undefined && OPERATION_TOKEN.test(token);
      const sessionId = token === undefined ? `${host.channel}-${randomUUID()}` : named(token);
      const deliveryId = operation ? operationDeliveryId(sessionId) : input.deliveryId;
      const receipt = { sessionId, ...(operation && { deliveryId }) };
      const forwarding = input.forwarding;
      const members: ForwardedSessionMembers | undefined = forwarding === undefined ? undefined : {
        transport: forwardedMemberKey(forwarding.transport),
        users: [...new Set([forwarding.principal.current, forwarding.principal.initiator].map(forwardedMemberKey))],
      };
      if (host.beforeSessionStart) await host.beforeSessionStart(sessionId, forwarding?.principal);
      const start = {
        workflowId: workflowIdOf(sessionId),
        taskQueue: host.taskQueue,
        args: [{ agent: host.agent } satisfies SessionInput] as [SessionInput],
        workflowIdConflictPolicy: operation ? "FAIL" as const : "USE_EXISTING" as const,
        ...(operation && { workflowIdReusePolicy: input.durableOperation ? "REJECT_DUPLICATE" as const : "ALLOW_DUPLICATE" as const }),
        ...((members !== undefined || input.externalInvocation !== undefined) && {
          memo: {
            ...(input.externalInvocation !== undefined && buildInvocationAttributes(input.externalInvocation)),
            ...(members !== undefined && { [FORWARDED_SESSION_MEMBERS]: members }),
          },
        }),
      };
      const message = input.input?.message;
      try {
        if (message === undefined) {
          await client.workflow.start(SESSION_WORKFLOW, start);
          return receipt;
        }
        const first: MessageInput = {
          id: deliveryId ?? `delivery_${randomUUID()}`,
          ...messageParts(message, host),
          ...(input.initiatorAuth !== undefined && { initiatorAuth: input.initiatorAuth }),
          ...(input.input?.outputSchema !== undefined && { outputSchema: input.input.outputSchema }),
          ...(input.auth != null && { auth: input.auth }),
          ...(input.input?.clientTools !== undefined && { clientTools: input.input.clientTools }),
          ...(input.input?.clientToolsAllowedByChannel && { clientToolsAllowedByChannel: true as const }),
          ...(input.input?.context !== undefined && { context: input.input.context }),
          ...(input.input?.ephemeralContext !== undefined && { ephemeralContext: input.input.ephemeralContext }),
          ...(input.input?.turnPolicy !== undefined && { turnPolicy: input.input.turnPolicy }),
          ...(input.capabilities?.requestInput === true && { capabilities: input.capabilities }),
          ...(input.interactionTransport === "http" && {
            interactionTransport: "http" as const,
            ...(input.admissionOnly !== false && { admissionOnly: true as const }),
          }),
        };
        const update = await client.workflow.startUpdateWithStart<Workflow, TurnOutcome, [MessageInput]>(MESSAGE_UPDATE, {
          args: [first],
          updateId: first.id,
          waitForStage: "ACCEPTED",
          startWorkflowOperation: new WithStartWorkflowOperation(SESSION_WORKFLOW, start),
        });
        if (first.admissionOnly) await update.result();
        return { sessionId, deliveryId: first.id };
      } catch (error) {
        if (!operation || !(error instanceof WorkflowExecutionAlreadyStartedError)) throw error;
        await assertCanReuse(sessionId);
        return receipt;
      }
    },
  };
}
